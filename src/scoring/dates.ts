/**
 * scoring/dates.ts — pure date-window logic
 *
 * Hard and soft date constraints arrive as ISO-date ranges.
 * All computations are done in UTC calendar days (no time-of-day).
 */

export type DateRange = [string, string]; // [YYYY-MM-DD, YYYY-MM-DD] inclusive

export interface MemberDateConstraints {
  memberId: number;
  hard_unavailable: DateRange[];
  soft_unavailable: DateRange[];
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Convert ISO date string to a numeric day key YYYYMMDD for fast arithmetic. */
function toDay(iso: string): number {
  return parseInt(iso.replace(/-/g, ''), 10);
}

/** Expand a range into a set of day keys. */
function expandRange([start, end]: DateRange): Set<number> {
  const result = new Set<number>();
  const s = new Date(start + 'T00:00:00Z');
  const e = new Date(end   + 'T00:00:00Z');
  for (const d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
    result.add(toDay(d.toISOString().slice(0, 10)));
  }
  return result;
}

/** Convert a day key back to an ISO date string. */
function fromDay(day: number): string {
  const s = day.toString();
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** Enumerate all calendar days in a range (ISO strings). */
function daysInRange([start, end]: DateRange): string[] {
  const days: string[] = [];
  const s = new Date(start + 'T00:00:00Z');
  const e = new Date(end   + 'T00:00:00Z');
  for (const d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

/** Merge multiple Sets into one. */
function unionSets<T>(sets: Set<T>[]): Set<T> {
  const result = new Set<T>();
  for (const s of sets) for (const v of s) result.add(v);
  return result;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface CommonWindowsResult {
  /** Contiguous ranges of days no member has as hard-unavailable. */
  available: DateRange[];
  /** Number of soft-preference conflicts per available day (day -> count). */
  softConflicts: Record<string, number>;
}

/**
 * Find the date windows where ALL members are available (no hard blocks).
 * Ranks by the number of soft-preference conflicts (fewer = better).
 *
 * @param members   Active members with their constraints
 * @param tripRange The outer trip window to constrain the search within
 */
export function commonDateWindows(
  members: MemberDateConstraints[],
  tripRange: DateRange,
): CommonWindowsResult {
  if (members.length === 0) {
    return { available: [tripRange], softConflicts: {} };
  }

  // Build the union of all hard-unavailable days across all members
  const hardBlocked = unionSets(
    members.flatMap(m => m.hard_unavailable.map(expandRange)),
  );

  // Build soft-conflict count per day
  const softConflicts: Record<string, number> = {};
  for (const m of members) {
    for (const range of m.soft_unavailable) {
      for (const day of daysInRange(range)) {
        softConflicts[day] = (softConflicts[day] ?? 0) + 1;
      }
    }
  }

  // Walk the trip range and collect contiguous available segments
  const allDays = daysInRange(tripRange);
  const available: DateRange[] = [];
  let segStart: string | null = null;
  let segPrev:  string | null = null;

  for (const day of allDays) {
    const dayKey = toDay(day);
    if (!hardBlocked.has(dayKey)) {
      if (segStart === null) {
        segStart = day;
      }
      segPrev = day;
    } else {
      if (segStart !== null && segPrev !== null) {
        available.push([segStart, segPrev]);
      }
      segStart = null;
      segPrev  = null;
    }
  }
  if (segStart !== null && segPrev !== null) {
    available.push([segStart, segPrev]);
  }

  return { available, softConflicts };
}

/**
 * Given a list of available windows, return the window with the fewest soft conflicts.
 * Returns null if there are no available windows.
 */
export function bestDateWindow(
  windows: DateRange[],
  softConflicts: Record<string, number>,
): DateRange | null {
  if (windows.length === 0) return null;

  return windows.reduce<DateRange>((best, current) => {
    const scoreOf = (r: DateRange) =>
      daysInRange(r).reduce((n, d) => n + (softConflicts[d] ?? 0), 0);
    return scoreOf(current) < scoreOf(best) ? current : best;
  }, windows[0]);
}
