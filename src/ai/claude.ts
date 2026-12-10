/**
 * ai/claude.ts — LLM implementation using the Claude API (Anthropic).
 *
 * Each call forces a single tool whose input schema is the exact answer
 * format, so Claude always replies with structured JSON. Every answer still
 * goes through the same validation and code-side corrections as before.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { LLM, LLMUnderstandInput, LLMProposeInput, LLMSpeakInput } from './llm.js';
import { UNDERSTAND_JSON_SCHEMA, PROPOSE_JSON_SCHEMA, SPEAK_JSON_SCHEMA, SpeakSchema, type UnderstandResult, type ProposeResult } from './schemas.js';
import {
  buildUnderstandSystemPrompt, buildUnderstandUserMessage,
  buildProposeSystemPrompt, buildSpeakSystemPrompt,
} from './prompts.js';
import { finishUnderstand, finishPropose } from './postprocess.js';

type Msg = Anthropic.MessageParam;

export class ClaudeLLM implements LLM {
  private readonly client: Anthropic;

  constructor(apiKey: string, private readonly model: string, private readonly timeoutMs = 20_000, client?: Anthropic) {
    this.client = client ?? new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 2 });
  }

  /**
   * One call that asks Claude to answer through a single tool whose input
   * schema is the exact answer format. Some models don't allow forcing a tool
   * (tool_choice "tool"), so we offer it with tool_choice "auto" and say in the
   * system prompt to call it. If Claude answers in text instead, we read the
   * JSON from the text. Every answer is validated afterwards either way.
   */
  private async call(system: string, messages: Msg[], toolName: string, schema: object, maxTokens = 1024): Promise<{ input: unknown; id: string | null }> {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: maxTokens,
      system: `${system}\n\nAlways answer by calling the ${toolName} tool exactly once, with no other text.`,
      messages,
      tools: [{ name: toolName, description: 'Return the answer in this exact structure.', input_schema: schema as Anthropic.Tool.InputSchema }],
      tool_choice: { type: 'auto' },
    });
    const block = res.content.find(b => b.type === 'tool_use');
    if (block && block.type === 'tool_use') return { input: block.input, id: block.id };
    const text = res.content.filter(b => b.type === 'text').map(b => (b as Anthropic.TextBlock).text).join('\n');
    const json = extractJson(text);
    if (json !== undefined) return { input: json, id: null };
    throw new Error(`no ${toolName} tool call or JSON in reply (stop_reason: ${res.stop_reason})`);
  }

  async understand(input: LLMUnderstandInput): Promise<UnderstandResult | null> {
    const system = buildUnderstandSystemPrompt(input.context);
    const messages: Msg[] = [{ role: 'user', content: buildUnderstandUserMessage(input.userMessage, input.knownConstraints, input.recentMessages) }];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { input: raw, id } = await this.call(system, messages, 'record_constraints', UNDERSTAND_JSON_SCHEMA);
        const done = finishUnderstand(raw, input);
        if (done.ok) return done.value;
        console.error(`[ClaudeLLM] understand() validation failed (attempt ${attempt + 1}):`, done.error);
        if (id) {
          messages.push({ role: 'assistant', content: [{ type: 'tool_use', id, name: 'record_constraints', input: raw as Record<string, unknown> }] });
          messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `Validation failed: ${done.error}. Call the tool again with valid values.` }] });
        } else {
          messages.push({ role: 'assistant', content: JSON.stringify(raw) });
          messages.push({ role: 'user', content: `Validation failed: ${done.error}. Call the record_constraints tool with valid values.` });
        }
      } catch (err) {
        console.error(`[ClaudeLLM] understand() attempt ${attempt + 1} errored:`, errText(err));
      }
    }
    return null;
  }

  async propose(input: LLMProposeInput): Promise<ProposeResult | null> {
    const content = JSON.stringify({
      destination: input.destination, nights: input.nights, group_size: input.groupSize,
      anonymised_constraints: input.constraints, scored_options: input.scoredOptions,
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { input: raw } = await this.call(buildProposeSystemPrompt(), [{ role: 'user', content }], 'propose_options', PROPOSE_JSON_SCHEMA);
        const done = finishPropose(raw, input);
        if (done.ok) return done.value;
        console.error(`[ClaudeLLM] propose() validation failed (attempt ${attempt + 1}):`, done.error);
      } catch (err) {
        console.error(`[ClaudeLLM] propose() attempt ${attempt + 1} errored:`, errText(err));
      }
    }
    return null;
  }

  async speak(input: LLMSpeakInput): Promise<string | null> {
    try {
      const { input: raw } = await this.call(buildSpeakSystemPrompt(input.facts), [{ role: 'user', content: input.purpose }], 'write_message', SPEAK_JSON_SCHEMA, 512);
      const r = SpeakSchema.safeParse(raw);
      return r.success ? r.data.message : null;
    } catch (err) {
      console.error('[ClaudeLLM] speak() errored:', errText(err));
      return null;
    }
  }

  /** Check the key and model work, so a bad setting shows up in the logs at startup. */
  async warmup(): Promise<void> {
    try {
      await this.client.messages.create({ model: this.model, max_tokens: 5, messages: [{ role: 'user', content: 'Reply with OK.' }] });
      console.log(`[ClaudeLLM] Claude API ready (model "${this.model}").`);
    } catch (err) {
      console.error(`[ClaudeLLM] Claude API check failed: ${errText(err)}`);
      console.error('[ClaudeLLM] Check ANTHROPIC_API_KEY and CLAUDE_MODEL. Until fixed, DMs use the step-by-step menus.');
    }
  }
}

/** The first JSON object in a text reply (with or without a ```json fence). */
function extractJson(text: string): unknown {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
}

function errText(err: unknown): string {
  if (err instanceof Anthropic.APIError) return `${err.status ?? ''} ${err.message}`.trim();
  return err instanceof Error ? err.message : String(err);
}
