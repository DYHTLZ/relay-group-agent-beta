/**
 * test/trip/dates-and-votes.test.ts
 *
 * M3: trip dates that work for everyone, the live vote count on the trip card,
 * and the halfway reminder to people who haven't voted.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId, getTripById } from '../../src/db/queries/trips.js';
import { getOptionsForTrip } from '../../src/db/queries/options.js';
import { TripServiceImpl, VOTE_WINDOW_MS } from '../../src/trip/tripService.js';
import { pickTripDates, commonDateWindows, formatDay } from '../../src/scoring/dates.js';
import { Scheduler } from '../../src/scheduler/scheduler.js';
import type { LLM } from '../../src/ai/llm.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

const empty: UnderstandResult = {
  intent: 'answer', constraints_changed: true, home_city: null, hard_unavailable: [], soft_unavailable: [],
  budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
  wants: [], avoid: [], needs_followup: [], raw_notes: '',
};

describe('pickTripDates', () => {
  it('takes the longest stretch nobody is blocked, capped at 7 nights', () => {
    const { available, softConflicts } = commonDateWindows(
      [{ memberId: 1, hard_unavailable: [['2026-12-18', '2026-12-20']], soft_unavailable: [] }],
      ['2026-12-18', '2026-12-31'],
    );
    const pick = pickTripDates(available, softConflicts, 7)!;
    expect(pick.nights).toBe(7);
    expect(pick.range).toEqual(['2026-12-21', '2026-12-28']);
  });

  it('avoids "rather not" days when it can', () => {
    const { available, softConflicts } = commonDateWindows(
      [{ memberId: 1, hard_unavailable: [], soft_unavailable: [['2026-12-18', '2026-12-19']] }],
      ['2026-12-18', '2026-12-31'],
    );
    const pick = pickTripDates(available, softConflicts, 7)!;
    expect(pick.softConflictDays).toBe(0);
    expect(pick.range[0] >= '2026-12-20').toBe(true);
  });

  it('returns null when no two days in a row are free', () => {
    expect(pickTripDates([['2026-12-20', '2026-12-20']], {}, 7)).toBeNull();
  });

  it('formats days for the channel', () => {
    expect(formatDay('2026-12-21')).toBe('Mon, Dec 21');
  });
});

// ---------------------------------------------------------------------------
// Full flow with two members
// ---------------------------------------------------------------------------

function setup(answers: Record<string, Partial<UnderstandResult>>) {
  const scheduler = {
    scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(),
    cancel: vi.fn(), cancelAllForTrip: vi.fn(),
  };
  const llm: LLM = {
    warmup: vi.fn(),
    understand: vi.fn().mockImplementation(async ({ userMessage }: { userMessage: string }) => ({ ...empty, ...answers[userMessage] })),
    propose: vi.fn().mockResolvedValue(null),
    speak: vi.fn().mockResolvedValue(null),
  };
  const dms: Record<string, string[]> = {};
  const card = { id: 'msg-card-1', edit: vi.fn().mockResolvedValue(undefined) };
  const channel = { isDMBased: () => false, send: vi.fn().mockResolvedValue({ id: 'c' }), messages: { fetch: vi.fn().mockResolvedValue(card) } };
  const client = {
    users: { fetch: vi.fn().mockImplementation(async (id: string) => ({
      id, createDM: async () => ({ send: async (m: string) => { (dms[id] ??= []).push(m); return { id: 'dm' }; } }),
    })) },
    channels: { fetch: vi.fn().mockResolvedValue(channel) },
  };
  const svc = new TripServiceImpl(client as any, llm, scheduler as any);
  return { svc, scheduler, channel, card, dms };
}

async function runTrip(svc: TripServiceImpl, messages: Record<string, string>) {
  await svc.createTrip({
    guildId: 'g', channelId: 'channel-1', organiserId: 'user-a', destination: 'TYO',
    roughDates: 'Dec 18–31', deadlineStr: null,
    interaction: { editReply: vi.fn().mockResolvedValue({ id: 'msg-card-1' }), deferred: true } as any,
  });
  const trip = getTripByChannelId('channel-1')!;
  for (const id of Object.keys(messages)) {
    await svc.joinTrip({
      tripCode: trip.code, discordUser: { id, username: id, displayName: id, nickname: null }, guildId: 'g',
      interaction: { editReply: vi.fn().mockResolvedValue(undefined), deferred: true } as any,
    });
  }
  for (const [id, text] of Object.entries(messages)) {
    await svc.handleDmIntake({ discordUserId: id, text, message: { author: { id }, channel: {}, reply: vi.fn() } as any });
  }
  return getTripById(trip.id)!;
}

const optionsPost = (channel: any) =>
  channel.send.mock.calls.map((c: any[]) => c[0]).find((p: any) => String(p?.content).includes('Options for your trip'));

describe('options with dates, live count, reminders', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  it('shows dates that work for everyone and prices those nights', async () => {
    const { svc, channel } = setup({
      'a msg': { home_city: 'SEA', budget_usd: 2000, hard_unavailable: [['2026-12-18', '2026-12-20']] },
      'b msg': { home_city: 'ORD', budget_usd: 2000, hard_unavailable: [['2026-12-28', '2026-12-31']] },
    });
    const trip = await runTrip(svc, { 'user-a': 'a msg', 'user-b': 'b msg' });

    expect(trip.status).toBe('voting');
    expect(optionsPost(channel).content).toContain('Dates that work for everyone:** Mon, Dec 21 – Sun, Dec 27 (6 nights)');
    expect(getOptionsForTrip(trip.id).every(o => o.nights === 6)).toBe(true);
  });

  it('says so when no dates work for everyone, without naming anyone', async () => {
    const { svc, channel } = setup({
      'a msg': { home_city: 'SEA', budget_usd: 2000, hard_unavailable: [['2026-12-18', '2026-12-25']] },
      'b msg': { home_city: 'ORD', budget_usd: 2000, hard_unavailable: [['2026-12-24', '2026-12-31']] },
    });
    await runTrip(svc, { 'user-a': 'a msg', 'user-b': 'b msg' });
    const content = optionsPost(channel).content as string;
    expect(content).toContain('No dates in');
    expect(content).not.toMatch(/user-a|user-b/);
  });

  it('updates the trip card with the vote count, and reminds only non-voters', async () => {
    const { svc, scheduler, card, dms } = setup({
      'a msg': { home_city: 'SEA', budget_usd: 2000, wants: ['food'] },
      'b msg': { home_city: 'ORD', budget_usd: 2000, wants: ['food'] },
      'c msg': { home_city: 'JFK', budget_usd: 2000, wants: ['food'] },
    });
    const trip = await runTrip(svc, { 'user-a': 'a msg', 'user-b': 'b msg', 'user-c': 'c msg' });

    // Reminder scheduled halfway through the vote
    expect(scheduler.scheduleVoteNudge).toHaveBeenCalledWith(trip.id, trip.deadline! - VOTE_WINDOW_MS / 2);

    await svc.castVote({ tripId: trip.id, discordUserId: 'user-a', optionRank: 1,
      interaction: { editReply: vi.fn() } as any });
    const lastEdit = card.edit.mock.calls.at(-1)![0];
    const status = lastEdit.embeds[0].data.fields.find((f: any) => f.name === 'Status').value;
    expect(status).toBe('🗳️ 1 of 3 voted');
    expect(lastEdit.components).toEqual([]);   // no Join button once voting

    for (const k of Object.keys(dms)) dms[k].length = 0;
    await svc.nudgeNonVoters(trip.id);
    expect(dms['user-a'] ?? []).toHaveLength(0);
    expect(dms['user-b'][0]).toMatch(/Reminder/);
    expect(dms['user-c'][0]).toMatch(/Reminder/);
  });
});

describe('Scheduler.scheduleVoteNudge', () => {
  afterEach(() => vi.useRealTimers());

  it('fires once at the given time, and skips a time already past', () => {
    vi.useFakeTimers();
    const nudgeNonVoters = vi.fn().mockResolvedValue(undefined);
    const s = new Scheduler({ onIntakeDeadline: vi.fn(), onVoteDeadline: vi.fn(), nudgeIntakeStragglers: vi.fn(), nudgeNonVoters });
    s.scheduleVoteNudge(1, Date.now() - 1000);
    s.scheduleVoteNudge(2, Date.now() + 5000);
    vi.advanceTimersByTime(6000);
    expect(nudgeNonVoters).toHaveBeenCalledTimes(1);
    expect(nudgeNonVoters).toHaveBeenCalledWith(2);
  });
});
