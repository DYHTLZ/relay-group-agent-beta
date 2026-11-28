import {
  UnderstandSchema,
  ProposeSchema,
  SpeakSchema,
  UNDERSTAND_JSON_SCHEMA,
  PROPOSE_JSON_SCHEMA,
  SPEAK_JSON_SCHEMA,
  normalizeUnderstand,
  type UnderstandResult,
  type ProposeResult,
} from './schemas.js';
import { resolveAirport } from '../data/places.js';
import { applyDateRules, missingAnswers, parseTripWindow } from './dateRules.js';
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
  /** A JSON schema (preferred: the model must follow it) or plain 'json'. */
  format: 'json' | object;
  stream: false;
  /** Keep the model loaded in memory for this many seconds after the call.
   *  -1 = keep forever (until the next restart or explicit unload).  */
  keep_alive: number;
  options?: { temperature: number };
}

interface OllamaChatResponse {
  message: { role: string; content: string };
}

/** Set once if this Ollama version rejects schema formats; then plain 'json' is used. */
let schemaFormatUnsupported = false;

async function ollamaChat(
  baseUrl: string,
  model: string,
  messages: OllamaChatMessage[],
  timeoutMs: number,
  schema?: object,
): Promise<string> {
  const format: 'json' | object = schema && !schemaFormatUnsupported ? schema : 'json';
  const body: OllamaChatRequest = {
    model,
    messages,
    format,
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
      const text = await res.text();
      // Older Ollama versions only accept format: "json". Fall back once.
      if (res.status === 400 && typeof format === 'object') {
        console.warn('[OllamaLLM] This Ollama version rejected a JSON schema format; using plain JSON mode. Updating Ollama will improve accuracy.');
        schemaFormatUnsupported = true;
        clearTimeout(timer);
        return ollamaChat(baseUrl, model, messages, timeoutMs);
      }
      throw new Error(`Ollama HTTP ${res.status}: ${text}`);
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
      { role: 'system', content: buildUnderstandSystemPrompt(input.context) },
      { role: 'user',   content: userContent },
    ];

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw    = await ollamaChat(this.baseUrl, this.model, messages, this.timeoutMs, UNDERSTAND_JSON_SCHEMA);
        const parsed = normalizeUnderstand(tryParseJson(raw));
        const result = UnderstandSchema.safeParse(parsed);
        if (result.success) {
          let r = result.data;
          // Turn "Chicago" or "champaign but ORD" into a known airport code
          const airport = resolveAirport(r.home_city);
          if (airport) r = { ...r, home_city: airport };
          // Fix date arithmetic ("before the 19th", "back by the 28th") with real trip dates
          const window = input.context ? parseTripWindow(input.context.tripDates, input.context.today) : null;
          r = applyDateRules(input.userMessage, r, window);
          // Still-missing answers are decided by code
          return { ...r, needs_followup: missingAnswers(r, input.knownConstraints) };
        }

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
        const raw    = await ollamaChat(this.baseUrl, this.model, messages, this.timeoutMs, PROPOSE_JSON_SCHEMA);
        const parsed = tryParseJson(raw);
        const result = ProposeSchema.safeParse(parsed);
        if (result.success) {
          // Drop any option that names a hotel we didn't offer
          const ids = new Set(input.scoredOptions.map(o => o.hotel_id));
          const options = result.data.options.filter(o => ids.has(o.hotel_id));
          if (options.length >= 2) return { ...result.data, options };
          console.error('[OllamaLLM] propose() named unknown hotels:', result.data.options.map(o => o.hotel_id));
          return null;
        }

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
      const raw    = await ollamaChat(this.baseUrl, this.model, messages, this.timeoutMs, SPEAK_JSON_SCHEMA);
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

    // 1. Is Ollama running, and is the configured model installed?
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const installed = (data.models ?? []).map(m => m.name);
      const found = installed.some(n => n === this.model || n === `${this.model}:latest`);
      if (!found) {
        console.error(`[OllamaLLM] Model "${this.model}" is not installed in Ollama.`);
        console.error(`[OllamaLLM] Installed models: ${installed.length ? installed.join(', ') : '(none)'}`);
        console.error(`[OllamaLLM] Fix: set OLLAMA_MODEL in .env to one of those names, or run: ollama pull ${this.model}`);
        console.error('[OllamaLLM] Until then, every DM will use the step-by-step menus instead of AI.');
        return;
      }
    } catch {
      console.error(`[OllamaLLM] Can't reach Ollama at ${this.baseUrl}. Is the Ollama app running?`);
      console.error('[OllamaLLM] Until then, every DM will use the step-by-step menus instead of AI.');
      return;
    }

    // 2. Load the model into memory so the first real message is fast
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

/**
 * Read an env var, ignoring any inline "# comment" after the value
 * (e.g. "granite3.3:8b   # optional" -> "granite3.3:8b"). Accepts several
 * names so older .env files keep working (OLLAMA_URL = OLLAMA_BASE_URL).
 */
export function readEnv(...names: string[]): string | undefined {
  for (const name of names) {
    const raw = process.env[name];
    if (raw === undefined) continue;
    const value = raw.replace(/\s+#.*$/, '').trim();
    if (value) return value;
  }
  return undefined;
}

export function createLLM(): OllamaLLM {
  const baseUrl   = (readEnv('OLLAMA_BASE_URL', 'OLLAMA_URL') ?? 'http://localhost:11434').replace(/\/+$/, '');
  const model     = readEnv('OLLAMA_MODEL') ?? 'granite3.3:8b';
  const timeoutMs = Number(readEnv('LLM_TIMEOUT_MS') ?? 15_000);
  console.log(`[OllamaLLM] Using model "${model}" at ${baseUrl}`);
  return new OllamaLLM(baseUrl, model, timeoutMs);
}
