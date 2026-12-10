/**
 * test/bot/fallback.test.ts
 *
 * The step-by-step intake used when the AI can't read a reply:
 * city menu -> budget menu -> dates text, finished without the AI.
 * Also checks that every custom ID the bot creates has a handler, so no
 * button or menu can ever show "didn't respond in time".
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId } from '../../src/db/queries/trips.js';
import { getMembersForTrip } from '../../src/db/queries/members.js';
import { getConstraintsByMemberId } from '../../src/db/queries/constraints.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';
import type { LLM } from '../../src/ai/llm.js';
import type { Scheduler } from '../../src/scheduler/scheduler.js';
import { parseFallbackCustomId, CUSTOM_ID_PREFIX as FALLBACK_PREFIX } from '../../src/bot/interactions/fallbackSelect.js';
import { CUSTOM_ID_PREFIX as JOIN_PREFIX } from '../../src/bot/interactions/joinTrip.js';
import { CUSTOM_ID_PREFIX as VOTE_PREFIX } from '../../src/bot/interactions/castVote.js';
import { CUSTOM_ID_PREFIX as BOOK_PREFIX } from '../../src/bot/interactions/bookIt.js';
import { readEnv } from '../../src/ai/ollama.js';

// ---------------------------------------------------------------------------
// Every customId prefix in src/ is routed in src/index.ts
// ---------------------------------------------------------------------------

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listTs(full) : full.endsWith('.ts') ? [full] : [];
  });
}

describe('custom ID routing', () => {
  it('every setCustomId prefix has a handler', () => {
    const handled = [JOIN_PREFIX, VOTE_PREFIX, BOOK_PREFIX, FALLBACK_PREFIX];
    const prefixes = new Set<string>();
    for (const file of listTs(join(process.cwd(), 'src'))) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/setCustomId\(\s*`([a-z_]+):/g)) prefixes.add(`${m[1]}:`);
    }
    expect(prefixes.size).toBeGreaterThan(0);
    for (const p of prefixes) {
      expect(handled.some(h => p.startsWith(h)), `no handler for "${p}"`).toBe(true);
    }
  });

  it('index.ts routes string select menus', () => {
    const index = readFileSync(join(process.cwd(), 'src/index.ts'), 'utf8');
    expect(index).toContain('isStringSelectMenu()');
    expect(index).toContain('handleFallbackSelect');
  });

  it('parses fallback custom IDs', () => {
    expect(parseFallbackCustomId('fallback_city:12')).toEqual({ field: 'city', memberId: 12 });
    expect(parseFallbackCustomId('fallback_budget:3')).toEqual({ field: 'budget', memberId: 3 });
    expect(parseFallbackCustomId('fallback_dates:3')).toBeNull();
    expect(parseFallbackCustomId('vote:1:2')).toBeNull();
  });
});

describe('readEnv', () => {
  it('strips inline comments and supports aliases', () => {
    process.env.TEST_MODEL_A = 'granite3.3:8b       # optional';
    expect(readEnv('TEST_MODEL_A')).toBe('granite3.3:8b');
    delete process.env.TEST_PRIMARY;
    process.env.TEST_ALIAS = 'http://localhost:11434';
    expect(readEnv('TEST_PRIMARY', 'TEST_ALIAS')).toBe('http://localhost:11434');
    delete process.env.TEST_MODEL_A; delete process.env.TEST_ALIAS;
  });
});

// ---------------------------------------------------------------------------
// Step-by-step intake with the AI down
// ---------------------------------------------------------------------------

function makeScheduler(): Scheduler {
  return {
    scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(),
    cancel: vi.fn(), cancelAllForTrip: vi.fn(),
  } as unknown as Scheduler;
}

const deadLLM: LLM = {
  warmup:     vi.fn().mockResolvedValue(undefined),
  understand: vi.fn().mockResolvedValue(null),   // AI always fails
  propose:    vi.fn().mockResolvedValue(null),
  speak:      vi.fn().mockResolvedValue(null),
};

function makeClient(dmSent: unknown[]) {
  const dm = { send: vi.fn().mockImplementation((m: unknown) => { dmSent.push(m); return Promise.resolve({ id: 'dm' }); }) };
  const card = { id: 'msg-card-1', edit: vi.fn().mockResolvedValue(undefined) };
  return {
    users: { fetch: vi.fn().mockResolvedValue({ id: 'user-alice', createDM: vi.fn().mockResolvedValue(dm) }) },
    channels: { fetch: vi.fn().mockResolvedValue({
      isDMBased: () => false, send: vi.fn().mockResolvedValue({ id: 'c' }),
      messages: { fetch: vi.fn().mockResolvedValue(card) },
    }) },
    _dm: dm,
  };
}

function dmMessage(text: string, replies: unknown[]) {
  return {
    author: { id: 'user-alice', bot: false }, content: text,
    channel: { isDMBased: () => true, sendTyping: vi.fn().mockResolvedValue(undefined) },
    reply: vi.fn().mockImplementation((m: unknown) => { replies.push(m); return Promise.resolve(); }),
  };
}

function selectInteraction(customId: string, value: string, dm: unknown) {
  return {
    customId, values: [value],
    user: { id: 'user-alice', createDM: vi.fn().mockResolvedValue(dm) },
    deferUpdate: vi.fn().mockResolvedValue(undefined),
    editReply:   vi.fn().mockResolvedValue(undefined),
    followUp:    vi.fn().mockResolvedValue(undefined),
  };
}

function customIdOf(payload: any): string {
  return payload.components[0].components[0].data.custom_id;
}

describe('step-by-step intake when the AI is down', () => {
  let svc: TripServiceImpl;
  let client: ReturnType<typeof makeClient>;
  let dmSent: unknown[];

  beforeEach(async () => {
    _resetDb();
    initDb(':memory:');
    dmSent = [];
    client = makeClient(dmSent);
    svc = new TripServiceImpl(client as any, deadLLM, makeScheduler());

    await svc.createTrip({
      guildId: 'guild-1', channelId: 'channel-1', organiserId: 'user-organiser',
      destination: 'TYO', roughDates: null, deadlineStr: null,
      interaction: { editReply: vi.fn().mockResolvedValue({ id: 'msg-card-1' }), deferred: true } as any,
    });
    const trip = getTripByChannelId('channel-1')!;
    await svc.joinTrip({
      tripCode: trip.code,
      discordUser: { id: 'user-alice', username: 'alice99', displayName: 'Alice', nickname: null },
      guildId: 'guild-1',
      interaction: { editReply: vi.fn().mockResolvedValue(undefined), deferred: true } as any,
    });
    dmSent.length = 0;
  });

  it('goes city menu -> budget menu -> dates text -> done', async () => {
    const trip = getTripByChannelId('channel-1')!;
    const member = getMembersForTrip(trip.id)[0];

    // 1. Free text the AI can't read -> city menu
    const replies: unknown[] = [];
    await svc.handleDmIntake({ discordUserId: 'user-alice', text: 'hmm let me think', message: dmMessage('hmm let me think', replies) as any });
    expect(customIdOf(replies[0])).toBe(`fallback_city:${member.id}`);

    // 2. Pick ORD -> confirmation, then budget menu by DM
    const cityPick = selectInteraction(`fallback_city:${member.id}`, 'ORD', client._dm);
    await svc.applyFallbackChoice({ memberId: member.id, field: 'city', value: 'ORD', discordUserId: 'user-alice', interaction: cityPick as any });
    expect(cityPick.editReply).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
    expect(getConstraintsByMemberId(member.id)!.home_city).toBe('ORD');
    expect(customIdOf(dmSent.at(-1))).toBe(`fallback_budget:${member.id}`);

    // 3. Pick a budget -> dates question (plain text)
    const budgetPick = selectInteraction(`fallback_budget:${member.id}`, '1250', client._dm);
    await svc.applyFallbackChoice({ memberId: member.id, field: 'budget', value: '1250', discordUserId: 'user-alice', interaction: budgetPick as any });
    expect(getConstraintsByMemberId(member.id)!.budget_usd).toBe(1250);
    expect(String(dmSent.at(-1))).toMatch(/dates you can't travel/i);

    // 4. "none" with the AI still down -> intake finished
    const replies2: unknown[] = [];
    await svc.handleDmIntake({ discordUserId: 'user-alice', text: 'none', message: dmMessage('none', replies2) as any });
    expect(getMembersForTrip(trip.id)[0].intake_done).toBe(1);
  });

  it('saves an unreadable dates answer instead of looping', async () => {
    const trip = getTripByChannelId('channel-1')!;
    const member = getMembersForTrip(trip.id)[0];
    for (const [field, value] of [['city', 'SEA'], ['budget', 'skip']] as const) {
      await svc.applyFallbackChoice({ memberId: member.id, field, value, discordUserId: 'user-alice',
        interaction: selectInteraction(`fallback_${field}:${member.id}`, value, client._dm) as any });
    }
    await svc.handleDmIntake({ discordUserId: 'user-alice', text: 'not xmas week', message: dmMessage('not xmas week', []) as any });
    const c = getConstraintsByMemberId(member.id)!;
    expect(c.raw_notes).toContain('not xmas week');
    expect(getMembersForTrip(trip.id)[0].intake_done).toBe(1);
  });

  it("rejects a menu pressed by someone else", async () => {
    const trip = getTripByChannelId('channel-1')!;
    const member = getMembersForTrip(trip.id)[0];
    const pick = selectInteraction(`fallback_city:${member.id}`, 'ORD', client._dm);
    await svc.applyFallbackChoice({ memberId: member.id, field: 'city', value: 'ORD', discordUserId: 'user-mallory', interaction: pick as any });
    expect(pick.followUp).toHaveBeenCalled();
    expect(getConstraintsByMemberId(member.id)?.home_city ?? null).toBeNull();
  });
});
