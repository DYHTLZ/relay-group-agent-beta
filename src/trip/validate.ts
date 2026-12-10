/**
 * trip/validate.ts — sanity checks on dates and budgets (plain code).
 *
 * The AI reads messages; these checks catch answers that can't be real:
 * a day that doesn't exist ("Dec 34", "Feb 30"), dates already past or
 * outside the trip, and budgets that are nonsense or can't cover the
 * cheapest possible trip.
 */

import hotelsData  from '../../data/hotels.json' with { type: 'json' };
import flightsData from '../../data/flights.json' with { type: 'json' };
import { resolveAirport } from '../data/places.js';

type Range = [string, string];
export interface TripWindow { start: string; end: string }

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const MONTH_NAMES = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** "2026-12-24" is a real calendar date; "2026-12-34" and "2026-02-30" are not. */
export function isRealIsoDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/** The year a month falls in: this year, or next year if that month has passed. */
function yearFor(month: number, today: string): number {
  const [ty, tm] = today.split('-').map(Number);
  return month < tm ? ty + 1 : ty;
}

/**
 * Days written in the message that don't exist, as friendly descriptions:
 * "Dec 34", "34 December", "Feb 30" (outside a leap year), "12/34", "the 34th".
 */
export function findImpossibleDates(text: string, today: string): string[] {
  const found = new Set<string>();
  const check = (month: number, day: number, year?: number) => {
    const y = year ?? yearFor(month, today);
    if (day < 1 || day > daysInMonth(y, month)) {
      found.add(day > 31 || day < 1
        ? `${MONTH_NAMES[month]} ${day} (no month has ${day} days)`
        : `${MONTH_NAMES[month]} ${day} (${MONTH_NAMES[month]} ${y} has ${daysInMonth(y, month)} days)`);
    }
  };
  // "Dec 34", "December 34th, 2026"
  for (const m of text.matchAll(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,3})(?:st|nd|rd|th)?\\b(?:,?\\s*(\\d{4}))?`, 'gi'))) {
    check(MONTHS[m[1].toLowerCase()], Number(m[2]), m[3] ? Number(m[3]) : undefined);
  }
  // The end of a range in the same month: "Dec 18–34", "December 20 to 33rd"
  for (const m of text.matchAll(new RegExp(`\\b${MONTH_RE}\\s+\\d{1,3}(?:st|nd|rd|th)?\\s*(?:-|–|—|to|through|until)\\s*(\\d{1,3})(?:st|nd|rd|th)?\\b(?!\\s*${MONTH_RE})`, 'gi'))) {
    check(MONTHS[m[1].toLowerCase()], Number(m[2]));
  }
  // "34 Dec", "34th of December"
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,3})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b`, 'gi'))) {
    check(MONTHS[m[2].toLowerCase()], Number(m[1]));
  }
  // "12/34" (month/day)
  for (const m of text.matchAll(/(?<![\d$.,/])(\d{1,2})\/(\d{1,3})(?![\d/])/g)) {
    const mo = Number(m[1]), d = Number(m[2]);
    if (mo >= 1 && mo <= 12) check(mo, d);
  }
  // "the 34th", "on the 32nd", "by the 0th"
  for (const m of text.matchAll(/\b(?:the|on|by|before|after|until|till|from)\s+(?:the\s+)?(\d{1,3})(?:st|nd|rd|th)\b/gi)) {
    const d = Number(m[1]);
    if (d < 1 || d > 31) found.add(`the ${d}${ordinalSuffix(d)} (no month has ${d} days)`);
  }
  return [...found];
}

function ordinalSuffix(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
}

export function formatIso(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * Split date ranges into ones that can matter for this trip and ones that
 * can't: already in the past, or entirely outside the trip's dates.
 */
export function reviewDateRanges(ranges: Range[], today: string, window: TripWindow | null): { keep: Range[]; past: Range[]; outside: Range[] } {
  const keep: Range[] = [], past: Range[] = [], outside: Range[] = [];
  for (const r of ranges) {
    if (!isRealIsoDate(r[0]) || !isRealIsoDate(r[1])) continue;
    if (r[1] < today) past.push(r);
    else if (window && (r[1] < window.start || r[0] > window.end)) outside.push(r);
    else keep.push(r);
  }
  return { keep, past, outside };
}

/** Problems with the organiser's trip dates, or null if they look fine. */
export function checkTripWindow(text: string | null, window: TripWindow | null, today: string): string | null {
  if (!text) return null;
  const impossible = findImpossibleDates(text, today);
  if (impossible.length) return `${impossible[0]} isn't a real date.`;
  if (!window) return null;                                   // free text like "late December" is fine
  if (!isRealIsoDate(window.start) || !isRealIsoDate(window.end)) return "those dates aren't real calendar dates.";
  if (window.end < window.start) return 'the trip ends before it starts.';
  if (window.end < today) return 'those dates are already in the past.';
  const days = (Date.parse(window.end) - Date.parse(window.start)) / 86_400_000;
  if (days > 90) return 'that range is longer than 90 days. Give a shorter window, like "Dec 18–31".';
  return null;
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

/** Budgets outside this range are almost certainly typos. */
export const BUDGET_MIN_SENSIBLE = 50;
export const BUDGET_MAX_SENSIBLE = 100_000;

/** Nights used for the "cheapest possible trip" floor: deliberately short, so we only warn when it's truly impossible. */
export const FLOOR_NIGHTS = 3;

/**
 * Cheapest possible per-person cost of the trip from a home city: the
 * cheapest stay for FLOOR_NIGHTS nights (shared with the group where the
 * stay allows), plus the round-trip fare if the budget includes flights.
 */
export function cheapestTripCost(destination: string, homeCity: string | null, groupSize: number, includesFlight: boolean): number | null {
  const dest = (hotelsData as any).destinations?.[destination] as { hotels: Array<{ nightly_usd: number; per: string; max_guests: number }> } | undefined;
  if (!dest) return null;
  const g = Math.max(1, groupSize);
  const perPersonNight = Math.min(...dest.hotels.map(h =>
    h.per === 'bed' ? h.nightly_usd : (h.nightly_usd * Math.ceil(g / h.max_guests)) / g));
  let total = perPersonNight * FLOOR_NIGHTS;
  if (includesFlight) {
    const airport = resolveAirport(homeCity);
    const fare = airport ? (flightsData as any).round_trip_usd?.[destination]?.[airport] : undefined;
    if (typeof fare !== 'number') return null;   // can't judge without a fare
    total += fare;
  }
  return Math.round(total / 10) * 10;
}

export type BudgetVerdict =
  | { kind: 'ok' }
  | { kind: 'nonsense'; message: string }        // don't save; ask again
  | { kind: 'too_low'; message: string };        // save, but warn privately

export function judgeBudget(budget: number | null, stretch: number | null, floor: number | null, destinationName: string): BudgetVerdict {
  if (budget == null) return { kind: 'ok' };
  if (budget < BUDGET_MIN_SENSIBLE || budget > BUDGET_MAX_SENSIBLE) {
    return { kind: 'nonsense', message: `$${budget.toLocaleString('en-US')} doesn't look like a real trip budget. What's your rough total in US dollars, like **1500**?` };
  }
  if (stretch != null && stretch < budget) {
    return { kind: 'nonsense', message: `Your stretch amount ($${stretch.toLocaleString('en-US')}) is lower than your budget ($${budget.toLocaleString('en-US')}). What's the budget you're comfortable with?` };
  }
  const best = Math.max(budget, stretch ?? 0);
  if (floor != null && best < floor) {
    return { kind: 'too_low', message:
      `Heads up: the cheapest possible ${FLOOR_NIGHTS}-night trip to ${destinationName} from your city is about **$${floor.toLocaleString('en-US')}**, `
      + `so $${best.toLocaleString('en-US')} won't cover it. I've saved it, and options will show how far over each one is. Reply with a new number any time to change it.` };
  }
  return { kind: 'ok' };
}

// ---------------------------------------------------------------------------
// Double check: the AI flags problems first, code confirms them
// ---------------------------------------------------------------------------

export type IssueType = 'impossible_date' | 'past_date' | 'outside_trip' | 'unrealistic_budget' | 'contradiction' | 'unclear';
export interface CodeFlag { type: IssueType; message: string }
export interface AiIssue { type: IssueType; detail: string; question: string }

export interface Reconciled {
  /** Messages for the traveller, in order. */
  notes: string[];
  /** For the logs: how the two checks compared, per issue type. */
  audit: Array<{ type: IssueType; ai: boolean; code: boolean; shown: 'code' | 'ai' | 'none' }>;
}

/**
 * Combine the AI's flags with code's own checks.
 * - When both flag the same kind of problem, code's message is shown (it has exact figures).
 * - Past and out-of-trip dates are pure arithmetic: code alone decides, so an
 *   AI flag code can't confirm is dropped.
 * - A budget the AI calls unrealistic is shown only if code agrees it's tight
 *   (under twice the cheapest possible trip), or code can't price the trip.
 * - Impossible days, contradictions and unclear answers the AI spots are shown,
 *   since code may not recognise every way of writing them.
 * - Code's own flags are always shown. At most one note per type.
 */
export function reconcileIssues(code: CodeFlag[], ai: AiIssue[], budget: { best: number | null; floor: number | null }): Reconciled {
  const types: IssueType[] = ['impossible_date', 'past_date', 'outside_trip', 'unrealistic_budget', 'contradiction', 'unclear'];
  const notes: string[] = [];
  const audit: Reconciled['audit'] = [];
  for (const type of types) {
    const c = code.filter(f => f.type === type);
    const a = ai.find(i => i.type === type);
    let shown: 'code' | 'ai' | 'none' = 'none';
    if (c.length) {
      notes.push(...c.map(f => f.message));
      shown = 'code';
    } else if (a) {
      const confirmable = type === 'past_date' || type === 'outside_trip';
      const budgetPlausible = type !== 'unrealistic_budget'
        || budget.floor == null || budget.best == null || budget.best < budget.floor * 2;
      if (!confirmable && budgetPlausible) {
        notes.push(`⚠️ ${a.question}`);
        shown = 'ai';
      }
    }
    if (c.length || a) audit.push({ type, ai: !!a, code: c.length > 0, shown });
  }
  return { notes, audit };
}

/** True if the blocked ranges cover every day of the trip window. */
export function blocksWholeTrip(ranges: Array<[string, string]>, window: TripWindow | null): boolean {
  if (!window) return false;
  for (let d = window.start; d <= window.end; d = nextDay(d)) {
    if (!ranges.some(r => r[0] <= d && d <= r[1])) return false;
  }
  return true;
}

function nextDay(iso: string): string {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

/** Cheapest stay per person per night, and fares from each home airport, for the AI's budget check. */
export function priceHints(destination: string, groupSize: number): { cheapestStayPerPersonNight: number; roundTripFareFrom: Record<string, number> } | undefined {
  const dest = (hotelsData as any).destinations?.[destination] as { hotels: Array<{ nightly_usd: number; per: string; max_guests: number }> } | undefined;
  const fares = (flightsData as any).round_trip_usd?.[destination] as Record<string, number> | undefined;
  if (!dest || !fares) return undefined;
  const g = Math.max(1, groupSize);
  const night = Math.min(...dest.hotels.map(h => h.per === 'bed' ? h.nightly_usd : (h.nightly_usd * Math.ceil(g / h.max_guests)) / g));
  return { cheapestStayPerPersonNight: Math.round(night), roundTripFareFrom: fares };
}
