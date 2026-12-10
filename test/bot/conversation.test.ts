/**
 * test/bot/conversation.test.ts
 *
 * A realistic DM intake: "Chicago" -> budget question -> "1500" -> one optional
 * question -> "none" -> done. Also: destination typed by name, and a home city
 * we have no flight prices for.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId } from '../../src/db/queries/trips.js';
import { getMembersForTrip } from '../../src/db/queries/members.js';
import { getConstraintsByMemberId } from '../../src/db/queries/constraints.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';
import { OPTIONAL_QUESTION } from '../../src/trip/intake.js';
import type { LLM } from '../../src/ai/llm.js';
import type { Scheduler } from '../../src/scheduler/scheduler.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

const empty: UnderstandResult = {
  intent: 'answer', constraints_changed: true, home_city: null, hard_unavailable: [], soft_unavailable: [],
  budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
  wants: [], avoid: [], needs_followup: [], raw_notes: '',
};

function setup(understand: LLM['understand']) {
  const scheduler = {
    scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(),
    cancel: vi.fn(), cancelAllForTrip: vi.fn(),
  } as unknown as Scheduler;
  const llm: LLM = { warmup: vi.fn(), understand, propose: vi.fn().mockResolvedValue(null), speak: vi.fn().mockResolvedValue(null) };
  const dm = { send: vi.fn().mockResolvedValue({ id: 'dm' }) };
  const channel = {
    isDMBased: () => false, send: vi.fn().mockResolvedValue({ id: 'c' }),
    messages: { fetch: vi.fn().mockResolvedValue({ id: 'msg-card-1', edit: vi.fn().mockResolvedValue(undefined) }) },
  };
  const client = {
    users: { fetch: vi.fn().mockResolvedValue({ id: 'user-alice', createDM: vi.fn().mockResolvedValue(dm) }) },
    channels: { fetch: vi.fn().mockResolvedValue(channel) },
  };
  return new TripServiceImpl(client as any, llm, scheduler);
}

async function start(svc: TripServiceImpl, destination = 'TYO') {
  const createReply = vi.fn().mockResolvedValue({ id: 'msg-card-1' });
  await svc.createTrip({
    guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-organiser',
    destination, roughDates: 'Dec 18–31', deadlineStr: null,
    interaction: { editReply: createReply, deferred: true } as any,
  });
  const trip = getTripByChannelId('channel-1');
  if (trip) {
    // A second member so finishing one intake doesn't move the trip on
    for (const [id, name] of [['user-alice', 'alice99'], ['user-bob', 'bob42']]) {
      await svc.joinTrip({
        tripCode: trip.code,
        discordUser: { id, username: name, displayName: name, nickname: null },
        guildId: 'guild-1',
        interaction: { editReply: vi.fn().mockResolvedValue(undefined), deferred: true } as any,
      });
    }
  }
  return { trip, createReply };
}

async function say(svc: TripServiceImpl, text: string): Promise<any> {
  const replies: any[] = [];
  await svc.handleDmIntake({
    discordUserId: 'user-alice', text,
    message: { author: { id: 'user-alice', bot: false }, channel: {}, reply: vi.fn().mockImplementation(async (m: any) => { replies.push(m); }) } as any,
  });
  return replies.at(-1);
}

describe('DM intake conversation', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  it('Chicago -> budget -> optional -> done', async () => {
    const understand = vi.fn()
      .mockResolvedValueOnce({ ...empty, home_city: 'ORD' })
      .mockResolvedValueOnce({ ...empty, budget_usd: 1500 })
      .mockResolvedValueOnce({ ...empty });
    const svc = setup(understand);
    const { trip } = await start(svc);

    expect(await say(svc, 'Chicago')).toMatch(/budget/i);
    expect(await say(svc, '1500')).toBe(OPTIONAL_QUESTION);
    expect(await say(svc, 'none')).toMatch(/Got it/);

    const alice = getMembersForTrip(trip!.id).find(m => m.discord_user_id === 'user-alice')!;
    expect(alice.intake_done).toBe(1);
    const c = getConstraintsByMemberId(alice.id)!;
    expect(c.home_city).toBe('ORD');       // kept from the first message
    expect(c.budget_usd).toBe(1500);

    // The model was given the trip dates
    expect(understand.mock.calls[0][0].context.tripDates).toBe('Dec 18–31');
    expect(understand.mock.calls[0][0].context.tripDestination).toBe('Tokyo');
  });

  it('a city without flight data gets the airport menu', async () => {
    const svc = setup(vi.fn().mockResolvedValue({ ...empty, home_city: 'Denver', budget_usd: 1200 }));
    await start(svc);
    const r = await say(svc, 'denver, 1200');
    expect(r.content).toContain('Denver');
    expect(r.components[0].components[0].data.custom_id).toMatch(/^fallback_city:/);
  });

  it('/newtrip accepts a destination name', async () => {
    const svc = setup(vi.fn());
    const { trip } = await start(svc, 'tokyo');
    expect(trip?.destination).toBe('TYO');
  });

  it('/newtrip rejects an unknown destination with the supported list', async () => {
    const svc = setup(vi.fn());
    const { trip, createReply } = await start(svc, 'Atlantis');
    expect(trip).toBeUndefined();
    expect(createReply.mock.calls[0][0]).toMatch(/Unknown destination "Atlantis".*suggestions/);
  });
});
