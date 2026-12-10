import { z } from 'zod';

// ---------------------------------------------------------------------------
// understand() — parse a DM message into intent + constraints
// ---------------------------------------------------------------------------

/** Kinds of problem the AI can flag in a traveller's message. */
export const ISSUE_TYPES = ['impossible_date', 'past_date', 'outside_trip', 'unrealistic_budget', 'contradiction', 'unclear'] as const;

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
  /** Problems the AI noticed in this message (first check; code double-checks). */
  issues: z.array(z.object({
    type: z.enum(ISSUE_TYPES),
    detail: z.string(),
    question: z.string(),
  })).optional(),
});

export type UnderstandIssue = NonNullable<z.infer<typeof UnderstandSchema>['issues']>[number];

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

// ---------------------------------------------------------------------------
// JSON schemas sent to Ollama as `format`, so the model is constrained to the
// exact shape while it writes. Zod above still validates every reply.
// ---------------------------------------------------------------------------

const dateRangeJson = {
  type: 'array',
  items: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
} as const;

const nullable = (type: string) => ({ type: [type, 'null'] });

export const UNDERSTAND_JSON_SCHEMA = {
  type: 'object',
  properties: {
    intent:                 { type: 'string', enum: ['answer', 'question', 'correction', 'other'] },
    constraints_changed:    { type: 'boolean' },
    home_city:              nullable('string'),
    hard_unavailable:       dateRangeJson,
    soft_unavailable:       dateRangeJson,
    budget_usd:             nullable('integer'),
    budget_stretch_usd:     nullable('integer'),
    budget_includes_flight: { type: 'boolean' },
    budget_preference:      nullable('string'),
    wants:                  { type: 'array', items: { type: 'string' } },
    avoid:                  { type: 'array', items: { type: 'string' } },
    needs_followup:         { type: 'array', items: { type: 'string' } },
    raw_notes:              { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type:     { type: 'string', enum: [...ISSUE_TYPES] },
          detail:   { type: 'string' },
          question: { type: 'string' },
        },
        required: ['type', 'detail', 'question'],
      },
    },
  },
  required: [
    'intent', 'constraints_changed', 'home_city', 'hard_unavailable', 'soft_unavailable',
    'budget_usd', 'budget_stretch_usd', 'budget_includes_flight', 'budget_preference',
    'wants', 'avoid', 'needs_followup', 'raw_notes', 'issues',
  ],
} as const;

export const PROPOSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    options: {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          rank:          { type: 'integer' },
          hotel_id:      { type: 'string' },
          tradeoff_text: { type: 'string' },
        },
        required: ['rank', 'hotel_id', 'tradeoff_text'],
      },
    },
    summary: { type: 'string' },
  },
  required: ['options', 'summary'],
} as const;

export const SPEAK_JSON_SCHEMA = {
  type: 'object',
  properties: { message: { type: 'string' } },
  required: ['message'],
} as const;

// ---------------------------------------------------------------------------
// Tidy a model reply before validation. Small models often get the meaning
// right but the form slightly wrong ("$1,500", a single date instead of a
// range, a missing field). Fix the form here; never invent content.
// ---------------------------------------------------------------------------

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-12-34" or "2026-02-30" are dropped: they can't be booked. */
function realDate(iso: string): boolean {
  const [y, m, d] = iso.split('-').map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 1500, "1500", "$1,500", "1.5k", "2k" -> integer dollars; anything else -> null. */
export function parseMoney(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*\$?\s*([\d,]*\.?\d+)\s*(k)?\s*(usd|dollars)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function toDateRanges(v: unknown): [string, string][] {
  if (!Array.isArray(v)) return [];
  const out: [string, string][] = [];
  for (const item of v) {
    let range: unknown[] | null = null;
    if (typeof item === 'string') range = [item, item];
    else if (Array.isArray(item)) range = item.length === 1 ? [item[0], item[0]] : item.slice(0, 2);
    else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      range = [o.start ?? o.from, o.end ?? o.to ?? o.start ?? o.from];
    }
    if (range && typeof range[0] === 'string' && typeof range[1] === 'string'
        && ISO.test(range[0]) && ISO.test(range[1]) && realDate(range[0]) && realDate(range[1])) {
      out.push(range[0] <= range[1] ? [range[0], range[1]] : [range[1], range[0]]);
    }
  }
  return out;
}

function toStrings(v: unknown): string[] {
  if (typeof v === 'string') return v.trim() ? [v.trim()] : [];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim());
}

function toNullableString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' || t.toLowerCase() === 'null' || t.toLowerCase() === 'none' ? null : t;
}

const INTENTS = ['answer', 'question', 'correction', 'other'] as const;

/** Keep well-formed issues only, at most 3, with short text. */
function toIssues(v: unknown): Array<{ type: (typeof ISSUE_TYPES)[number]; detail: string; question: string }> {
  if (!Array.isArray(v)) return [];
  return v.flatMap(i => {
    if (!i || typeof i !== 'object') return [];
    const o = i as Record<string, unknown>;
    const type = typeof o.type === 'string' ? o.type.toLowerCase() : '';
    if (!(ISSUE_TYPES as readonly string[]).includes(type) || typeof o.question !== 'string' || !o.question.trim()) return [];
    return [{ type: type as (typeof ISSUE_TYPES)[number], detail: String(o.detail ?? '').slice(0, 200), question: o.question.trim().slice(0, 280) }];
  }).slice(0, 3);
}

export function normalizeUnderstand(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const r = raw as Record<string, unknown>;
  const intent = typeof r.intent === 'string' && (INTENTS as readonly string[]).includes(r.intent.toLowerCase())
    ? r.intent.toLowerCase()
    : 'answer';
  return {
    intent,
    constraints_changed:    typeof r.constraints_changed === 'boolean' ? r.constraints_changed : intent !== 'question',
    home_city:              toNullableString(r.home_city),
    hard_unavailable:       toDateRanges(r.hard_unavailable),
    soft_unavailable:       toDateRanges(r.soft_unavailable),
    budget_usd:             parseMoney(r.budget_usd),
    budget_stretch_usd:     parseMoney(r.budget_stretch_usd),
    budget_includes_flight: typeof r.budget_includes_flight === 'boolean' ? r.budget_includes_flight : true,
    budget_preference:      toNullableString(r.budget_preference),
    wants:                  toStrings(r.wants),
    avoid:                  toStrings(r.avoid),
    needs_followup:         toStrings(r.needs_followup),
    raw_notes:              typeof r.raw_notes === 'string' ? r.raw_notes : '',
    issues:                 toIssues(r.issues),
  };
}
