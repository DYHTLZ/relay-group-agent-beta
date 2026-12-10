/**
 * test/trip/doublecheck.test.ts — the AI flags problems first; code double-checks.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { reconcileIssues, blocksWholeTrip, priceHints } from '../../src/trip/validate.js';
import { buildUnderstandSystemPrompt } from '../../src/ai/prompts.js';
import { normalizeUnderstand, UnderstandSchema } from '../../src/ai/schemas.js';
import { airportList } from '../../src/data/places.js';
import { initDb, _resetDb } from '../../src/db/database.js';
import { getTripByChannelId } from '../../src/db/queries/trips.js';
import { getMembersForTrip } from '../../src/db/queries/members.js';
import { getConstraintsByMemberId } from '../../src/db/queries/constraints.js';
import { TripServiceImpl } from '../../src/trip/tripService.js';

const ai = (type: any, question = 'Could you check that?') => ({ type, detail: 'd', question });

describe('reconcileIssues', () => {
  it('shows code\'s message when both checks agree', () => {
    const r = reconcileIssues([{ type: 'impossible_date', message: 'CODE: Dec 34 is not real' }], [ai('impossible_date', 'AI: Dec 34?')], { best: null, floor: null });
    expect(r.notes).toEqual(['CODE: Dec 34 is not real']);
    expect(r.audit[0]).toEqual({ type: 'impossible_date', ai: true, code: true, shown: 'code' });
  });

  it('drops AI date-arithmetic flags code can\'t confirm', () => {
    const r = reconcileIssues([], [ai('past_date'), ai('outside_trip')], { best: null, floor: null });
    expect(r.notes).toEqual([]);
    expect(r.audit.every(a => a.shown === 'none')).toBe(true);
  });

  it('keeps code\'s flags even when the AI missed them', () => {
    const r = reconcileIssues([{ type: 'past_date', message: 'CODE: past' }], [], { best: null, floor: null });
    expect(r.notes).toEqual(['CODE: past']);
    expect(r.audit[0]).toMatchObject({ ai: false, code: true });
  });

  it('shows an AI budget concern only if code agrees the budget is tight', () => {
    expect(reconcileIssues([], [ai('unrealistic_budget')], { best: 1500, floor: 1400 }).notes).toHaveLength(1);
    expect(reconcileIssues([], [ai('unrealistic_budget')], { best: 9000, floor: 1400 }).notes).toHaveLength(0);
  });

  it('passes through contradictions and unclear answers from the AI', () => {
    const r = reconcileIssues([], [ai('contradiction', 'Seattle or Boston?'), ai('unclear', 'Did you mean $1,500?')], { best: null, floor: null });
    expect(r.notes).toEqual(['⚠️ Seattle or Boston?', '⚠️ Did you mean $1,500?']);
  });
});

describe('supporting pieces', () => {
  it('spots a whole trip blocked', () => {
    const w = { start: '2026-12-18', end: '2026-12-20' };
    expect(blocksWholeTrip([['2026-12-17', '2026-12-21']], w)).toBe(true);
    expect(blocksWholeTrip([['2026-12-18', '2026-12-19']], w)).toBe(false);
  });

  it('gives the AI prices and the issue rules', () => {
    const prices = priceHints('TYO', 4)!;
    expect(prices.roundTripFareFrom.ORD).toBe(1250);
    const prompt = buildUnderstandSystemPrompt({ today: '2026-12-09', tripDestination: 'Tokyo', tripDates: 'Dec 18–31', airports: airportList(), prices });
    expect(prompt).toContain('impossible_date');
    expect(prompt).toContain('ORD $1250');
  });

  it('keeps only well-formed AI issues', () => {
    const r: any = normalizeUnderstand({ issues: [ai('impossible_date'), { type: 'made_up', question: 'x' }, { type: 'unclear' }] });
    expect(r.issues).toHaveLength(1);
    expect(UnderstandSchema.safeParse(r).success).toBe(true);
  });
});

describe('in the conversation', () => {
  beforeEach(() => { _resetDb(); initDb(':memory:'); });

  async function say(answer: object, text: string) {
    const base = { intent: 'answer', constraints_changed: true, home_city: null, hard_unavailable: [], soft_unavailable: [], budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null, wants: [], avoid: [], needs_followup: [], raw_notes: text };
    const llm = { warmup: vi.fn(), understand: vi.fn().mockResolvedValue({ ...base, ...answer }), propose: vi.fn(), speak: vi.fn() };
    const sched = { scheduleIntakeDeadline: vi.fn(), scheduleNudges: vi.fn(), scheduleVoteDeadline: vi.fn(), scheduleVoteNudge: vi.fn(), cancel: vi.fn(), cancelAllForTrip: vi.fn() };
    const card = { id: 'c', edit: vi.fn().mockResolvedValue(undefined) };
    const client = { users: { fetch: vi.fn().mockResolvedValue({ createDM: async () => ({ send: vi.fn() }) }) }, channels: { fetch: vi.fn().mockResolvedValue({ isDMBased: () => false, send: vi.fn().mockResolvedValue({}), messages: { fetch: vi.fn().mockResolvedValue(card) } }) } };
    const svc = new TripServiceImpl(client as any, llm as any, sched as any);
    await svc.createTrip({ guildId: 'g', channelId: 'ch', organiserId: 'o', destination: 'TYO', roughDates: 'Dec 18–31', deadlineStr: null, interaction: { editReply: vi.fn().mockResolvedValue({ id: 'c' }), deferred: true } as any });
    const trip = getTripByChannelId('ch')!;
    for (const id of ['me', 'friend']) await svc.joinTrip({ tripCode: trip.code, discordUser: { id, username: id, displayName: id, nickname: null }, guildId: 'g', interaction: { editReply: vi.fn(), deferred: true } as any });
    const reply = vi.fn().mockResolvedValue(undefined);
    await svc.handleDmIntake({ discordUserId: 'me', text, message: { author: { id: 'me' }, channel: {}, reply } as any });
    const me = getMembersForTrip(trip.id).find(m => m.discord_user_id === 'me')!;
    return { text: String(reply.mock.calls.at(-1)?.[0]), saved: getConstraintsByMemberId(me.id)! };
  }

  it('an impossible day only the AI recognised: no dates are trusted, the AI asks', async () => {
    const r = await say({ home_city: 'ORD', budget_usd: 3000, hard_unavailable: [['2027-01-02', '2027-01-02']], issues: [ai('impossible_date', 'There is no thirty-third of December. Which day did you mean?')] },
      "chicago 3000, can't do the thirty-third of december");
    expect(r.text).toContain('There is no thirty-third of December');
    expect(JSON.parse(r.saved.hard_unavailable)).toEqual([]);
    expect(r.saved.home_city).toBe('ORD');
  });

  it('a mistaken AI "past date" flag is ignored when code finds nothing wrong', async () => {
    const r = await say({ home_city: 'ORD', budget_usd: 3000, hard_unavailable: [['2026-12-24', '2026-12-24']], issues: [ai('past_date', 'Dec 24 has passed?')] },
      "chicago 3000, can't do christmas eve");
    expect(r.text).not.toContain('has passed');
    expect(JSON.parse(r.saved.hard_unavailable)).toEqual([['2026-12-24', '2026-12-24']]);
  });

  it('code catches a whole blocked trip the AI missed', async () => {
    const r = await say({ home_city: 'ORD', budget_usd: 3000, hard_unavailable: [['2026-12-18', '2026-12-31']] }, "chicago 3000, can't do any of it");
    expect(r.text).toMatch(/blocks every day of the trip/);
  });
});
