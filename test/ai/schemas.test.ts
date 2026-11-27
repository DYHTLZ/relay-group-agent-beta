import { describe, it, expect } from 'vitest';
import { UnderstandSchema, ProposeSchema, SpeakSchema } from '../../src/ai/schemas.js';

// ---------------------------------------------------------------------------
// UnderstandSchema
// ---------------------------------------------------------------------------

describe('UnderstandSchema', () => {
  it('parses a valid full response', () => {
    const result = UnderstandSchema.safeParse({
      intent: 'answer',
      constraints_changed: true,
      home_city: 'SEA',
      hard_unavailable: [['2026-12-24', '2026-12-25']],
      soft_unavailable: [],
      budget_usd: 1500,
      budget_stretch_usd: null,
      budget_includes_flight: true,
      budget_preference: null,
      wants: ['food'],
      avoid: [],
      needs_followup: [],
      raw_notes: 'flying out of seattle',
    });
    expect(result.success).toBe(true);
  });

  it('parses a question intent with constraints_changed=false', () => {
    const result = UnderstandSchema.safeParse({
      intent: 'question',
      constraints_changed: false,
      home_city: null,
      hard_unavailable: [],
      soft_unavailable: [],
      budget_usd: null,
      budget_stretch_usd: null,
      budget_includes_flight: true,
      budget_preference: null,
      wants: [],
      avoid: [],
      needs_followup: [],
      raw_notes: 'what hotel are the others thinking?',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.intent).toBe('question');
      expect(result.data.constraints_changed).toBe(false);
    }
  });

  it('rejects an invalid date format in hard_unavailable', () => {
    const result = UnderstandSchema.safeParse({
      intent: 'answer',
      constraints_changed: true,
      home_city: 'SEA',
      hard_unavailable: [['Dec 24', 'Dec 25']],  // wrong format
      soft_unavailable: [],
      budget_usd: 1500,
      budget_stretch_usd: null,
      budget_includes_flight: true,
      budget_preference: null,
      wants: [],
      avoid: [],
      needs_followup: [],
      raw_notes: '',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a negative budget_usd', () => {
    const result = UnderstandSchema.safeParse({
      intent: 'answer',
      constraints_changed: true,
      home_city: 'SEA',
      hard_unavailable: [],
      soft_unavailable: [],
      budget_usd: -100,
      budget_stretch_usd: null,
      budget_includes_flight: true,
      budget_preference: null,
      wants: [],
      avoid: [],
      needs_followup: [],
      raw_notes: '',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown intent', () => {
    const result = UnderstandSchema.safeParse({
      intent: 'complain',
      constraints_changed: false,
      home_city: null,
      hard_unavailable: [],
      soft_unavailable: [],
      budget_usd: null,
      budget_stretch_usd: null,
      budget_includes_flight: true,
      budget_preference: null,
      wants: [],
      avoid: [],
      needs_followup: [],
      raw_notes: '',
    });
    expect(result.success).toBe(false);
  });

  it('allows budget_usd=null (not given)', () => {
    const result = UnderstandSchema.safeParse({
      intent: 'answer',
      constraints_changed: true,
      home_city: 'BOS',
      hard_unavailable: [],
      soft_unavailable: [],
      budget_usd: null,
      budget_stretch_usd: null,
      budget_includes_flight: true,
      budget_preference: null,
      wants: [],
      avoid: [],
      needs_followup: ['budget'],
      raw_notes: "idk my budget yet, ask me later? i'm from boston",
    });
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ProposeSchema
// ---------------------------------------------------------------------------

describe('ProposeSchema', () => {
  it('parses 2–3 valid options', () => {
    const result = ProposeSchema.safeParse({
      options: [
        { rank: 1, hotel_id: 'tyo-04', tradeoff_text: 'Great for groups; nightlife nearby.' },
        { rank: 2, hotel_id: 'tyo-02', tradeoff_text: 'Quieter area; slightly lower cost.' },
      ],
      summary: 'Two solid options that fit most of the group.',
    });
    expect(result.success).toBe(true);
  });

  it('rejects fewer than 2 options', () => {
    const result = ProposeSchema.safeParse({
      options: [{ rank: 1, hotel_id: 'tyo-01', tradeoff_text: 'Only one.' }],
      summary: '',
    });
    expect(result.success).toBe(false);
  });

  it('rejects more than 3 options', () => {
    const result = ProposeSchema.safeParse({
      options: [1, 2, 3, 4].map(r => ({ rank: r, hotel_id: `tyo-0${r}`, tradeoff_text: 'ok' })),
      summary: 'too many',
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty tradeoff_text', () => {
    const result = ProposeSchema.safeParse({
      options: [
        { rank: 1, hotel_id: 'tyo-01', tradeoff_text: '' },
        { rank: 2, hotel_id: 'tyo-02', tradeoff_text: 'Fine.' },
      ],
      summary: 'ok',
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// SpeakSchema
// ---------------------------------------------------------------------------

describe('SpeakSchema', () => {
  it('parses a valid message', () => {
    const result = SpeakSchema.safeParse({ message: 'Hey! Just checking in. 👋' });
    expect(result.success).toBe(true);
  });

  it('rejects an empty message', () => {
    const result = SpeakSchema.safeParse({ message: '' });
    expect(result.success).toBe(false);
  });
});
