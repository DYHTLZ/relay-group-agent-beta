/**
 * ai/postprocess.ts — shared checks applied to every model's answers,
 * whichever provider produced them (Claude or Ollama).
 */
import { UnderstandSchema, ProposeSchema, normalizeUnderstand, type UnderstandResult, type ProposeResult } from './schemas.js';
import { resolveAirport } from '../data/places.js';
import { applyDateRules, missingAnswers, parseTripWindow } from './dateRules.js';
import type { LLMUnderstandInput, LLMProposeInput } from './llm.js';

/** Validate, normalise and correct an understand() reply. Null if unusable. */
export function finishUnderstand(raw: unknown, input: LLMUnderstandInput): { ok: true; value: UnderstandResult } | { ok: false; error: string } {
  const parsed = UnderstandSchema.safeParse(normalizeUnderstand(raw));
  if (!parsed.success) return { ok: false, error: parsed.error.message };
  let r = parsed.data;
  const airport = resolveAirport(r.home_city);
  if (airport) r = { ...r, home_city: airport };
  const window = input.context ? parseTripWindow(input.context.tripDates, input.context.today) : null;
  r = applyDateRules(input.userMessage, r, window);
  return { ok: true, value: { ...r, needs_followup: missingAnswers(r, input.knownConstraints) } };
}

/** Validate a propose() reply and keep only hotels we actually offered. */
export function finishPropose(raw: unknown, input: LLMProposeInput): { ok: true; value: ProposeResult } | { ok: false; error: string } {
  const parsed = ProposeSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.message };
  const ids = new Set(input.scoredOptions.map(o => o.hotel_id));
  const options = parsed.data.options.filter(o => ids.has(o.hotel_id));
  if (options.length < 2) return { ok: false, error: `named unknown hotels: ${parsed.data.options.map(o => o.hotel_id).join(', ')}` };
  return { ok: true, value: { ...parsed.data, options } };
}
