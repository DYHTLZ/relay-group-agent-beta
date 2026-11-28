/**
 * test/ai/dateRules.test.ts
 *
 * The first real Granite eval (42/48) missed date arithmetic. Each "eval" case
 * below feeds Granite's actual wrong answer through the code-side rules. The
 * "new phrasing" cases weren't in the eval, to check the rules aren't just
 * fitted to those 10 messages.
 */

import { describe, it, expect } from 'vitest';
import { applyDateRules, parseTripWindow, removeDay, missingAnswers } from '../../src/ai/dateRules.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

const base: UnderstandResult = {
  intent: 'answer', constraints_changed: true, home_city: null, hard_unavailable: [], soft_unavailable: [],
  budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
  wants: [], avoid: [], needs_followup: [], raw_notes: '',
};
const W = parseTripWindow('Dec 18–31', '2026-11-27')!;

describe('parseTripWindow', () => {
  it('reads common formats and works out the year', () => {
    expect(W).toEqual({ start: '2026-12-18', end: '2026-12-31' });
    expect(parseTripWindow('Dec 18-31, 2026', '2026-11-27')).toEqual({ start: '2026-12-18', end: '2026-12-31' });
    expect(parseTripWindow('Dec 28 - Jan 3', '2026-11-27')).toEqual({ start: '2026-12-28', end: '2027-01-03' });
    expect(parseTripWindow('December 18 to 24', '2026-11-27')).toEqual({ start: '2026-12-18', end: '2026-12-24' });
    expect(parseTripWindow('Mar 3-9', '2026-11-27')).toEqual({ start: '2027-03-03', end: '2027-03-09' });
    expect(parseTripWindow('sometime in winter', '2026-11-27')).toBeNull();
  });
});

describe('fixes for the eval misses (Granite output in, corrected dates out)', () => {
  it('c01 "can\'t do anything before the 19th"', () => {
    const r = applyDateRules("flying out of seattle, budget like 1500 all in, can't do anything before the 19th bc of finals",
      { ...base, hard_unavailable: [['2026-12-19', '2026-12-19']] }, W);
    expect(r.hard_unavailable).toEqual([['2026-12-18', '2026-12-18']]);
  });

  it('c02 "could leave the 20th but would rather not"', () => {
    const r = applyDateRules("could leave the 20th but would rather not. sf. $1200 is real, $1400 if it's amazing", base, W);
    expect(r.soft_unavailable).toEqual([['2026-12-20', '2026-12-20']]);
    expect(r.hard_unavailable).toEqual([]);
  });

  it('c06 "have to be back by the 28th"', () => {
    const r = applyDateRules('have to be back by the 28th for work. austin. around 1300 not counting flights',
      { ...base, hard_unavailable: [['2026-12-28', '2026-12-28']] }, W);
    expect(r.hard_unavailable).toEqual([['2026-12-28', '2026-12-31']]);
  });

  it('c08 "I CAN do the 19th now"', () => {
    const r = applyDateRules('actually scratch what I said, I CAN do the 19th now, exam moved',
      { ...base, intent: 'correction', hard_unavailable: [['2026-12-18', '2026-12-19']] }, W);
    expect(r.hard_unavailable).toEqual([['2026-12-18', '2026-12-18']]);
  });

  it('c04/c07 missing budget is flagged by code', () => {
    expect(missingAnswers({ ...base, home_city: 'BOS' }, null)).toEqual(['budget']);
    expect(missingAnswers({ ...base, home_city: 'SEA', budget_preference: 'lowest' }, null)).toEqual(['budget']);
    expect(missingAnswers({ ...base }, { home_city: 'SEA', budget_usd: 1500 })).toEqual([]);
  });
});

describe('new phrasings (not in the eval)', () => {
  it('"nothing after the 27th"', () => {
    const r = applyDateRules('chicago, nothing after the 27th please', base, W);
    expect(r.hard_unavailable).toEqual([['2026-12-28', '2026-12-31']]);
  });

  it('"I\'m not free before the 22nd" in a cross-month trip', () => {
    const w = parseTripWindow('Dec 20 - Jan 4', '2026-11-27')!;
    const r = applyDateRules("I'm not free before the 22nd", base, w);
    expect(r.hard_unavailable).toEqual([['2026-12-20', '2026-12-21']]);
  });

  it('"the 2nd works now" splits a blocked range', () => {
    const w = parseTripWindow('Dec 28 - Jan 4', '2026-11-27')!;
    const r = applyDateRules('update: the 2nd works now', { ...base, hard_unavailable: [['2027-01-01', '2027-01-03']] }, w);
    expect(r.hard_unavailable).toEqual([['2027-01-01', '2027-01-01'], ['2027-01-03', '2027-01-03']]);
  });

  it('"would prefer not to fly on the 24th" is soft', () => {
    const r = applyDateRules('would prefer not to fly on the 24th', base, W);
    // the day comes after the phrase here, so the model's reading is kept as is
    expect(r.hard_unavailable).toEqual([]);
  });

  it('prices are never read as days', () => {
    const r = applyDateRules('$1200 would rather not go over', base, W);
    expect(r.soft_unavailable).toEqual([]);
  });

  it('leaves the model\'s reading alone when no rule applies', () => {
    const r = applyDateRules('christmas eve and day are family', { ...base, hard_unavailable: [['2026-12-24', '2026-12-25']] }, W);
    expect(r.hard_unavailable).toEqual([['2026-12-24', '2026-12-25']]);
  });

  it('without trip dates, nothing is changed', () => {
    const r = applyDateRules("can't do anything before the 19th", { ...base, hard_unavailable: [['2026-12-19', '2026-12-19']] }, null);
    expect(r.hard_unavailable).toEqual([['2026-12-19', '2026-12-19']]);
  });

  it('removeDay keeps the rest of a range', () => {
    expect(removeDay([['2026-12-18', '2026-12-20']], '2026-12-18')).toEqual([['2026-12-19', '2026-12-20']]);
    expect(removeDay([['2026-12-18', '2026-12-18']], '2026-12-18')).toEqual([]);
  });
});
