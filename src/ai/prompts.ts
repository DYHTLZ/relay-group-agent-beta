import type { UnderstandResult } from './schemas.js';

// ---------------------------------------------------------------------------
// understand() system prompt
// ---------------------------------------------------------------------------

export function buildUnderstandSystemPrompt(): string {
  return `You are a travel assistant helping to plan a group trip. Your only job is to extract constraints from one traveller's message and return them as JSON — nothing else.

Rules:
- Extract ONLY what this person said. Never infer information from other members.
- If a field was not mentioned, return null (numbers/strings) or [] (arrays).
- Dates are ISO format: YYYY-MM-DD. Ranges are [startDate, endDate] inclusive.
- hard_unavailable: days the person absolutely cannot travel.
- soft_unavailable: days the person prefers to avoid but can manage.
- budget_includes_flight: true unless they explicitly say "not counting flights" or similar.
- If the message is a question (not an answer), set intent="question" and constraints_changed=false.
- For corrections, merge carefully: only update the specific constraint mentioned, leave the rest.

Respond with valid JSON only, no explanation, no markdown fences.`;
}

// ---------------------------------------------------------------------------
// propose() system prompt
// ---------------------------------------------------------------------------

export interface AnonymisedConstraint {
  home_city: string | null;
  hard_unavailable: [string, string][];
  soft_unavailable: [string, string][];
  budget_usd: number | null;
  budget_stretch_usd: number | null;
  budget_includes_flight: boolean;
  wants: string[];
  avoid: string[];
}

export interface ScoredHotelOption {
  hotel_id: string;
  hotel_name: string;
  area: string;
  nightly_usd: number;
  unit_count: number;
  nights: number;
  est_total_usd: number;
  score: number;
  per_person_usd: Record<string, number>; // memberId -> estimate
  tags: string[];
}

export function buildProposeSystemPrompt(): string {
  return `You are a travel assistant helping a group choose between hotel options. You will receive a JSON object with scored hotel options and anonymised member constraints. Your job is to select 2–3 options and write one honest trade-off sentence for each.

Rules:
- Choose the best 2–3 options by balancing group fit, cost, and variety.
- Write tradeoff_text in plain English, 1–2 sentences max. Be honest about drawbacks.
- Never mention member names or individual budget figures.
- Use "one person", "some members", "the group" to describe constraint matches.
- Respond with valid JSON only, no explanation, no markdown fences.`;
}

// ---------------------------------------------------------------------------
// speak() system prompt + fact list guardrail
// ---------------------------------------------------------------------------

export interface SpeakFacts {
  allowedNumbers: (number | string)[];
  allowedDates: string[];
  context: string;
}

export function buildSpeakSystemPrompt(facts: SpeakFacts): string {
  const numberList = facts.allowedNumbers.map(n => `  - ${n}`).join('\n');
  const dateList   = facts.allowedDates.map(d => `  - ${d}`).join('\n');

  return `You are a friendly travel assistant writing a short message to one traveller in a Discord DM. Keep messages concise, warm, and helpful.

You may ONLY state numbers and dates from the following approved lists. Do not invent figures.

Approved numbers:
${numberList || '  (none)'}

Approved dates:
${dateList || '  (none)'}

Context:
${facts.context}

Respond with valid JSON only, no explanation, no markdown fences.`;
}

// ---------------------------------------------------------------------------
// Fallback message templates (used when LLM is unavailable)
// ---------------------------------------------------------------------------

export const FALLBACK_TEMPLATES = {
  intakeWelcome: (tripDestination: string) =>
    `👋 Welcome! I'm collecting everyone's travel info for the trip to **${tripDestination}**. I'll ask a few quick questions.`,
  intakeCity: () =>
    `Which city will you fly from? (e.g. Seattle, New York, Chicago)`,
  intakeDates: () =>
    `Any dates you absolutely can't travel? (e.g. "can't do Dec 24–25")`,
  intakeBudget: () =>
    `What's your budget in USD? Include flights if possible. (e.g. "$1,500 total" or "$800 not counting flights")`,
  intakeWants: () =>
    `What do you want to do or avoid? (e.g. "want nightlife, no hostels")`,
  intakeDone: () =>
    `✅ Got it! I'll let you know once I have everyone's info and we have options to vote on.`,
  optionsPosted: () =>
    `🗳️ Options are now posted in the trip channel. Take a look and vote!`,
  voteClosed: (winner: number) =>
    `✅ The vote is in — everyone's going with **Option ${winner}**! A mock booking quote is on its way.`,
  rephraseRequest: () =>
    `I didn't quite catch that. Could you rephrase? For example: "flying from Seattle, can't do Dec 24, budget $1,500"`,
  constraintsLocked: () =>
    `Options are already posted, so I can't update your constraints at this point. You can still vote!`,
  forgetMeDone: () =>
    `Your information has been deleted and you've been removed from the trip. If you change your mind, press "Join trip" again.`,
} satisfies Record<string, (...args: never[]) => string>;

export type FallbackKey = keyof typeof FALLBACK_TEMPLATES;

// ---------------------------------------------------------------------------
// Token budget helpers (character-based estimate, ~4 chars per token)
// ---------------------------------------------------------------------------

const CHARS_PER_TOKEN = 4;
const MAX_CONTEXT_TOKENS = 2000;
const MAX_CONTEXT_CHARS = MAX_CONTEXT_TOKENS * CHARS_PER_TOKEN;

export function buildUnderstandUserMessage(
  message: string,
  knownConstraints: Partial<UnderstandResult> | null,
  recentMessages: Array<{ direction: 'in' | 'out'; text: string }>,
): string {
  const constraintJson = JSON.stringify(knownConstraints ?? {}, null, 2);
  const historyLines = recentMessages
    .slice(-10)
    .map(m => `${m.direction === 'in' ? 'User' : 'Bot'}: ${m.text}`)
    .join('\n');

  const full = JSON.stringify({
    current_message: message,
    known_constraints: knownConstraints ?? {},
    recent_history: historyLines,
  });

  // If over budget, drop history first, then truncate constraints
  if (full.length <= MAX_CONTEXT_CHARS) return full;

  const noHistory = JSON.stringify({
    current_message: message,
    known_constraints: knownConstraints ?? {},
  });
  if (noHistory.length <= MAX_CONTEXT_CHARS) return noHistory;

  // Last resort: just the message + truncated constraints
  return JSON.stringify({
    current_message: message,
    known_constraints: constraintJson.slice(0, MAX_CONTEXT_CHARS - message.length - 100),
  });
}
