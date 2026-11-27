import { describe, it, expect } from 'vitest';
import {
  estimatePerPerson,
  budgetFit,
  budgetLine,
  resolveCity,
  type FlightData,
  type MemberBudget,
  type OptionCost,
} from '../../src/scoring/budget.js';
import type { Hotel } from '../../src/scoring/hotels.js';
import { MEMBER_BUDGETS } from '../fixtures/members.js';
import flightsJson from '../../data/flights.json' assert { type: 'json' };

const flights = flightsJson as unknown as FlightData;

const TYO_ROOM_HOTEL: Hotel = {
  id: 'tyo-02', name: 'Sumida Riverside Inn', area: 'Asakusa',
  nightly_usd: 120, per: 'room', tags: ['traditional', 'quiet'], max_guests: 3,
};

const TYO_BED_HOTEL: Hotel = {
  id: 'tyo-01', name: 'Lantern Lane Hostel', area: 'Asakusa',
  nightly_usd: 45, per: 'bed', tags: ['budget'], max_guests: 1,
};

// 5 members, 5 nights
const GROUP_SIZE = 5;
const NIGHTS     = 5;

describe('resolveCity', () => {
  it('resolves "seattle" to SEA', () => {
    expect(resolveCity('seattle', flights.city_aliases)).toBe('SEA');
  });
  it('resolves "nyc" to JFK', () => {
    expect(resolveCity('nyc', flights.city_aliases)).toBe('JFK');
  });
  it('resolves "bay area" to SFO', () => {
    expect(resolveCity('bay area', flights.city_aliases)).toBe('SFO');
  });
  it('returns null for unknown city', () => {
    expect(resolveCity('timbuktu', flights.city_aliases)).toBeNull();
  });
  it('returns null for null input', () => {
    expect(resolveCity(null, flights.city_aliases)).toBeNull();
  });
});

describe('estimatePerPerson — room hotel', () => {
  // ceil(5 / 3) = 2 rooms. Lodging = 120 × 2 × 5 = $1,200 total; $240/person
  const unitCount = Math.ceil(GROUP_SIZE / TYO_ROOM_HOTEL.max_guests); // 2
  const option: OptionCost = { hotel: TYO_ROOM_HOTEL, nights: NIGHTS, destination: 'TYO', unitCount };

  it('calculates lodging share correctly', () => {
    const est = estimatePerPerson(MEMBER_BUDGETS[0], option, GROUP_SIZE, flights);
    expect(est.lodgingShareUsd).toBe(240);
  });

  it('adds flight for SEA→TYO when budget_includes_flight=true', () => {
    const est = estimatePerPerson(MEMBER_BUDGETS[0], option, GROUP_SIZE, flights);
    expect(est.flightUsd).toBe(980); // from flights.json
    expect(est.totalUsd).toBe(240 + 980); // 1220
  });

  it('marks member within budget if total ≤ budget_usd (1500)', () => {
    const est = estimatePerPerson(MEMBER_BUDGETS[0], option, GROUP_SIZE, flights);
    expect(est.withinBudget).toBe(true);
    expect(est.overBudgetUsd).toBe(0);
  });

  it('marks member over budget correctly (member 2: 1200 budget, total 1050+240=1290)', () => {
    // SFO→TYO = $1,050
    const est = estimatePerPerson(MEMBER_BUDGETS[1], option, GROUP_SIZE, flights);
    const expectedTotal = 1050 + 240; // 1290
    expect(est.totalUsd).toBe(expectedTotal);
    expect(est.withinBudget).toBe(false);
    expect(est.overBudgetUsd).toBe(expectedTotal - 1200);
  });

  it('skips budget check when member has no budget (member 3)', () => {
    const est = estimatePerPerson(MEMBER_BUDGETS[2], option, GROUP_SIZE, flights);
    expect(est.withinBudget).toBeNull();
    expect(est.overBudgetUsd).toBeNull();
  });

  it('excludes flight from total when budget_includes_flight=false (member 5)', () => {
    const est = estimatePerPerson(MEMBER_BUDGETS[4], option, GROUP_SIZE, flights);
    // budget_includes_flight=false → total is lodging share only
    expect(est.totalUsd).toBe(est.lodgingShareUsd);
    expect(est.flightUsd).not.toBeNull(); // flight fare is still looked up for display
  });
});

describe('estimatePerPerson — bed hotel', () => {
  // Per-person pricing: unitCount = groupSize. Lodging share = 45 × 5 = $225/person
  const option: OptionCost = { hotel: TYO_BED_HOTEL, nights: NIGHTS, destination: 'TYO', unitCount: GROUP_SIZE };

  it('prices per bed correctly', () => {
    const est = estimatePerPerson(MEMBER_BUDGETS[0], option, GROUP_SIZE, flights);
    expect(est.lodgingShareUsd).toBe(225); // 45 × 5 nights / 5 people = 45 (per bed already per person)
  });
});

describe('budgetFit', () => {
  it('returns 0 when everyone fits within budget', () => {
    // Use a very cheap bed hotel; everyone should fit
    const cheap: Hotel = { ...TYO_BED_HOTEL, nightly_usd: 1 };
    const option: OptionCost = { hotel: cheap, nights: 1, destination: 'TYO', unitCount: GROUP_SIZE };
    const penalty = budgetFit(MEMBER_BUDGETS, option, GROUP_SIZE, flights);
    expect(penalty).toBe(0);
  });

  it('returns > 0 when some members are over budget', () => {
    // Very expensive option
    const expensive: Hotel = { ...TYO_ROOM_HOTEL, nightly_usd: 500 };
    const option: OptionCost = { hotel: expensive, nights: 10, destination: 'TYO', unitCount: 5 };
    const penalty = budgetFit(MEMBER_BUDGETS, option, GROUP_SIZE, flights);
    expect(penalty).toBeGreaterThan(0);
    expect(penalty).toBeLessThanOrEqual(1);
  });

  it('returns 0 when all members have no budget set', () => {
    const nobudget: MemberBudget[] = MEMBER_BUDGETS.map(m => ({ ...m, budget_usd: null }));
    const option: OptionCost = { hotel: TYO_ROOM_HOTEL, nights: 5, destination: 'TYO', unitCount: 2 };
    const penalty = budgetFit(nobudget, option, GROUP_SIZE, flights);
    expect(penalty).toBe(0);
  });
});

describe('budgetLine', () => {
  it('says "keeps you under budget" when under', () => {
    const est = { memberId: 1, flightUsd: 980, lodgingShareUsd: 240, totalUsd: 1220, overBudgetUsd: 0, overStretchUsd: null, withinBudget: true };
    const line = budgetLine(est, 2, 1500);
    expect(line).toContain('under your budget');
    expect(line).toContain('Option 2');
  });

  it('says "over your budget" when over', () => {
    const est = { memberId: 2, flightUsd: 1050, lodgingShareUsd: 240, totalUsd: 1290, overBudgetUsd: 90, overStretchUsd: null, withinBudget: false };
    const line = budgetLine(est, 1, 1200);
    expect(line).toContain('over your budget');
    expect(line).toContain('$90');
  });

  it('shows lodging-only when no total available', () => {
    const est = { memberId: 3, flightUsd: null, lodgingShareUsd: 240, totalUsd: null, overBudgetUsd: null, overStretchUsd: null, withinBudget: null };
    const line = budgetLine(est, 3, null);
    expect(line).toContain('lodging');
  });
});
