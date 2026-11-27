/**
 * scoring/budget.ts — per-person budget estimation and fit scoring
 *
 * All functions are pure; no I/O.
 */

import type { Hotel } from './hotels.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FlightData {
  round_trip_usd: Record<string, Record<string, number>>;
  city_aliases: Record<string, string>;
}

export interface MemberBudget {
  memberId: number;
  home_city: string | null;
  budget_usd: number | null;
  budget_stretch_usd: number | null;
  budget_includes_flight: boolean;
}

export interface OptionCost {
  hotel: Hotel;
  nights: number;
  destination: string;
  unitCount: number;
}

export interface PerPersonEstimate {
  memberId: number;
  flightUsd: number | null;
  lodgingShareUsd: number;
  totalUsd: number | null;
  overBudgetUsd: number | null;    // positive = over; null = no budget given
  overStretchUsd: number | null;   // positive = over stretch; null = no stretch given
  withinBudget: boolean | null;    // null = no budget given
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Resolve a home city string to an IATA code using the alias table. */
export function resolveCity(raw: string | null, aliases: Record<string, string>): string | null {
  if (!raw) return null;
  // If it's already a 3-letter uppercase IATA code, pass it through directly
  if (/^[A-Z]{3}$/.test(raw)) return raw;
  return aliases[raw.toLowerCase()] ?? null;
}

function flightFare(
  destination: string,
  homeCity: string | null,
  flights: FlightData,
): number | null {
  if (!homeCity) return null;
  const iata = resolveCity(homeCity, flights.city_aliases);
  if (!iata) return null;
  // Flights FROM home TO destination
  return flights.round_trip_usd[destination]?.[iata] ?? null;
}

function lodgingShare(hotel: Hotel, nights: number, unitCount: number, groupSize: number): number {
  const totalLodging = hotel.nightly_usd * unitCount * nights;
  return Math.round(totalLodging / groupSize);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Estimate per-person cost for a single member given a hotel option.
 */
export function estimatePerPerson(
  member: MemberBudget,
  option: OptionCost,
  groupSize: number,
  flights: FlightData,
): PerPersonEstimate {
  const fare   = flightFare(option.destination, member.home_city, flights);
  const share  = lodgingShare(option.hotel, option.nights, option.unitCount, groupSize);

  // If budget excludes flight, we don't add fare to the total for comparison
  const total = member.budget_includes_flight
    ? (fare !== null ? fare + share : null)
    : share;

  const over = member.budget_usd !== null && total !== null
    ? Math.max(0, total - member.budget_usd)
    : null;

  const overStretch = member.budget_stretch_usd !== null && total !== null
    ? Math.max(0, total - member.budget_stretch_usd)
    : null;

  const withinBudget = member.budget_usd !== null && total !== null
    ? total <= member.budget_usd
    : null;

  return {
    memberId: member.memberId,
    flightUsd: fare,
    lodgingShareUsd: share,
    totalUsd: total,
    overBudgetUsd: over,
    overStretchUsd: overStretch,
    withinBudget,
  };
}

/**
 * Score a hotel option for the whole group.
 *
 * Returns a penalty score 0–1 (lower is better):
 *   0   = fits every member within budget
 *   1   = every member is at their stretch limit
 *
 * Members with no budget set are skipped (not penalised).
 */
export function budgetFit(
  members: MemberBudget[],
  option: OptionCost,
  groupSize: number,
  flights: FlightData,
): number {
  const estimates = members.map(m => estimatePerPerson(m, option, groupSize, flights));
  const withBudget = estimates.filter(e => e.overBudgetUsd !== null);
  if (withBudget.length === 0) return 0;

  const penalties = withBudget.map(e => {
    if (e.overBudgetUsd === 0) return 0;
    // Normalise penalty: use stretch as ceiling if available, else 2× budget as ceiling
    const budget = members.find(m => m.memberId === e.memberId)!.budget_usd!;
    const ceiling = members.find(m => m.memberId === e.memberId)!.budget_stretch_usd ?? budget * 2;
    return Math.min(1, (e.overBudgetUsd ?? 0) / (ceiling - budget || 1));
  });

  return penalties.reduce((a, b) => a + b, 0) / penalties.length;
}

/**
 * Produce a human-readable budget line for a single member and option.
 * e.g. "Option 2 keeps you $90 under your budget."
 */
export function budgetLine(
  estimate: PerPersonEstimate,
  optionRank: number,
  memberBudget: number | null,
): string {
  if (memberBudget === null || estimate.totalUsd === null) {
    return `Option ${optionRank}: estimated ~$${estimate.lodgingShareUsd} for lodging${
      estimate.flightUsd !== null ? ` + ~$${estimate.flightUsd} flight` : ''
    }.`;
  }
  const diff = memberBudget - estimate.totalUsd;
  if (diff >= 0) {
    return `Option ${optionRank} keeps you $${diff} under your budget (~$${estimate.totalUsd} total).`;
  }
  return `Option ${optionRank} is ~$${Math.abs(diff)} over your budget (~$${estimate.totalUsd} vs your $${memberBudget}).`;
}
