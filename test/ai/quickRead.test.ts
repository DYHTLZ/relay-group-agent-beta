import { describe, it, expect } from 'vitest';
import { quickRead, readBudget } from '../../src/ai/quickRead.js';

describe('quickRead (when the AI is down)', () => {
  it('reads the message from live testing', () => {
    const r = quickRead("I'll fly from chicago, budget 4000-5000. I prefer high quality of residency and local food")!;
    expect(r.home_city).toBe('ORD');
    expect(r.budget_usd).toBe(4000);
    expect(r.budget_stretch_usd).toBe(5000);
    expect(r.wants).toEqual(expect.arrayContaining(['food', 'luxury']));
  });

  it('reads common budget forms, and not dates or head counts', () => {
    expect(readBudget('around $1,500')).toEqual({ budget: 1500, stretch: null });
    expect(readBudget('1.5k all in')).toEqual({ budget: 1500, stretch: null });
    expect(readBudget('2k to 3k')).toEqual({ budget: 2000, stretch: 3000 });
    expect(readBudget("can't do the 19th")).toBeNull();
    expect(readBudget('5 of us, dec 20-27')).toBeNull();
  });

  it('returns null when there is nothing it can read', () => {
    expect(quickRead('not sure yet, maybe?')).toBeNull();
  });
});
