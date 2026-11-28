/**
 * test/trip/voting.test.ts
 *
 * After the last member finishes intake, options are posted AND the vote
 * opens (status 'voting', deadline stored and scheduled), so vote buttons work.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId, getTripById } from '../../src/db/queries/trips.js';
import { getOptionsForTrip } from '../../src/db/queries/options.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';
import type { LLM } from '../../src/ai/llm.js';
import type { Scheduler } from '../../src/scheduler/scheduler.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

const ANSWER: UnderstandResult = {
  intent: 'answer', constraints_changed: true, home_city: 'SEA',
  hard_unavailable: [], soft_unavailable: [], budget_usd: 1500, budget_stretch_usd: null,
  budget_includes_flight: true, budget_preference: null, wants: ['beach'], avoid: [],
  needs_followup: [], raw_notes: 'seattle, 1500, beach',
};

function setup(channelSend = vi.fn().mockResolvedValue({ id: 'options-msg' })) {
  const scheduler = {
    scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(),
    cancel: vi.fn(), cancelAllForTrip: vi.fn(),
  } as unknown as Scheduler;
  const llm: LLM = {
    warmup: vi.fn().mockResolvedValue(undefined),
    understand: vi.fn().mockResolvedValue(ANSWER),
    propose: vi.fn().mockResolvedValue(null),       // AI trade-offs unavailable
    speak: vi.fn().mockResolvedValue(null),
  };
  const dm = { send: vi.fn().mockResolvedValue({ id: 'dm' }) };
  const channel = {
    isDMBased: () => false, send: channelSend,
    messages: { fetch: vi.fn().mockResolvedValue({ id: 'msg-card-1', edit: vi.fn().mockResolvedValue(undefined) }) },
  };
  const client = {
    users: { fetch: vi.fn().mockResolvedValue({ id: 'user-alice', createDM: vi.fn().mockResolvedValue(dm) }) },
    channels: { fetch: vi.fn().mockResolvedValue(channel) },
  };
  return { svc: new TripServiceImpl(client as any, llm, scheduler), scheduler, channelSend };
}

async function runIntake(svc: TripServiceImpl) {
  await svc.createTrip({
    guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-alice',
    destination: 'LAX', roughDates: null, deadlineStr: null,
    interaction: { editReply: vi.fn().mockResolvedValue({ id: 'msg-card-1' }), deferred: true } as any,
  });
  const trip = getTripByChannelId('channel-1')!;
  await svc.joinTrip({
    tripCode: trip.code,
    discordUser: { id: 'user-alice', username: 'alice99', displayName: 'Alice', nickname: null },
    guildId: 'guild-1',
    interaction: { editReply: vi.fn().mockResolvedValue(undefined), deferred: true } as any,
  });
  await svc.handleDmIntake({
    discordUserId: 'user-alice', text: 'seattle, 1500, beach',
    message: { author: { id: 'user-alice', bot: false }, channel: {}, reply: vi.fn().mockResolvedValue(undefined) } as any,
  });
  return trip;
}

describe('options -> voting', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  it('opens voting with a stored, scheduled deadline once options are posted', async () => {
    const { svc, scheduler, channelSend } = setup();
    const trip = await runIntake(svc);

    const after = getTripById(trip.id)!;
    expect(after.status).toBe('voting');
    expect(after.deadline).toBeGreaterThan(Date.now());
    expect(scheduler.scheduleVoteDeadline).toHaveBeenCalledWith(trip.id, after.deadline);

    // Up to 3 options, plain text doesn't repeat the price, destination by name
    expect(getOptionsForTrip(trip.id).length).toBe(3);
    const post = channelSend.mock.calls.map(c => c[0]).find((p: any) => String(p?.content).includes('Options for your trip'));
    expect(post.content).toContain('Los Angeles');
    expect(post.content).not.toMatch(/group total\.\n~\$/);
  });

  it('accepts a vote button press', async () => {
    const { svc } = setup();
    const trip = await runIntake(svc);
    const interaction = { editReply: vi.fn().mockResolvedValue(undefined) };
    await svc.castVote({ tripId: trip.id, discordUserId: 'user-alice', optionRank: 1, interaction: interaction as any });
    expect(interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('Vote recorded'));
  });

  it('stays in options if posting fails, so /advance can open voting', async () => {
    const { svc } = setup(vi.fn().mockRejectedValueOnce(new Error('no permission')).mockResolvedValue({ id: 'options-msg' }));
    const trip = await runIntake(svc);
    expect(getTripById(trip.id)!.status).toBe('options');

    const interaction = { editReply: vi.fn().mockResolvedValue(undefined) };
    await svc.advanceTrip({ channelId: 'channel-1', requesterId: 'user-alice', interaction: interaction as any });
    expect(getTripById(trip.id)!.status).toBe('voting');
    expect(interaction.editReply).toHaveBeenCalledWith(expect.stringContaining('voting is now open'));
  });
});
