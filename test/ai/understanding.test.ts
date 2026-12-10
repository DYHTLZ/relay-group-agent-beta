/**
 * test/ai/understanding.test.ts
 *
 * Why "the AI couldn't understand anything": the model was never told the
 * answer format. These tests cover the fixes: the exact format is described and
 * enforced, near-miss replies are tidied, and place names become codes.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { normalizeUnderstand, parseMoney, UnderstandSchema, UNDERSTAND_JSON_SCHEMA } from '../../src/ai/schemas.js';
import { buildUnderstandSystemPrompt } from '../../src/ai/prompts.js';
import { OllamaLLM } from '../../src/ai/ollama.js';
import { resolveAirport, resolveDestination, airportList } from '../../src/data/places.js';
import { mergeConstraints, nextIntakeStep } from '../../src/trip/intake.js';
import type { UnderstandResult } from '../../src/ai/schemas.js';

const ctx = { today: '2026-11-27', tripDestination: 'Tokyo', tripDates: 'Dec 18–31', airports: airportList() };

describe('places', () => {
  it('resolves home airports from free text', () => {
    expect(resolveAirport('Chicago')).toBe('ORD');
    expect(resolveAirport('chicago')).toBe('ORD');
    expect(resolveAirport('ORD')).toBe('ORD');
    expect(resolveAirport('Chicago (well champaign but ORD)')).toBe('ORD');
    expect(resolveAirport('flying out of new york')).toBe('JFK');
    expect(resolveAirport('SF')).toBe('SFO');
    expect(resolveAirport('Denver')).toBeNull();
    expect(resolveAirport(null)).toBeNull();
  });

  it('resolves destinations by code or name', () => {
    expect(resolveDestination('TYO')).toBe('TYO');
    expect(resolveDestination('tokyo')).toBe('TYO');
    expect(resolveDestination('Los Angeles')).toBe('LAX');
    expect(resolveDestination('la')).toBe('LAX');
    expect(resolveDestination('Atlantis')).toBeNull();
  });
});

describe('the prompt describes the format', () => {
  it('lists every field, the airports and the trip dates', () => {
    const prompt = buildUnderstandSystemPrompt(ctx);
    for (const field of UNDERSTAND_JSON_SCHEMA.required) expect(prompt).toContain(`"${field}"`);
    expect(prompt).toContain('ORD (chicago, champaign)');
    expect(prompt).toContain('Dec 18–31');
    expect(prompt).toContain('2026-11-27');
  });
});

describe('normalizeUnderstand', () => {
  it('fixes the form of near-miss replies without inventing content', () => {
    const tidy = normalizeUnderstand({
      intent: 'Answer', home_city: 'Chicago', budget_usd: '$1,500', budget_stretch_usd: '2k',
      hard_unavailable: ['2026-12-24', ['2026-12-31', '2026-12-30'], 'next week'],
      wants: 'nightlife',
    });
    const parsed = UnderstandSchema.safeParse(tidy);
    expect(parsed.success).toBe(true);
    const r = parsed.data!;
    expect(r.intent).toBe('answer');
    expect(r.budget_usd).toBe(1500);
    expect(r.budget_stretch_usd).toBe(2000);
    expect(r.hard_unavailable).toEqual([['2026-12-24', '2026-12-24'], ['2026-12-30', '2026-12-31']]);
    expect(r.wants).toEqual(['nightlife']);
    expect(r.budget_includes_flight).toBe(true);
  });

  it('parses money', () => {
    expect(parseMoney(1500)).toBe(1500);
    expect(parseMoney('1.5k')).toBe(1500);
    expect(parseMoney('$1,200')).toBe(1200);
    expect(parseMoney(0)).toBeNull();
    expect(parseMoney('lots')).toBeNull();
  });
});

describe('OllamaLLM.understand', () => {
  afterEach(() => vi.unstubAllGlobals());

  function reply(content: object) {
    return { ok: true, json: async () => ({ message: { role: 'assistant', content: JSON.stringify(content) } }) };
  }

  it('sends the JSON schema as the format and returns an airport code', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply({
      intent: 'answer', constraints_changed: true, home_city: 'Chicago', hard_unavailable: [],
      soft_unavailable: [], budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true,
      budget_preference: null, wants: [], avoid: [], needs_followup: ['budget'], raw_notes: 'Chicago',
    }));
    vi.stubGlobal('fetch', fetchMock);

    const llm = new OllamaLLM('http://ollama', 'granite3.3:8b');
    const r = await llm.understand({ userMessage: 'Chicago', knownConstraints: null, recentMessages: [], context: ctx });

    expect(r?.home_city).toBe('ORD');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.format).toEqual(JSON.parse(JSON.stringify(UNDERSTAND_JSON_SCHEMA)));
    expect(body.messages[0].content).toContain('"home_city"');
  });

  it('accepts a sloppy but meaningful reply', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply({ home_city: 'seattle', budget_usd: '1500' })));
    const llm = new OllamaLLM('http://ollama', 'granite3.3:8b');
    const r = await llm.understand({ userMessage: 'seattle, 1500', knownConstraints: null, recentMessages: [] });
    expect(r?.home_city).toBe('SEA');
    expect(r?.budget_usd).toBe(1500);
  });
});

describe('intake logic', () => {
  const base: UnderstandResult = {
    intent: 'answer', constraints_changed: true, home_city: null, hard_unavailable: [], soft_unavailable: [],
    budget_usd: null, budget_stretch_usd: null, budget_includes_flight: true, budget_preference: null,
    wants: [], avoid: [], needs_followup: [], raw_notes: '',
  };

  it('keeps earlier answers when a later message is about something else', () => {
    const known = { ...base, home_city: 'ORD', hard_unavailable: [['2026-12-24', '2026-12-25']] as [string, string][] };
    const m = mergeConstraints(known, { ...base, budget_usd: 1500 });
    expect(m.home_city).toBe('ORD');
    expect(m.budget_usd).toBe(1500);
    expect(m.hard_unavailable).toEqual([['2026-12-24', '2026-12-25']]);
  });

  it('a correction replaces the date list', () => {
    const known = { ...base, hard_unavailable: [['2026-12-18', '2026-12-19']] as [string, string][] };
    const m = mergeConstraints(known, { ...base, intent: 'correction', hard_unavailable: [['2026-12-18', '2026-12-18']] });
    expect(m.hard_unavailable).toEqual([['2026-12-18', '2026-12-18']]);
  });

  it('asks city, then budget, then one optional question, then is done', () => {
    expect(nextIntakeStep(base, false)).toBe('home_city');
    expect(nextIntakeStep({ ...base, home_city: 'ORD' }, false)).toBe('budget');
    expect(nextIntakeStep({ ...base, home_city: 'ORD', budget_usd: 1500 }, false)).toBe('optional');
    expect(nextIntakeStep({ ...base, home_city: 'ORD', budget_usd: 1500 }, true)).toBe('done');
    expect(nextIntakeStep({ ...base, home_city: 'ORD', budget_preference: 'lowest', wants: ['food'] }, false)).toBe('done');
  });
});
