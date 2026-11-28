/**
 * test/trip/demo-and-endtrip.test.ts
 *
 * M4: /demo lets one person run the whole flow; /endtrip cleans up; one active
 * trip per channel; the mock quote uses the option that actually won.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb, _resetDb, getDb } from '../../src/db/database.js';
import { getTripByChannelId, getTripById } from '../../src/db/queries/trips.js';
import { getMembersForTrip } from '../../src/db/queries/members.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';
import type { LLM } from '../../src/ai/llm.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

const answer: UnderstandResult = {
  intent: 'answer', constraints_changed: true, home_city: 'BOS', hard_unavailable: [], soft_unavailable: [],
  budget_usd: 2400, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
  wants: ['food'], avoid: [], needs_followup: [], raw_notes: 'boston 2400 food',
};

function setup() {
  const scheduler = {
    scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(),
    cancel: vi.fn(), cancelAllForTrip: vi.fn(),
  };
  const llm: LLM = { warmup: vi.fn(), understand: vi.fn().mockResolvedValue(answer), propose: vi.fn().mockResolvedValue(null), speak: vi.fn().mockResolvedValue(null) };
  const dms: string[] = [];
  const card = { id: 'msg-card-1', edit: vi.fn().mockResolvedValue(undefined) };
  const channel = { isDMBased: () => false, send: vi.fn().mockResolvedValue({ id: 'c' }), messages: { fetch: vi.fn().mockResolvedValue(card) } };
  const usersFetch = vi.fn().mockImplementation(async (id: string) => ({
    id, createDM: async () => ({ send: async (m: string) => { dms.push(m); return { id: 'dm' }; } }),
  }));
  const client = { users: { fetch: usersFetch }, channels: { fetch: vi.fn().mockResolvedValue(channel) } };
  return { svc: new TripServiceImpl(client as any, llm, scheduler as any), channel, card, dms, usersFetch };
}

const reply = () => ({ editReply: vi.fn().mockResolvedValue({ id: 'msg-card-1' }), followUp: vi.fn().mockResolvedValue(undefined), deferred: true });

async function demoTrip(svc: TripServiceImpl, organiser = 'user-me') {
  const interaction = reply();
  await svc.createDemoTrip({ guildId: 'g', channelId: 'channel-1', organiserId: organiser, destination: 'TYO',
    roughDates: 'Dec 18–31', deadlineStr: null, interaction: interaction as any });
  return { trip: getTripByChannelId('channel-1')!, interaction };
}

async function joinAndAnswer(svc: TripServiceImpl, tripCode: string, id = 'user-me') {
  await svc.joinTrip({ tripCode, discordUser: { id, username: 'me', displayName: 'Me', nickname: null }, guildId: 'g',
    interaction: reply() as any });
  await svc.handleDmIntake({ discordUserId: id, text: 'boston 2400 food', message: { author: { id }, channel: {}, reply: vi.fn() } as any });
}

describe('/demo', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  it('creates four sample travellers who have answered, and waits for the real person', async () => {
    const { svc } = setup();
    const { trip, interaction } = await demoTrip(svc);
    const members = getMembersForTrip(trip.id);
    expect(members).toHaveLength(4);
    expect(members.every(m => m.intake_done === 1)).toBe(true);
    expect(getTripById(trip.id)!.status).toBe('intake');
    expect(interaction.followUp).toHaveBeenCalledWith(expect.objectContaining({ ephemeral: true }));
  });

  it('runs the whole flow solo: dates, split sample votes, your vote decides, quote for the real winner', async () => {
    const { svc, channel, dms, usersFetch } = setup();
    const { trip } = await demoTrip(svc);
    await joinAndAnswer(svc, trip.code);

    const post = channel.send.mock.calls.map((c: any[]) => c[0]).find((p: any) => String(p?.content).includes('Options for your trip'));
    // Maya blocks the first 2 days, Leo the last 4: Dec 20–27 works for everyone
    expect(post.content).toContain('Sun, Dec 20 – Sun, Dec 27 (7 nights)');

    // Sample travellers vote 1, 2, 1, 2
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getTripById(trip.id)!.status).toBe('voting');

    // The real person breaks the tie for option 2
    await svc.castVote({ tripId: trip.id, discordUserId: 'user-me', optionRank: 2, interaction: { editReply: vi.fn() } as any });
    expect(getTripById(trip.id)!.status).toBe('decided');

    dms.length = 0;
    await svc.sendMockBooking({ tripId: trip.id, discordUserId: 'user-me' });
    const quote = dms.at(-1)!;
    const winnerName = post.content.match(/\*\*Option 2 — (.+?) \(/)[1];
    expect(quote).toContain(winnerName);
    expect(quote).toContain('Dec 20');

    // No DMs were ever attempted to sample travellers
    expect(usersFetch.mock.calls.some(([id]: [string]) => id.startsWith('demo:'))).toBe(false);
  });
});

describe('one trip per channel, /endtrip', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  it('blocks a second active trip, and /endtrip clears the way', async () => {
    const { svc } = setup();
    const { trip } = await demoTrip(svc);

    const second = reply();
    await svc.createTrip({ guildId: 'g', channelId: 'channel-1', organiserId: 'user-me', destination: 'LAX',
      roughDates: null, deadlineStr: null, interaction: second as any });
    expect(second.editReply.mock.calls[0][0]).toMatch(/already an active trip/);

    // Only the organiser can end it
    const notOrg = reply();
    await svc.endTrip({ channelId: 'channel-1', requesterId: 'someone-else', interaction: notOrg as any });
    expect(notOrg.editReply.mock.calls[0][0]).toMatch(/Only the trip organiser/);

    const end = reply();
    await svc.endTrip({ channelId: 'channel-1', requesterId: 'user-me', interaction: end as any });
    expect(getTripById(trip.id)).toBeUndefined();
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM members').get()).toEqual({ n: 0 });
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM constraints').get()).toEqual({ n: 0 });

    await svc.createTrip({ guildId: 'g', channelId: 'channel-1', organiserId: 'user-me', destination: 'LAX',
      roughDates: null, deadlineStr: null, interaction: reply() as any });
    expect(getTripByChannelId('channel-1')!.destination).toBe('LAX');
  });

  it('getTripByChannelId returns the newest trip', async () => {
    const { svc } = setup();
    const { trip } = await demoTrip(svc);
    getDb().prepare("UPDATE trips SET status = 'decided' WHERE id = ?").run(trip.id);
    await svc.createTrip({ guildId: 'g', channelId: 'channel-1', organiserId: 'user-me', destination: 'LAX',
      roughDates: null, deadlineStr: null, interaction: reply() as any });
    expect(getTripByChannelId('channel-1')!.destination).toBe('LAX');
  });
});

describe('database migration', () => {
  it('adds the new trip columns to an existing database', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'relay-')), 'old.db');
    const old = new Database(file);
    old.exec(`CREATE TABLE trips (id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL, organiser_id TEXT NOT NULL, destination TEXT NOT NULL, rough_dates TEXT,
      deadline INTEGER, card_message_id TEXT, status TEXT NOT NULL DEFAULT 'intake', created_at INTEGER NOT NULL DEFAULT 0)`);
    old.close();
    _resetDb();
    const db = initDb(file);
    const cols = (db.prepare('PRAGMA table_info(trips)').all() as Array<{ name: string }>).map(c => c.name);
    expect(cols).toContain('plan_start');
    expect(cols).toContain('plan_end');
    db.close();
    _resetDb();
  });
});
