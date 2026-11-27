import { describe, it, expect } from 'vitest';
import { commonDateWindows, bestDateWindow, type DateRange } from '../../src/scoring/dates.js';
import { MEMBER_DATE_CONSTRAINTS } from '../fixtures/members.js';

const TRIP_RANGE: DateRange = ['2026-12-18', '2026-12-31'];

describe('commonDateWindows', () => {
  it('returns the full trip range when there are no constraints', () => {
    const result = commonDateWindows([], TRIP_RANGE);
    expect(result.available).toEqual([TRIP_RANGE]);
    expect(result.softConflicts).toEqual({});
  });

  it('removes hard-blocked days from one member (Dec 18 blocked)', () => {
    const result = commonDateWindows(
      [{ memberId: 1, hard_unavailable: [['2026-12-18', '2026-12-18']], soft_unavailable: [] }],
      TRIP_RANGE,
    );
    // Dec 18 is gone; first available segment starts Dec 19
    expect(result.available[0][0]).toBe('2026-12-19');
  });

  it('removes hard-blocked days from multiple members (Dec 18 + Dec 24–25 + Dec 28–31)', () => {
    const result = commonDateWindows(MEMBER_DATE_CONSTRAINTS, TRIP_RANGE);
    // No day in Dec 18, 24, 25, 28–31 should appear in any available range
    const blocked = new Set(['2026-12-18','2026-12-24','2026-12-25','2026-12-28','2026-12-29','2026-12-30','2026-12-31']);
    for (const [start, end] of result.available) {
      const s = new Date(start + 'T00:00:00Z');
      const e = new Date(end   + 'T00:00:00Z');
      for (const d = new Date(s); d <= e; d.setUTCDate(d.getUTCDate() + 1)) {
        expect(blocked.has(d.toISOString().slice(0, 10))).toBe(false);
      }
    }
  });

  it('records soft conflicts correctly', () => {
    const result = commonDateWindows(MEMBER_DATE_CONSTRAINTS, TRIP_RANGE);
    // Dec 20 has one soft conflict (member 2)
    expect(result.softConflicts['2026-12-20']).toBe(1);
    // No soft conflict on Dec 19
    expect(result.softConflicts['2026-12-19'] ?? 0).toBe(0);
  });

  it('returns empty available when every day is hard-blocked', () => {
    const result = commonDateWindows(
      [{ memberId: 1, hard_unavailable: [TRIP_RANGE], soft_unavailable: [] }],
      TRIP_RANGE,
    );
    expect(result.available).toHaveLength(0);
  });

  it('handles a single-day hard block splitting the range into two segments', () => {
    const result = commonDateWindows(
      [{ memberId: 1, hard_unavailable: [['2026-12-21', '2026-12-21']], soft_unavailable: [] }],
      ['2026-12-20', '2026-12-22'],
    );
    expect(result.available).toHaveLength(2);
    expect(result.available[0]).toEqual(['2026-12-20', '2026-12-20']);
    expect(result.available[1]).toEqual(['2026-12-22', '2026-12-22']);
  });

  it('handles no-overlap case (all days blocked by different members)', () => {
    const result = commonDateWindows(
      [
        { memberId: 1, hard_unavailable: [['2026-12-18', '2026-12-19']], soft_unavailable: [] },
        { memberId: 2, hard_unavailable: [['2026-12-20', '2026-12-21']], soft_unavailable: [] },
      ],
      ['2026-12-18', '2026-12-21'],
    );
    expect(result.available).toHaveLength(0);
  });

  it('handles one flexible person (soft only, all hard days clear)', () => {
    const result = commonDateWindows(
      [{ memberId: 1, hard_unavailable: [], soft_unavailable: [['2026-12-19', '2026-12-19']] }],
      ['2026-12-19', '2026-12-21'],
    );
    // Dec 19 should still be available (only soft)
    const allDays = result.available.flatMap(([s, e]) => {
      const days: string[] = [];
      const sd = new Date(s + 'T00:00:00Z');
      const ed = new Date(e + 'T00:00:00Z');
      for (const d = new Date(sd); d <= ed; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
      return days;
    });
    expect(allDays).toContain('2026-12-19');
    expect(result.softConflicts['2026-12-19']).toBe(1);
  });
});

describe('bestDateWindow', () => {
  it('returns null for empty windows', () => {
    expect(bestDateWindow([], {})).toBeNull();
  });

  it('picks the window with the fewest soft conflicts', () => {
    const windows: DateRange[] = [
      ['2026-12-19', '2026-12-21'],  // includes Dec 20 (1 soft conflict)
      ['2026-12-22', '2026-12-24'],  // no soft conflicts
    ];
    const softConflicts = { '2026-12-20': 1 };
    const best = bestDateWindow(windows, softConflicts);
    expect(best).toEqual(['2026-12-22', '2026-12-24']);
  });
});
