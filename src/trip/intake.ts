/**
 * trip/intake.ts — pure intake logic (no I/O).
 *
 * The AI reads each message; plain code decides what's known and what to ask
 * next. The model can never drop something a traveller said earlier.
 */

import type { UnderstandResult } from '../ai/schemas.js';

type Range = [string, string];

function uniqueRanges(...lists: Array<Range[] | undefined>): Range[] {
  const seen = new Set<string>();
  const out: Range[] = [];
  for (const list of lists) {
    for (const r of list ?? []) {
      const key = `${r[0]}|${r[1]}`;
      if (!seen.has(key)) { seen.add(key); out.push(r); }
    }
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

function uniqueStrings(...lists: Array<string[] | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const s of list ?? []) {
      const key = s.toLowerCase();
      if (!seen.has(key)) { seen.add(key); out.push(s); }
    }
  }
  return out;
}

/**
 * Combine what we already knew with what this message said.
 * - Single values: the new value wins only if the message gave one.
 * - Date lists: added together, except for a correction, where the model
 *   returns the corrected list in full (it was shown the known constraints).
 * - wants / avoid: added together.
 */
export function mergeConstraints(
  known: Partial<UnderstandResult> | null,
  r: UnderstandResult,
): UnderstandResult {
  const k = known ?? {};
  const correction = r.intent === 'correction';
  return {
    ...r,
    home_city:              r.home_city ?? k.home_city ?? null,
    budget_usd:             r.budget_usd ?? k.budget_usd ?? null,
    budget_stretch_usd:     r.budget_stretch_usd ?? k.budget_stretch_usd ?? null,
    budget_includes_flight: r.budget_usd != null ? r.budget_includes_flight : (k.budget_includes_flight ?? r.budget_includes_flight),
    budget_preference:      r.budget_preference ?? k.budget_preference ?? null,
    hard_unavailable:       correction ? uniqueRanges(r.hard_unavailable) : uniqueRanges(k.hard_unavailable, r.hard_unavailable),
    soft_unavailable:       correction ? uniqueRanges(r.soft_unavailable) : uniqueRanges(k.soft_unavailable, r.soft_unavailable),
    wants:                  uniqueStrings(k.wants, r.wants),
    avoid:                  uniqueStrings(k.avoid, r.avoid),
    raw_notes:              [k.raw_notes, r.raw_notes].filter(Boolean).join(' | ').slice(0, 2000),
  };
}

/** The one optional question, asked once after city and budget are known. */
export const OPTIONAL_QUESTION =
  "Almost done! Any dates you can't travel, or anything you'd love or want to avoid? Reply **none** if not.";

export type IntakeStep = 'home_city' | 'budget' | 'optional' | 'done';

/**
 * What to ask next. City and budget are required (a stated preference like
 * "cheapest possible" or "rather not say" counts as a budget answer). Dates
 * and wants are optional: asked once, then intake is done.
 */
export function nextIntakeStep(m: Partial<UnderstandResult>, askedOptional: boolean): IntakeStep {
  if (!m.home_city) return 'home_city';
  if (m.budget_usd == null && !m.budget_preference) return 'budget';
  const saidSomethingOptional =
    (m.hard_unavailable?.length ?? 0) + (m.soft_unavailable?.length ?? 0) +
    (m.wants?.length ?? 0) + (m.avoid?.length ?? 0) > 0;
  if (askedOptional || saidSomethingOptional) return 'done';
  return 'optional';
}
