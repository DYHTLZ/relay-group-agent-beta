/**
 * test/ai/claude.test.ts — the Claude API provider, with a mocked client.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ClaudeLLM } from '../../src/ai/claude.js';
import { createLLM } from '../../src/ai/index.js';
import { airportList } from '../../src/data/places.js';

const ctx = { today: '2026-11-27', tripDestination: 'Tokyo', tripDates: 'Dec 18–31', airports: airportList() };

function fakeClient(...inputs: unknown[]) {
  const create = vi.fn();
  for (const input of inputs) {
    create.mockResolvedValueOnce({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', name: 'x', input }] });
  }
  return { client: { messages: { create } } as any, create };
}

const good = {
  intent: 'answer', constraints_changed: true, home_city: 'Chicago', hard_unavailable: [['2026-12-19', '2026-12-19']],
  soft_unavailable: [], budget_usd: '$1,500', budget_stretch_usd: null, budget_includes_flight: true,
  budget_preference: null, wants: [], avoid: [], needs_followup: [], raw_notes: 'x',
};

describe('ClaudeLLM', () => {
  afterEach(() => { delete process.env.LLM_PROVIDER; delete process.env.ANTHROPIC_API_KEY; });

  it('forces the structured tool and applies the same code-side fixes', async () => {
    const { client, create } = fakeClient(good);
    const llm = new ClaudeLLM('k', 'claude-haiku-5-5', 20_000, client);
    const r = await llm.understand({
      userMessage: "chicago, 1500, can't do anything before the 19th", knownConstraints: null, recentMessages: [], context: ctx,
    });
    expect(r?.home_city).toBe('ORD');
    expect(r?.budget_usd).toBe(1500);
    expect(r?.hard_unavailable).toEqual([['2026-12-18', '2026-12-18']]);   // date rule fixed the boundary
    const req = create.mock.calls[0][0];
    expect(req.model).toBe('claude-haiku-5-5');
    expect(req.tool_choice).toEqual({ type: 'auto' });   // forced tool_choice isn't supported by every model
    expect(req.system).toContain('record_constraints tool');
    expect(req.tools[0].input_schema.required).toContain('home_city');
  });

  it('retries once with the validation error, then gives up with null', async () => {
    const { client, create } = fakeClient({ intent: 'answer', hard_unavailable: 'nope', raw_notes: 5 }, good);
    const llm = new ClaudeLLM('k', 'm', 20_000, client);
    const r = await llm.understand({ userMessage: 'chicago', knownConstraints: null, recentMessages: [] });
    // normalisation makes even the sloppy reply valid, so one call is enough
    expect(r).not.toBeNull();
    expect(create).toHaveBeenCalledTimes(1);

    const failing = { messages: { create: vi.fn().mockRejectedValue(new Error('overloaded')) } } as any;
    const llm2 = new ClaudeLLM('k', 'm', 20_000, failing);
    expect(await llm2.understand({ userMessage: 'x', knownConstraints: null, recentMessages: [] })).toBeNull();
    expect(failing.messages.create).toHaveBeenCalledTimes(2);
  });

  it('propose keeps only offered hotels', async () => {
    const { client } = fakeClient({ options: [
      { rank: 1, hotel_id: 'tyo-03', tradeoff_text: 'Cheapest.' },
      { rank: 2, hotel_id: 'tyo-99', tradeoff_text: 'Invented.' },
      { rank: 3, hotel_id: 'tyo-04', tradeoff_text: 'Kitchen.' },
    ], summary: 's' });
    const llm = new ClaudeLLM('k', 'm', 20_000, client);
    const r = await llm.propose({ destination: 'Tokyo', nights: 5, groupSize: 3, constraints: [],
      scoredOptions: [{ hotel_id: 'tyo-03' }, { hotel_id: 'tyo-04' }] as any });
    expect(r?.options.map(o => o.hotel_id)).toEqual(['tyo-03', 'tyo-04']);
  });

  it('reads JSON from a text reply when the model skips the tool', async () => {
    const create = vi.fn().mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: '```json\n' + JSON.stringify(good) + '\n```' }] });
    const llm = new ClaudeLLM('k', 'm', 20_000, { messages: { create } } as any);
    const r = await llm.understand({ userMessage: 'chicago, 1500', knownConstraints: null, recentMessages: [] });
    expect(r?.home_city).toBe('ORD');
    expect(r?.budget_usd).toBe(1500);
  });

  it('createLLM picks Claude when an API key is set', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    expect(createLLM()).toBeInstanceOf(ClaudeLLM);
    process.env.LLM_PROVIDER = 'ollama';
    expect(createLLM()).not.toBeInstanceOf(ClaudeLLM);
  });
});
