import {
  UnderstandSchema,
  ProposeSchema,
  SpeakSchema,
  type UnderstandResult,
  type ProposeResult,
} from './schemas.js';
import {
  buildUnderstandSystemPrompt,
  buildUnderstandUserMessage,
  buildProposeSystemPrompt,
  buildSpeakSystemPrompt,
} from './prompts.js';
import type { LLM, LLMUnderstandInput, LLMProposeInput, LLMSpeakInput } from './llm.js';

// ---------------------------------------------------------------------------
// Ollama HTTP client — calls the /api/chat endpoint with JSON schema output
// ---------------------------------------------------------------------------

interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface OllamaChatRequest {
  model: string;
  messages: OllamaChatMessage[];
  format: 'json';
  stream: false;
  /** Keep the model loaded in memory for this many seconds after the call.
   *  -1 = keep forever (until the next restart or explicit unload).  */
  keep_alive: number;
  options?: { temperature: number };
}

interface OllamaChatResponse {
  message: { role: string; content: string };
}

async function ollamaChat(
  baseUrl: string,
  model: string,
  messages: OllamaChatMessage[],
  timeoutMs: number,
): Promise<string> {
  const body: OllamaChatRequest = {
    model,
    messages,
    format: 'json',
    stream: false,
    keep_alive: -1,          // keep model hot until restart
    options: { temperature: 0 },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
    }

    const data = (await res.json()) as OllamaChatResponse;
    return data.message.content;
  } finally {
    clearTimeout(timer);
  }
}

function tryParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// OllamaLLM — implements the LLM interface
// ---------------------------------------------------------------------------

export class OllamaLLM implements LLM {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, model: string, timeoutMs = 15_000) {
    this.baseUrl   = baseUrl;
    this.model     = model;
    this.timeoutMs = timeoutMs;
  }

  async understand(input: LLMUnderstandInput): Promise<UnderstandResult | null> {
    const userContent = buildUnderstandUserMessage(
      input.userMessage,
      input.knownConstraints,
      input.recentMessages,
    );
    const messages: OllamaChatMessage[] = [
      { role: 'system', content: buildUnderstandSystemPrompt() },
      { role: 'user',   content: userContent },
    ];

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw    = await ollamaChat(this.baseUrl, this.model, messages, this.timeoutMs);
        const parsed = tryParseJson(raw);
        const result = UnderstandSchema.safeParse(parsed);
        if (result.success) return result.data;

        // On first failure, append the error as an assistant reply to nudge the model
        if (attempt === 0) {
          messages.push({ role: 'assistant', content: raw });
          messages.push({
            role: 'user',
            content: `Your response failed validation: ${result.error.message}. Please return valid JSON matching the schema.`,
          });
        } else {
          console.error('[OllamaLLM] understand() Zod failed on retry — switching to structured fallback.');
          console.error('[OllamaLLM] Zod error:', result.error.message);
          console.error('[OllamaLLM] Raw model output:', raw.slice(0, 500));
        }
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === 'AbortError';
        console.error(
          `[OllamaLLM] understand() attempt ${attempt + 1} ${isTimeout ? 'TIMED OUT' : 'errored'}:`,
          isTimeout ? `exceeded ${this.timeoutMs}ms` : err,
        );
        if (attempt === 1) {
          console.error('[OllamaLLM] Both attempts failed — switching to structured fallback.');
          return null;
        }
      }
    }
    return null;
  }

  async propose(input: LLMProposeInput): Promise<ProposeResult | null> {
    const userContent = JSON.stringify({
      destination: input.destination,
      nights: input.nights,
      group_size: input.groupSize,
      anonymised_constraints: input.constraints,
      scored_options: input.scoredOptions,
    });
    const messages: OllamaChatMessage[] = [
      { role: 'system', content: buildProposeSystemPrompt() },
      { role: 'user',   content: userContent },
    ];

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw    = await ollamaChat(this.baseUrl, this.model, messages, this.timeoutMs);
        const parsed = tryParseJson(raw);
        const result = ProposeSchema.safeParse(parsed);
        if (result.success) return result.data;

        if (attempt === 0) {
          messages.push({ role: 'assistant', content: raw });
          messages.push({
            role: 'user',
            content: `Validation failed: ${result.error.message}. Return valid JSON.`,
          });
        } else {
          console.error('[OllamaLLM] propose() failed Zod on retry:', result.error.message);
        }
      } catch (err) {
        console.error(`[OllamaLLM] propose() attempt ${attempt + 1} error:`, err);
        if (attempt === 1) return null;
      }
    }
    return null;
  }

  async speak(input: LLMSpeakInput): Promise<string | null> {
    const messages: OllamaChatMessage[] = [
      { role: 'system', content: buildSpeakSystemPrompt(input.facts) },
      { role: 'user',   content: input.purpose },
    ];

    try {
      const raw    = await ollamaChat(this.baseUrl, this.model, messages, this.timeoutMs);
      const parsed = tryParseJson(raw);
      const result = SpeakSchema.safeParse(parsed);
      if (result.success) return result.data.message;
      console.error('[OllamaLLM] speak() failed Zod:', result.error.message);
      return null;
    } catch (err) {
      console.error('[OllamaLLM] speak() error:', err);
      return null;
    }
  }

  /**
   * Send a small warm-up request so the model is loaded before the first real
   * message arrives.  Uses a 60-second timeout (cold load can take ~30 s).
   * Never throws — a failed warmup is logged but the bot continues.
   */
  async warmup(): Promise<void> {
    const WARMUP_TIMEOUT_MS = 60_000;
    console.log(`[OllamaLLM] Warming up model "${this.model}"…`);
    try {
      await ollamaChat(
        this.baseUrl,
        this.model,
        [{ role: 'user', content: 'Reply with exactly: {}' }],
        WARMUP_TIMEOUT_MS,
      );
      console.log('[OllamaLLM] Model warm and ready.');
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      console.warn(
        `[OllamaLLM] Warmup ${isTimeout ? 'timed out after 60s' : 'failed'}:`,
        isTimeout ? '(model may still be loading — first user message may be slow)' : err,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Factory — creates the LLM from environment variables
// ---------------------------------------------------------------------------

export function createLLM(): OllamaLLM {
  const baseUrl    = process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
  const model      = process.env.OLLAMA_MODEL    ?? 'granite3.1-dense:8b';
  const timeoutMs  = Number(process.env.LLM_TIMEOUT_MS ?? 15_000);
  return new OllamaLLM(baseUrl, model, timeoutMs);
}
