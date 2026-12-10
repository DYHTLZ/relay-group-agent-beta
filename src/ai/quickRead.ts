/**
 * ai/quickRead.ts — a plain-code reader for clear answers, used only when the
 * AI is unavailable. It picks out a known home city, a budget and a few
 * common wishes. Dates are left to the AI or the step-by-step questions.
 */
import type { UnderstandResult } from './schemas.js';
import { resolveAirport } from '../data/places.js';

const WISHES: Array<[RegExp, string]> = [
  [/\bfood|restaurants?|eat(ing)?\b/i, 'food'],
  [/\bnight ?life|bars?|clubs?\b/i, 'nightlife'],
  [/\bmuseums?|galler(y|ies)\b/i, 'museums'],
  [/\bbeach(es)?\b/i, 'beach'],
  [/\bkitchen|cook\b/i, 'kitchen'],
  [/\bshopping\b/i, 'shopping'],
  [/\bhistory|historic\b/i, 'history'],
  [/\bluxury|high[- ]quality|upscale|fancy|nice hotels?\b/i, 'luxury'],
];

function money(n: string, k?: string): number {
  return Math.round(Number(n.replace(/,/g, '')) * (k ? 1000 : 1));
}

/** "budget 4000-5000", "$1,500", "around 1.5k", "2k to 3k" -> budget (and stretch). */
export function readBudget(text: string): { budget: number; stretch: number | null } | null {
  const NUM = String.raw`\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?`;
  const range = new RegExp(String.raw`${NUM}\s*(?:-|–|to)\s*${NUM}(?!\s*(?:st|nd|rd|th)\b)`, 'i').exec(text);
  if (range) {
    const a = money(range[1], range[2] ?? range[4]), b = money(range[3], range[4]);
    if (a >= 100 && b >= a) return { budget: a, stretch: b > a ? b : null };
  }
  for (const m of text.matchAll(new RegExp(String.raw`${NUM}(?!\s*(?:st|nd|rd|th)\b)`, 'gi'))) {
    const v = money(m[1], m[2]);
    const isMoney = m[0].includes('$') || !!m[2] || v >= 300;   // "the 19th" or "5 people" are not budgets
    if (isMoney && v >= 100) return { budget: v, stretch: null };
  }
  return null;
}

export function quickRead(text: string): UnderstandResult | null {
  const home = resolveAirport(text);
  const budget = readBudget(text);
  const wants = WISHES.filter(([re]) => re.test(text)).map(([, w]) => w);
  if (!home && !budget && wants.length === 0) return null;
  return {
    intent: 'answer', constraints_changed: true, home_city: home,
    hard_unavailable: [], soft_unavailable: [],
    budget_usd: budget?.budget ?? null, budget_stretch_usd: budget?.stretch ?? null,
    budget_includes_flight: !/not (counting|including) (flights?|airfare)|excluding flights?/i.test(text),
    budget_preference: null, wants, avoid: [], needs_followup: [], raw_notes: text,
  };
}
