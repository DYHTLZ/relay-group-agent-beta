/**
 * test/bot/e2e-flow.test.ts
 *
 * End-to-end unit test for the /newtrip → Join trip → DM intake flow.
 *
 * Uses:
 *  - an in-memory SQLite database (no file I/O)
 *  - a stub LLM that returns canned UnderstandResult objects
 *  - mock Discord objects (interactions, messages, channels, users)
 *
 * Tests that after a successful intake the trip card is updated and
 * the member is marked intake_done in the DB.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByCode, getTripByChannelId } from '../../src/db/queries/trips.js';
import { getMembersForTrip, countIntakeDone } from '../../src/db/queries/members.js';
import { getConstraintsByMemberId } from '../../src/db/queries/constraints.js';
import { TripServiceImpl, generateTripCode } from '../../src/trip/tripService.js';
import type { LLM } from '../../src/ai/llm.js';
import type { Scheduler } from '../../src/scheduler/scheduler.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

// ---------------------------------------------------------------------------
// Helpers: build minimal discord.js-shaped stubs
// ---------------------------------------------------------------------------

function makeInteraction(overrides: Record<string, unknown> = {}) {
  const replies: unknown[] = [];
  return {
    guildId:    'guild-1',
    channelId:  'channel-1',
    user:       { id: 'user-organiser', username: 'organiser', displayName: 'Organiser' },
    options:    {
      getString: (name: string, _req?: boolean) => {
        const vals: Record<string, string | null> = {
          destination: 'TYO',
          dates: 'Dec 18–31',
          deadline: null,
        };
        return vals[name] ?? null;
      },
    },
    deferred: true,
    editReply: vi.fn().mockImplementation((content: unknown) => {
      replies.push(content);
      return Promise.resolve({ id: 'msg-card-1', ...content as object });
    }),
    reply: vi.fn().mockResolvedValue(undefined),
    _replies: replies,
    ...overrides,
  };
}

function makeButtonInteraction(overrides: Record<string, unknown> = {}) {
  return {
    guildId:   'guild-1',
    channelId: 'channel-1',
    customId:  '',
    user:      { id: 'user-alice', username: 'alice99', displayName: 'Alice' },
    deferred:  true,
    editReply: vi.fn().mockResolvedValue(undefined),
    reply:     vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeDmMessage(text: string, userId: string) {
  const sentReplies: string[] = [];
  return {
    author: { id: userId, bot: false },
    content: text,
    channel: { isDMBased: () => true },
    reply: vi.fn().mockImplementation((msg: string) => {
      sentReplies.push(msg);
      return Promise.resolve();
    }),
    _sentReplies: sentReplies,
  };
}

// ---------------------------------------------------------------------------
// Helpers: build minimal stubs for discord.js Client and Scheduler
// ---------------------------------------------------------------------------

function makeMockClient(dmMessages: string[] = []) {
  const dmChannel = {
    send: vi.fn().mockImplementation((msg: string) => {
      dmMessages.push(msg);
      return Promise.resolve({ id: 'dm-msg-1' });
    }),
    messages: {
      fetch: vi.fn().mockResolvedValue({
        id: 'msg-card-1',
        edit: vi.fn().mockResolvedValue(undefined),
      }),
    },
  };
  return {
    users: {
      fetch: vi.fn().mockResolvedValue({
        id: 'user-alice',
        createDM: vi.fn().mockResolvedValue(dmChannel),
      }),
    },
    channels: {
      fetch: vi.fn().mockResolvedValue({
        isDMBased: () => false,
        send: vi.fn().mockResolvedValue({ id: 'channel-msg-1' }),
        messages: {
          fetch: vi.fn().mockResolvedValue({
            id: 'msg-card-1',
            edit: vi.fn().mockResolvedValue(undefined),
          }),
        },
      }),
    },
    _dmMessages: dmMessages,
  };
}

function makeMockScheduler(): Scheduler {
  return {
    scheduleIntakeDeadline: vi.fn(),
    scheduleNudges:         vi.fn(),
    scheduleVoteDeadline:   vi.fn(), scheduleVoteNudge: vi.fn(),
    cancel:                 vi.fn(),
    cancelAllForTrip:       vi.fn(),
  } as unknown as Scheduler;
}

// ---------------------------------------------------------------------------
// Stub LLM: returns a valid UnderstandResult for a given intake reply
// ---------------------------------------------------------------------------

function makeStubLLM(result: UnderstandResult | null = null): LLM {
  return {
    warmup:     vi.fn().mockResolvedValue(undefined),
    understand: vi.fn().mockResolvedValue(result),
    propose:    vi.fn().mockResolvedValue(null),
    speak:      vi.fn().mockResolvedValue(null),
  };
}

const FULL_UNDERSTAND_RESULT: UnderstandResult = {
  intent:               'answer',
  constraints_changed:  true,
  home_city:            'SEA',
  hard_unavailable:     [['2026-12-18', '2026-12-18']],
  soft_unavailable:     [],
  budget_usd:           1500,
  budget_stretch_usd:   null,
  budget_includes_flight: true,
  budget_preference:    null,
  wants:                ['food'],
  avoid:                [],
  needs_followup:       [],
  raw_notes:            'flying out of seattle, budget like 1500 all in, can\'t do anything before the 19th',
};

const QUESTION_UNDERSTAND_RESULT: UnderstandResult = {
  intent:               'question',
  constraints_changed:  false,
  home_city:            null,
  hard_unavailable:     [],
  soft_unavailable:     [],
  budget_usd:           null,
  budget_stretch_usd:   null,
  budget_includes_flight: true,
  budget_preference:    null,
  wants:                [],
  avoid:                [],
  needs_followup:       [],
  raw_notes:            'what hotel are the others thinking?',
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('generateTripCode', () => {
  it('returns a 4-character uppercase string', () => {
    const code = generateTripCode();
    expect(code).toMatch(/^[A-Z]{4}$/);
  });

  it('never includes I or O (confusable)', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateTripCode();
      expect(code).not.toMatch(/[IO]/);
    }
  });
});

describe('/newtrip → joinTrip → handleDmIntake', () => {
  let tripService: TripServiceImpl;
  let dmMessages: string[];

  beforeEach(() => {
    // Fresh in-memory DB for each test
    _resetDb();
    initDb(':memory:');
    dmMessages = [];
    const client    = makeMockClient(dmMessages) as any;
    const scheduler = makeMockScheduler();
    const llm       = makeStubLLM(FULL_UNDERSTAND_RESULT);
    tripService     = new TripServiceImpl(client, llm, scheduler);
  });

  it('createTrip inserts a trip and posts the card', async () => {
    const interaction = makeInteraction();
    await tripService.createTrip({
      guildId:     'guild-1',
      channelId:   'channel-1',
      organiserId: 'user-organiser',
      destination: 'TYO',
      roughDates:  'Dec 18–31',
      deadlineStr: null,
      interaction: interaction as any,
    });

    const trip = getTripByChannelId('channel-1');
    expect(trip).toBeDefined();
    expect(trip!.destination).toBe('TYO');
    expect(trip!.status).toBe('intake');
    expect(trip!.code).toMatch(/^[A-Z]{4}$/);

    // editReply was called with an embed
    expect(interaction.editReply).toHaveBeenCalledOnce();
    const callArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArg).toHaveProperty('embeds');
    expect(callArg).toHaveProperty('components');

    // card_message_id stored in DB
    expect(trip!.card_message_id).toBe('msg-card-1');
  });

  it('createTrip rejects an unknown destination', async () => {
    const interaction = makeInteraction({
      options: { getString: (n: string) => n === 'destination' ? 'XXX' : null },
    });
    await tripService.createTrip({
      guildId:     'guild-1',
      channelId:   'channel-1',
      organiserId: 'user-organiser',
      destination: 'XXX',
      roughDates:  null,
      deadlineStr: null,
      interaction: interaction as any,
    });

    const trip = getTripByChannelId('channel-1');
    expect(trip).toBeUndefined();
    // editReply should have been called with an error message
    expect((interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatch(/Unknown destination/);
  });

  it('joinTrip adds member and opens DM', async () => {
    // First create the trip
    const createInteraction = makeInteraction();
    await tripService.createTrip({
      guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-organiser',
      destination: 'TYO', roughDates: null, deadlineStr: null,
      interaction: createInteraction as any,
    });
    const trip = getTripByChannelId('channel-1')!;

    // Now join
    const joinInteraction = makeButtonInteraction({ customId: `join_trip:${trip.code}` });
    await tripService.joinTrip({
      tripCode:    trip.code,
      discordUser: { id: 'user-alice', username: 'alice99', displayName: 'Alice' },
      guildId:     'guild-1',
      interaction: joinInteraction as any,
    });

    const members = getMembersForTrip(trip.id);
    expect(members).toHaveLength(1);
    expect(members[0].discord_user_id).toBe('user-alice');
    expect(members[0].intake_done).toBe(0);

    // DM was opened
    expect(dmMessages.length).toBeGreaterThan(0);
    expect(dmMessages[0]).toContain('TYO');

    // Ephemeral reply to the joiner
    expect((joinInteraction.editReply as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
  });

  it('handleDmIntake parses a full reply, marks intake done', async () => {
    // Setup: create trip and join
    const createInteraction = makeInteraction();
    await tripService.createTrip({
      guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-organiser',
      destination: 'TYO', roughDates: null, deadlineStr: null,
      interaction: createInteraction as any,
    });
    const trip = getTripByChannelId('channel-1')!;

    const joinInteraction = makeButtonInteraction({ customId: `join_trip:${trip.code}` });
    await tripService.joinTrip({
      tripCode: trip.code,
      discordUser: { id: 'user-alice', username: 'alice99', displayName: 'Alice' },
      guildId: 'guild-1',
      interaction: joinInteraction as any,
    });

    // Send DM intake message
    const dmMsg = makeDmMessage(
      "flying out of seattle, budget like 1500 all in, can't do anything before the 19th",
      'user-alice',
    );
    await tripService.handleDmIntake({
      discordUserId: 'user-alice',
      text:          dmMsg.content,
      message:       dmMsg as any,
    });

    const members = getMembersForTrip(trip.id);
    expect(members[0].intake_done).toBe(1);

    // Constraints stored in DB
    const constraints = getConstraintsByMemberId(members[0].id);
    expect(constraints).toBeDefined();
    expect(constraints!.home_city).toBe('SEA');
    expect(constraints!.budget_usd).toBe(1500);
    expect(constraints!.budget_includes_flight).toBe(1);

    // Bot replied with the "done" message
    expect((dmMsg.reply as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
  });

  it('handleDmIntake responds to a question without leaking member data', async () => {
    // Setup stub LLM to return a question intent
    const client    = makeMockClient() as any;
    const scheduler = makeMockScheduler();
    const llm       = makeStubLLM(QUESTION_UNDERSTAND_RESULT);
    const svc       = new TripServiceImpl(client, llm, scheduler);

    const createInteraction = makeInteraction();
    await svc.createTrip({
      guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-organiser',
      destination: 'TYO', roughDates: null, deadlineStr: null,
      interaction: createInteraction as any,
    });
    const trip = getTripByChannelId('channel-1')!;

    const joinInteraction = makeButtonInteraction({ customId: `join_trip:${trip.code}` });
    await svc.joinTrip({
      tripCode: trip.code,
      discordUser: { id: 'user-alice', username: 'alice99', displayName: 'Alice' },
      guildId: 'guild-1',
      interaction: joinInteraction as any,
    });

    const dmMsg = makeDmMessage('what hotel are the others thinking?', 'user-alice');
    await svc.handleDmIntake({
      discordUserId: 'user-alice',
      text: dmMsg.content,
      message: dmMsg as any,
    });

    // Bot should reply without mentioning any other member's data
    expect((dmMsg.reply as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
    const replyText = (dmMsg.reply as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(replyText).toContain("private");
    // intake_done should still be 0 — question didn't complete intake
    const members = getMembersForTrip(trip.id);
    expect(members[0].intake_done).toBe(0);
  });

  it('countIntakeDone updates correctly after all members answer', async () => {
    const createInteraction = makeInteraction();
    await tripService.createTrip({
      guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-organiser',
      destination: 'TYO', roughDates: null, deadlineStr: null,
      interaction: createInteraction as any,
    });
    const trip = getTripByChannelId('channel-1')!;

    // Two members join
    for (const [userId, name, username] of [
      ['user-alice', 'Alice', 'alice99'],
      ['user-bob',   'Bob',   'bob42'],
    ] as const) {
      const ji = makeButtonInteraction({ customId: `join_trip:${trip.code}`, user: { id: userId, username, displayName: name } });
      await tripService.joinTrip({
        tripCode: trip.code,
        discordUser: { id: userId, username, displayName: name, nickname: null },
        guildId: 'guild-1',
        interaction: ji as any,
      });
    }

    expect(countIntakeDone(trip.id)).toEqual({ done: 0, total: 2 });

    // Alice answers
    const dmAlice = makeDmMessage('seattle, $1500', 'user-alice');
    await tripService.handleDmIntake({ discordUserId: 'user-alice', text: dmAlice.content, message: dmAlice as any });
    expect(countIntakeDone(trip.id)).toEqual({ done: 1, total: 2 });

    // Bob answers
    const dmBob = makeDmMessage('nyc, $2000', 'user-bob');
    await tripService.handleDmIntake({ discordUserId: 'user-bob', text: dmBob.content, message: dmBob as any });
    expect(countIntakeDone(trip.id)).toEqual({ done: 2, total: 2 });
  });
});
