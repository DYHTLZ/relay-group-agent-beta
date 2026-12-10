/**
 * test/trip/all-destinations.test.ts — a solo /demo run reaches the vote, with
 * options, in every destination.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import hotels from '../../data/hotels.json' with { type: 'json' };
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId, getTripById } from '../../src/db/queries/trips.js';
import { getOptionsForTrip } from '../../src/db/queries/options.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';

const codes = Object.keys((hotels as any).destinations);
const reply = () => ({ editReply: vi.fn().mockResolvedValue({ id: 'card' }), followUp: vi.fn().mockResolvedValue(undefined), deferred: true });

describe.each(codes)('/demo in %s', (code) => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  it('posts 2-3 options and opens the vote', async () => {
    const card = { id: 'card', edit: vi.fn().mockResolvedValue(undefined) };
    const channel = { isDMBased: () => false, send: vi.fn().mockResolvedValue({ id: 'c' }), messages: { fetch: vi.fn().mockResolvedValue(card) } };
    const client = {
      users: { fetch: vi.fn().mockResolvedValue({ createDM: async () => ({ send: vi.fn().mockResolvedValue({}) }) }) },
      channels: { fetch: vi.fn().mockResolvedValue(channel) },
    };
    const llm = {
      warmup: vi.fn(), propose: vi.fn().mockResolvedValue(null), speak: vi.fn().mockResolvedValue(null),
      understand: vi.fn().mockResolvedValue({
        intent: 'answer', constraints_changed: true, home_city: 'BOS', hard_unavailable: [], soft_unavailable: [],
        budget_usd: 2500, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
        wants: ['food'], avoid: [], needs_followup: [], raw_notes: 'x',
      }),
    };
    const scheduler = { scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(), cancel: vi.fn(), cancelAllForTrip: vi.fn() };
    const svc = new TripServiceImpl(client as any, llm as any, scheduler as any);

    await svc.createDemoTrip({ guildId: 'g', channelId: 'ch', organiserId: 'me', destination: code, roughDates: 'Dec 18–31', deadlineStr: null, interaction: reply() as any });
    const trip = getTripByChannelId('ch')!;
    await svc.joinTrip({ tripCode: trip.code, discordUser: { id: 'me', username: 'me', displayName: 'Me', nickname: null }, guildId: 'g', interaction: reply() as any });
    await svc.handleDmIntake({ discordUserId: 'me', text: 'boston 2500 food', message: { author: { id: 'me' }, channel: {}, reply: vi.fn() } as any });

    expect(getTripById(trip.id)!.status).toBe('voting');
    const n = getOptionsForTrip(trip.id).length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(3);
  });
});
