import { z } from 'zod';

// ---------------------------------------------------------------------------
// understand() — parse a DM message into intent + constraints
// ---------------------------------------------------------------------------

/** ISO date string e.g. "2026-12-24" */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

/** [startDate, endDate] inclusive range */
const dateRange = z.tuple([isoDate, isoDate]);

export const UnderstandSchema = z.object({
  intent: z.enum(['answer', 'question', 'correction', 'other']),
  constraints_changed: z.boolean(),
  home_city: z.string().nullable(),
  hard_unavailable: z.array(dateRange),
  soft_unavailable: z.array(dateRange),
  budget_usd: z.number().int().positive().nullable(),
  budget_stretch_usd: z.number().int().positive().nullable(),
  /** true = budget covers flights; false = lodging-only */
  budget_includes_flight: z.boolean(),
  budget_preference: z.string().nullable(),
  wants: z.array(z.string()),
  avoid: z.array(z.string()),
  needs_followup: z.array(z.string()),
  raw_notes: z.string(),
});

export type UnderstandResult = z.infer<typeof UnderstandSchema>;

// ---------------------------------------------------------------------------
// propose() — pick 2–3 options with trade-offs from a scored shortlist
// ---------------------------------------------------------------------------

export const ProposedOptionSchema = z.object({
  rank: z.number().int().min(1).max(3),
  hotel_id: z.string(),
  tradeoff_text: z.string().min(1).max(300),
});

export const ProposeSchema = z.object({
  options: z.array(ProposedOptionSchema).min(2).max(3),
  summary: z.string().min(1).max(500),
});

export type ProposeResult = z.infer<typeof ProposeSchema>;

// ---------------------------------------------------------------------------
// speak() — turn facts into a friendly message
// ---------------------------------------------------------------------------

export const SpeakSchema = z.object({
  message: z.string().min(1).max(2000),
});

export type SpeakResult = z.infer<typeof SpeakSchema>;
