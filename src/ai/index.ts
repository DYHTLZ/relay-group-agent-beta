/**
 * ai/index.ts — pick the AI provider from the environment.
 *
 * LLM_PROVIDER=claude (default when ANTHROPIC_API_KEY is set) or ollama.
 */
import type { LLM } from './llm.js';
import { ClaudeLLM } from './claude.js';
import { createLLM as createOllama, readEnv } from './ollama.js';

export const DEFAULT_CLAUDE_MODEL = 'claude-haiku-5-5';

export function createLLM(): LLM {
  const provider = (readEnv('LLM_PROVIDER') ?? (readEnv('ANTHROPIC_API_KEY') ? 'claude' : 'ollama')).toLowerCase();
  if (provider === 'ollama') return createOllama();
  if (provider !== 'claude') {
    console.error(`[AI] Unknown LLM_PROVIDER "${provider}". Use "claude" or "ollama".`);
    process.exit(1);
  }
  const key = readEnv('ANTHROPIC_API_KEY');
  if (!key) {
    console.error('[AI] LLM_PROVIDER is claude but ANTHROPIC_API_KEY is not set.');
    process.exit(1);
  }
  const model = readEnv('CLAUDE_MODEL') ?? DEFAULT_CLAUDE_MODEL;
  const timeoutMs = Number(readEnv('LLM_TIMEOUT_MS') ?? 20_000);
  console.log(`[AI] Using Claude API, model "${model}"`);
  return new ClaudeLLM(key, model, timeoutMs);
}
