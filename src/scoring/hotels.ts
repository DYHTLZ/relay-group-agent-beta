/**
 * scoring/hotels.ts — hotel scoring and unit-count calculation
 *
 * Pure functions; no I/O. Data comes in as plain objects from the JSON files.
 */

import { budgetFit } from './budget.js';
import type { MemberBudget, FlightData } from './budget.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Hotel {
  id: string;
  name: string;
  area: string;
  nightly_usd: number;
  per: 'bed' | 'room' | 'apartment' | 'house';
  tags: string[];
  max_guests: number;
}

export interface MemberWants {
  memberId: number;
  wants: string[];
  avoid: string[];
}

export interface ScoredHotel {
  hotel: Hotel;
  unitCount: number;
  nights: number;
  estGroupTotalUsd: number;
  score: number;             // lower = better overall
  budgetPenalty: number;
  tagScore: number;          // positive = good match; higher = better
}

// ---------------------------------------------------------------------------
// Unit count — how many beds/rooms/apartments to book
// ---------------------------------------------------------------------------

/**
 * Returns the number of units to book and the total nightly cost.
 * - bed:       1 unit per person (price is per person)
 * - room/apartment/house: ceil(groupSize / max_guests)
 */
export function calcUnitCount(hotel: Hotel, groupSize: number): { unitCount: number; nightlyTotal: number } {
  if (hotel.per === 'bed') {
    return { unitCount: groupSize, nightlyTotal: hotel.nightly_usd * groupSize };
  }
  const unitCount = Math.ceil(groupSize / hotel.max_guests);
  return { unitCount, nightlyTotal: hotel.nightly_usd * unitCount };
}

// ---------------------------------------------------------------------------
// Tag matching
// ---------------------------------------------------------------------------

/**
 * Score a hotel's tags against aggregated group wants/avoids.
 * +1 per member who wants a matching tag, -2 per member who avoids a matching tag.
 */
export function calcTagScore(hotel: Hotel, members: MemberWants[]): number {
  let score = 0;
  for (const m of members) {
    for (const tag of hotel.tags) {
      if (m.wants.some(w => tag.includes(w) || w.includes(tag))) score += 1;
      if (m.avoid.some(a => tag.includes(a) || a.includes(tag))) score -= 2;
    }
  }
  return score;
}

// ---------------------------------------------------------------------------
// Main scoring function
// ---------------------------------------------------------------------------

/**
 * Score all hotels for a destination and return them sorted best-first.
 *
 * Final score = budgetPenalty × 0.6  −  normTagScore × 0.4
 * (Lower total = better; budgetPenalty dominates.)
 */
export function scoreHotels(
  hotels: Hotel[],
  nights: number,
  groupSize: number,
  memberBudgets: MemberBudget[],
  memberWants: MemberWants[],
  destination: string,
  flights: FlightData,
): ScoredHotel[] {
  const scored = hotels.map(hotel => {
    const { unitCount, nightlyTotal } = calcUnitCount(hotel, groupSize);
    const estGroupTotalUsd = nightlyTotal * nights;

    const optionCost = { hotel, nights, destination, unitCount };
    const budgetPenalty = budgetFit(memberBudgets, optionCost, groupSize, flights);
    const tagScore      = calcTagScore(hotel, memberWants);

    return { hotel, unitCount, nights, estGroupTotalUsd, budgetPenalty, tagScore, score: 0 };
  });

  // Normalise tagScore to 0–1 range before combining
  const maxTag = Math.max(...scored.map(s => s.tagScore), 1);
  const minTag = Math.min(...scored.map(s => s.tagScore), 0);
  const tagRange = maxTag - minTag || 1;

  for (const s of scored) {
    const normTag = (s.tagScore - minTag) / tagRange; // 0 (worst) to 1 (best)
    s.score = s.budgetPenalty * 0.6 - normTag * 0.4;
  }

  return scored.sort((a, b) => a.score - b.score);
}
