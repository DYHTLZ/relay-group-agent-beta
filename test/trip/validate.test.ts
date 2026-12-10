/**
 * test/trip/validate.test.ts — impossible dates, past or out-of-trip dates,
 * and budgets that are nonsense or can't cover the cheapest trip.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  findImpossibleDates, isRealIsoDate, reviewDateRanges, checkTripWindow,
  cheapestTripCost, judgeBudget,
} from '../../src/trip/validate.js';
import { parseTripWindow } from '../../src/ai/dateRules.js';
import { normalizeUnderstand } from '../../src/ai/schemas.js';
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId } from '../../src/db/queries/trips.js';
import { getMembersForTrip } from '../../src/db/queries/members.js';
import { getConstraintsByMemberId } from '../../src/db/queries/constraints.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';

const TODAY = '2026-12-09';

describe('impossible dates', () => {
  it('spots days that do not exist', () => {
    expect(findImpossibleDates("can't do dec 34", TODAY)).toEqual(['December 34 (no month has 34 days)']);
    expect(findImpossibleDates('flying out 34th of December', TODAY)[0]).toMatch(/December 34/);
    expect(findImpossibleDates('back by 12/34', TODAY)[0]).toMatch(/December 34/);
    expect(findImpossibleDates('not before the 32nd', TODAY)[0]).toMatch(/the 32nd/);
    expect(findImpossibleDates('Feb 30 works', TODAY)[0]).toMatch(/February 2027 has 28 days/);
    expect(findImpossibleDates('nov 31 please', TODAY)[0]).toMatch(/November 2027 has 30 days/);
  });

  it('leaves real dates, prices and fractions alone', () => {
    expect(findImpossibleDates("can't do dec 24 or the 31st", TODAY)).toEqual([]);
    expect(findImpossibleDates('budget 4000-5000, about 1/2 of it on food', TODAY)).toEqual([]);
    expect(findImpossibleDates('Feb 29, 2028', TODAY)).toEqual([]);   // leap year
  });

  it('impossible ISO dates never get through parsing', () => {
    expect(isRealIsoDate('2026-12-34')).toBe(false);
    expect(isRealIsoDate('2027-02-29')).toBe(false);
    expect(isRealIsoDate('2028-02-29')).toBe(true);
    const r: any = normalizeUnderstand({ hard_unavailable: [['2026-12-34', '2026-12-34'], ['2026-12-24', '2026-12-24']] });
    expect(r.hard_unavailable).toEqual([['2026-12-24', '2026-12-24']]);
    expect(parseTripWindow('Dec 18–34', TODAY)).toBeNull();
  });
});

describe('trip dates and blocked dates', () => {
  it('checks the organiser\'s window', () => {
    const w = (t: string) => parseTripWindow(t, TODAY);
    expect(checkTripWindow('Dec 18–31', w('Dec 18–31'), TODAY)).toBeNull();
    expect(checkTripWindow('Dec 18–34', w('Dec 18–34'), TODAY)).toMatch(/December 34.*isn't a real date/);
    expect(checkTripWindow('Dec 1–5, 2026', w('Dec 1–5, 2026'), TODAY)).toMatch(/past/);
    expect(checkTripWindow('Dec 1 - Apr 30', w('Dec 1 - Apr 30'), TODAY)).toMatch(/90 days/);
    expect(checkTripWindow('late December', null, TODAY)).toBeNull();
  });

  it('drops past and out-of-trip dates', () => {
    const w = { start: '2026-12-18', end: '2026-12-31' };
    const r = reviewDateRanges([['2026-12-01', '2026-12-02'], ['2027-03-01', '2027-03-01'], ['2026-12-24', '2026-12-25']], TODAY, w);
    expect(r.keep).toEqual([['2026-12-24', '2026-12-25']]);
    expect(r.past).toHaveLength(1);
    expect(r.outside).toHaveLength(1);
  });
});

describe('budgets', () => {
  it('knows the cheapest possible trip', () => {
    const tokyoFromChicago = cheapestTripCost('TYO', 'ORD', 5, true)!;
    expect(tokyoFromChicago).toBeGreaterThan(1250);          // fare alone is $1,250
    expect(cheapestTripCost('CHI', 'ORD', 5, true)).toBeLessThan(200);   // local trip, no flight
    expect(cheapestTripCost('TYO', null, 5, true)).toBeNull();          // unknown city: no judgement
  });

  it('judges nonsense, too-low and fine budgets', () => {
    expect(judgeBudget(5, null, 1400, 'Tokyo').kind).toBe('nonsense');
    expect(judgeBudget(5_000_000, null, 1400, 'Tokyo').kind).toBe('nonsense');
    expect(judgeBudget(2000, 1500, 1400, 'Tokyo').kind).toBe('nonsense');      // stretch below budget
    const low = judgeBudget(300, null, 1400, 'Tokyo');
    expect(low.kind).toBe('too_low');
    expect((low as any).message).toContain('$1,400');
    expect(judgeBudget(1300, 1600, 1400, 'Tokyo').kind).toBe('ok');            // stretch covers it
    expect(judgeBudget(null, null, 1400, 'Tokyo').kind).toBe('ok');
  });
});

// ---------------------------------------------------------------------------
// In the conversation
// ---------------------------------------------------------------------------

const base = {
  intent: 'answer', constraints_changed: true, home_city: null, hard_unavailable: [], soft_unavailable: [],
  budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
  wants: [], avoid: [], needs_followup: [], raw_notes: '',
};

async function setup(answer: object, roughDates = 'Dec 18–31') {
  const llm = { warmup: vi.fn(), understand: vi.fn().mockResolvedValue({ ...base, ...answer }), propose: vi.fn(), speak: vi.fn() };
  const scheduler = { scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(), cancel: vi.fn(), cancelAllForTrip: vi.fn() };
  const card = { id: 'card', edit: vi.fn().mockResolvedValue(undefined) };
  const client = {
    users: { fetch: vi.fn().mockResolvedValue({ createDM: async () => ({ send: vi.fn().mockResolvedValue({}) }) }) },
    channels: { fetch: vi.fn().mockResolvedValue({ isDMBased: () => false, send: vi.fn().mockResolvedValue({}), messages: { fetch: vi.fn().mockResolvedValue(card) } }) },
  };
  const svc = new TripServiceImpl(client as any, llm as any, scheduler as any);
  const create = { editReply: vi.fn().mockResolvedValue({ id: 'card' }), deferred: true };
  await svc.createTrip({ guildId: 'g', channelId: 'ch', organiserId: 'o', destination: 'TYO', roughDates, deadlineStr: null, interaction: create as any });
  const trip = getTripByChannelId('ch');
  if (trip) {
    for (const id of ['me', 'friend']) {
      await svc.joinTrip({ tripCode: trip.code, discordUser: { id, username: id, displayName: id, nickname: null }, guildId: 'g', interaction: { editReply: vi.fn(), deferred: true } as any });
    }
  }
  const say = async (text: string) => {
    const reply = vi.fn().mockResolvedValue(undefined);
    await svc.handleDmIntake({ discordUserId: 'me', text, message: { author: { id: 'me' }, channel: {}, reply } as any });
    const last = reply.mock.calls.at(-1)?.[0];
    return typeof last === 'string' ? last : last?.content;
  };
  const me = () => getMembersForTrip(trip!.id).find(m => m.discord_user_id === 'me')!;
  return { say, me, create, trip };
}

describe('the bot pushes back on impossible answers', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  it('"Dec 34": keeps the city and budget, saves no dates, asks which day', async () => {
    // the AI "helpfully" turned Dec 34 into Jan 3
    const { say, me } = await setup({ home_city: 'ORD', budget_usd: 3000, hard_unavailable: [['2027-01-03', '2027-01-03']] });
    const r = await say("chicago, 3000, I can't fly on dec 34");
    expect(r).toMatch(/December 34 .*isn't a real date/);
    const c = getConstraintsByMemberId(me().id)!;
    expect(c.home_city).toBe('ORD');
    expect(c.budget_usd).toBe(3000);
    expect(JSON.parse(c.hard_unavailable)).toEqual([]);
  });

  it('a $5 budget is not saved, and is asked again', async () => {
    const { say, me } = await setup({ home_city: 'ORD', budget_usd: 5 });
    const r = await say('chicago, 5 dollars');
    expect(r).toMatch(/doesn't look like a real trip budget/);
    expect(getConstraintsByMemberId(me().id)!.budget_usd).toBeNull();
  });

  it('a budget below the cheapest Tokyo trip is saved with a private warning', async () => {
    const { say, me } = await setup({ home_city: 'ORD', budget_usd: 400 });
    const r = await say('chicago, 400');
    expect(r).toMatch(/cheapest possible 3-night trip to Tokyo .* about \*\*\$1,[0-9]{3}\*\*/);
    expect(getConstraintsByMemberId(me().id)!.budget_usd).toBe(400);
  });

  it('past dates are left out and explained', async () => {
    const { say, me } = await setup({ home_city: 'ORD', budget_usd: 3000, hard_unavailable: [['2025-12-24', '2025-12-25']] });
    const r = await say("chicago, 3000, can't do christmas 2025");
    expect(r).toMatch(/already in the past/);
    expect(JSON.parse(getConstraintsByMemberId(me().id)!.hard_unavailable)).toEqual([]);
  });

  it('/newtrip rejects impossible trip dates', async () => {
    const { create, trip } = await setup({}, 'Dec 18–34');
    expect(trip).toBeUndefined();
    expect(create.editReply.mock.calls[0][0]).toMatch(/December 34.*isn't a real date/);
  });
});
