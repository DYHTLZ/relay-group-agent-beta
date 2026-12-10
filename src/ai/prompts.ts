import type { UnderstandResult } from './schemas.js';
import { parseTripWindow } from './dateRules.js';

// ---------------------------------------------------------------------------
// understand() system prompt
// ---------------------------------------------------------------------------

export interface UnderstandContext {
  /** Today's date, YYYY-MM-DD, so "the 19th" resolves to the right year. */
  today: string;
  /** Destination name, e.g. "Tokyo". */
  tripDestination: string;
  /** Rough trip dates as the organiser typed them, e.g. "Dec 18–31". */
  tripDates: string | null;
  /** Home airports we have flight prices for. */
  airports: Array<{ code: string; names: string[] }>;
  /** Rough prices for this destination, so the AI can judge whether a budget is realistic. */
  prices?: { cheapestStayPerPersonNight: number; roundTripFareFrom: Record<string, number> };
}

export function buildUnderstandSystemPrompt(ctx?: UnderstandContext): string {
  const airports = ctx?.airports.length
    ? ctx.airports.map(a => `${a.code} (${a.names.join(', ')})`).join('; ')
    : '(none listed)';
  const window = ctx ? parseTripWindow(ctx.tripDates, ctx.today) : null;
  const trip = ctx
    ? `Trip: ${ctx.tripDestination}${ctx.tripDates ? `, roughly ${ctx.tripDates}` : ''}.`
      + (window ? ` Trip dates: ${window.start} to ${window.end}.` : '')
      + ` Today is ${ctx.today}.`
    : '';

  return `You read one traveller's message for a group trip planner and return their travel constraints as JSON.
${trip}

Return exactly one JSON object with ALL of these fields:
{
  "intent": "answer" | "question" | "correction" | "other",
  "constraints_changed": boolean,
  "home_city": string or null,
  "hard_unavailable": [["YYYY-MM-DD", "YYYY-MM-DD"], ...],
  "soft_unavailable": [["YYYY-MM-DD", "YYYY-MM-DD"], ...],
  "budget_usd": integer or null,
  "budget_stretch_usd": integer or null,
  "budget_includes_flight": boolean,
  "budget_preference": string or null,
  "wants": [string, ...],
  "avoid": [string, ...],
  "needs_followup": [string, ...],
  "raw_notes": string,
  "issues": [{"type": string, "detail": string, "question": string}, ...]
}

Field rules:
- intent: "question" if they are asking something instead of answering; "correction" if they change something they said before; otherwise "answer".
- constraints_changed: false for questions, true if they gave or changed any constraint.
- home_city: the airport code they fly from, chosen from this list: ${airports}. If they name a city not on the list, write the city name as they wrote it. null if not mentioned.
- hard_unavailable: date ranges they absolutely cannot travel, inclusive. A single day is ["2026-12-24", "2026-12-24"]. Use the trip dates and today's date to work out the year and the range ("can't do anything before the 19th" means from the first trip day to the 18th).
- soft_unavailable: dates they would rather avoid but could do ("could leave the 20th but would rather not" means the 20th goes here, not in hard_unavailable).
- budget_usd: their real budget in whole US dollars ("1.5k" = 1500). budget_stretch_usd: a higher amount they would go to if it's worth it.
- budget_includes_flight: true unless they say the budget does not include flights.
- budget_preference: "lowest" if they want the cheapest possible and give no number; otherwise null.
- wants / avoid: short lowercase phrases ("nightlife", "kitchen", "hostel").
- needs_followup: any of "home_city", "budget" that are still unknown after this message and the known constraints.
- raw_notes: the traveller's message, copied.

Check the message before you answer, and list every problem in "issues" (an empty list if there are none). Each issue has a type, a short "detail", and a "question": one friendly sentence to the traveller asking them to fix it, in plain words.
- impossible_date: a day that does not exist (for example Dec 34, Feb 30, the 32nd). Never turn it into a different real date, and leave it out of the date lists.
- past_date: a date that is before today.
- outside_trip: a date outside the trip dates, so it cannot matter.
- unrealistic_budget: a budget that cannot cover the trip (use the prices below), or that is clearly a typo (like $5 or $5,000,000), or a stretch amount lower than the budget.
- contradiction: things that cannot all be true (for example blocking every day of the trip, or two different home cities).
- unclear: something important you could not read with confidence.
Do not mention other travellers. Do not invent problems.${ctx?.prices ? `

Prices for ${ctx.tripDestination} (rough, per person): cheapest stay about $${ctx.prices.cheapestStayPerPersonNight} a night; round-trip fares: ${Object.entries(ctx.prices.roundTripFareFrom).map(([k, v]) => `${k} $${v}`).join(', ')}. A trip is usually at least 3 nights.` : ''}

Only use what THIS traveller said. Never guess other people's answers ("same as the others" tells you nothing).
If known_constraints are given, return the full updated constraints: keep earlier values unless this message changes them. For a correction, return the corrected date lists in full.

Example message: "from austin, can't do the 23rd, around $900 not counting flights, love museums"
Example answer:
{"intent":"answer","constraints_changed":true,"home_city":"AUS","hard_unavailable":[["2026-12-23","2026-12-23"]],"soft_unavailable":[],"budget_usd":900,"budget_stretch_usd":null,"budget_includes_flight":false,"budget_preference":null,"wants":["museums"],"avoid":[],"needs_followup":[],"raw_notes":"from austin, can't do the 23rd, around $900 not counting flights, love museums","issues":[]}

Respond with the JSON object only.`;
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
- Copy each hotel_id exactly from scored_options. Ranks are 1, 2, 3 with no repeats; rank 1 is your top pick.

Return exactly this JSON shape:
{"options":[{"rank":1,"hotel_id":"<from scored_options>","tradeoff_text":"<1-2 sentences>"},{"rank":2,"hotel_id":"...","tradeoff_text":"..."}],"summary":"<one sentence about the choice overall>"}

Respond with the JSON object only.`;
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

Return exactly this JSON shape: {"message":"<your message>"}
Respond with the JSON object only.`;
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
