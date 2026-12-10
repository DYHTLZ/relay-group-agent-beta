/**
 * ai/dateRules.ts — date arithmetic the model is bad at, done in plain code.
 *
 * Small models read "can't do anything before the 19th" fine but often get the
 * boundary day wrong. These rules take the model's reading and correct the
 * dates using the trip's actual date range. Only clear, common phrasings are
 * handled; anything else is left exactly as the model read it.
 */

import type { UnderstandResult } from './schemas.js';

type Range = [string, string];
export interface TripWindow { start: string; end: string }

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/**
 * "Dec 18–31", "Dec 18-31, 2026", "Dec 28 - Jan 3", "December 18 to 31" ->
 * { start, end } in ISO. The year is assumed to be the next time those dates
 * come round after `today` unless it's written.
 */
export function parseTripWindow(text: string | null | undefined, today: string): TripWindow | null {
  if (!text) return null;
  const m = /([a-z]{3})[a-z]*\.?\s*(\d{1,2})\s*(?:[-–—]|to|through|until|thru)\s*(?:([a-z]{3})[a-z]*\.?\s*)?(\d{1,2})(?:\s*,?\s*(\d{4}))?/i.exec(text);
  if (!m) return null;
  const m1 = MONTHS[m[1].toLowerCase()];
  const m2 = m[3] ? MONTHS[m[3].toLowerCase()] : m1;
  if (!m1 || !m2) return null;
  const [ty, tm] = today.split('-').map(Number);
  let y1 = m[5] ? Number(m[5]) : (m1 < tm ? ty + 1 : ty);
  let y2 = m2 < m1 ? y1 + 1 : y1;
  if (m[5] && m2 < m1) { y2 = Number(m[5]); y1 = y2 - 1; }
  const start = iso(y1, m1, Number(m[2])), end = iso(y2, m2, Number(m[4]));
  const real = (d: string) => { const [y, mo, da] = d.split('-').map(Number); return da >= 1 && da <= new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
  if (!real(start) || !real(end)) return null;   // "Dec 18–34" is not a trip window
  return { start, end };
}

/** The date inside the trip window that falls on day-of-month `n`. */
export function dayInWindow(n: number, w: TripWindow): string | null {
  for (let d = w.start; d <= w.end; d = addDays(d, 1)) {
    if (Number(d.slice(8, 10)) === n) return d;
  }
  return null;
}

const overlaps = (a: Range, b: Range) => a[0] <= b[1] && b[0] <= a[1];
const contains = (r: Range, d: string) => r[0] <= d && d <= r[1];

/** Remove one day from a list of ranges, splitting a range if needed. */
export function removeDay(ranges: Range[], d: string): Range[] {
  const out: Range[] = [];
  for (const r of ranges) {
    if (!contains(r, d)) { out.push(r); continue; }
    if (r[0] < d) out.push([r[0], addDays(d, -1)]);
    if (d < r[1]) out.push([addDays(d, 1), r[1]]);
  }
  return out;
}

// A day of the month, not part of a price or bigger number ("$1200" never matches)
const DAY = String.raw`(?<![\d$.,])(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b(?![\d,.]\d)`;
const sentences = (text: string) => text.split(/(?<=[.!?;])\s+|\s+but\s+/i);

export function applyDateRules(message: string, r: UnderstandResult, w: TripWindow | null): UnderstandResult {
  if (!w) return r;
  let hard = [...r.hard_unavailable] as Range[];
  let soft = [...r.soft_unavailable] as Range[];

  for (const s of sentences(message)) {
    // "can't do anything before the 19th" -> unavailable from trip start to the 18th
    const before = new RegExp(String.raw`\b(?:can'?t|cannot|not|nothing|no)\b.*\bbefore\s+${DAY}`, 'i').exec(s);
    if (before) {
      const day = dayInWindow(Number(before[1]), w);
      if (day && day > w.start) {
        const rule: Range = [w.start, addDays(day, -1)];
        hard = hard.filter(x => !overlaps(x, rule) && !contains(x, day));
        hard.push(rule);
      }
    }

    // "have to be back by the 28th" -> unavailable from the 28th to trip end
    const backBy = new RegExp(String.raw`\b(?:back|home|return(?:ed)?)\s+(?:home\s+)?by\s+${DAY}`, 'i').exec(s);
    if (backBy) {
      const day = dayInWindow(Number(backBy[1]), w);
      if (day) {
        const rule: Range = [day, w.end];
        hard = hard.filter(x => !overlaps(x, rule));
        hard.push(rule);
      }
    }

    // "can't do anything after the 27th" -> unavailable from the 28th to trip end
    const after = new RegExp(String.raw`\b(?:can'?t|cannot|not|nothing|no)\b.*\bafter\s+${DAY}`, 'i').exec(s);
    if (after && !backBy) {
      const day = dayInWindow(Number(after[1]), w);
      if (day && day < w.end) {
        const rule: Range = [addDays(day, 1), w.end];
        hard = hard.filter(x => !overlaps(x, rule) && !contains(x, day));
        hard.push(rule);
      }
    }

    // "I CAN do the 19th now", "the 19th works now", "free on the 19th" -> that day is fine
    const freeAgain = new RegExp(String.raw`\b(?:i\s+)?can\s+(?:now\s+|actually\s+)?do\s+${DAY}|(?<![\d$.,])\b(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s+(?:works|is fine|is ok)|\bfree\s+on\s+${DAY}`, 'i').exec(s);
    if (freeAgain) {
      const n = Number(freeAgain[1] ?? freeAgain[2] ?? freeAgain[3]);
      const day = dayInWindow(n, w);
      if (day) { hard = removeDay(hard, day); soft = removeDay(soft, day); }
    }
  }

  // "could leave the 20th but would rather not" -> the 20th is a soft "no"
  const rather = /\b(?:rather not|prefer not|ideally not|would rather avoid)\b/i;
  if (rather.test(message)) {
    const clause = message.split(rather)[0];
    const days = [...clause.matchAll(new RegExp(DAY, 'gi'))].map(x => Number(x[1])).filter(n => n >= 1 && n <= 31);
    const n = days.at(-1);
    const day = n ? dayInWindow(n, w) : null;
    if (day && !hard.some(x => contains(x, day)) && !soft.some(x => contains(x, day))) soft.push([day, day]);
  }

  const sort = (a: Range[]) => a.sort((x, y) => x[0].localeCompare(y[0]));
  return { ...r, hard_unavailable: sort(hard), soft_unavailable: sort(soft) };
}

/** Which required answers are still missing, decided by code, not the model. */
export function missingAnswers(r: UnderstandResult, known: Partial<UnderstandResult> | null): string[] {
  const missing: string[] = [];
  if (!(r.home_city ?? known?.home_city)) missing.push('home_city');
  if ((r.budget_usd ?? known?.budget_usd) == null) missing.push('budget');
  return missing;
}
