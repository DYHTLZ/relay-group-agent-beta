/**
 * data/places.ts — recognise destinations and home airports from what people type.
 *
 * Destinations come from data/hotels.json ("TYO" = Tokyo), home airports from
 * data/flights.json (city_aliases: "chicago" -> "ORD"). Everything here is
 * plain code: the AI is never trusted to produce a valid code on its own.
 */

import hotelsData  from '../../data/hotels.json'  with { type: 'json' };
import flightsData from '../../data/flights.json' with { type: 'json' };

const destinations = (hotelsData as any).destinations as Record<string, { name: string }>;
const cityAliases  = (flightsData as any).city_aliases as Record<string, string>;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// ---- Destinations -----------------------------------------------------------

/** Slash-command choices, e.g. [{ name: 'Tokyo', value: 'TYO' }]. */
export function destinationChoices(): Array<{ name: string; value: string }> {
  return Object.entries(destinations).map(([code, d]) => ({ name: d.name, value: code }));
}

/** "tokyo", "TYO", "Los Angeles", "LA" -> destination code, or null. */
export function resolveDestination(input: string): string | null {
  const raw = input.trim();
  if (destinations[raw.toUpperCase()]) return raw.toUpperCase();
  const t = norm(raw);
  for (const [code, d] of Object.entries(destinations)) {
    if (norm(d.name) === t) return code;
  }
  // Airport aliases that point at a destination code ("la" -> "LAX")
  const viaAlias = cityAliases[t];
  if (viaAlias && destinations[viaAlias]) return viaAlias;
  return null;
}

export function destinationName(code: string): string {
  return destinations[code]?.name ?? code;
}

// ---- Home airports -----------------------------------------------------------

export function knownAirports(): string[] {
  return [...new Set(Object.values(cityAliases))].sort();
}

/** "ORD" -> "Chicago" (the first alias that maps to it). */
export function airportName(code: string): string {
  const name = Object.entries(cityAliases).find(([, v]) => v === code)?.[0];
  return name ? name.replace(/\b\w/g, c => c.toUpperCase()) : code;
}

/** For prompts: [{ code: 'ORD', names: ['chicago', 'champaign'] }, ...]. */
export function airportList(): Array<{ code: string; names: string[] }> {
  return knownAirports().map(code => ({
    code,
    names: Object.entries(cityAliases).filter(([, v]) => v === code).map(([k]) => k),
  }));
}

/**
 * Find a known home airport in free text: an airport code ("ORD"), an exact
 * city name ("Chicago"), or a city name inside a sentence ("well champaign but
 * ORD"). Returns null if nothing known is mentioned.
 */
export function resolveAirport(text: string | null | undefined): string | null {
  if (!text) return null;
  const known = new Set(knownAirports());
  const upper = text.trim().toUpperCase();
  if (known.has(upper)) return upper;

  const t = norm(text);
  if (cityAliases[t]) return cityAliases[t];

  // Airport code written anywhere as its own word ("champaign but ORD")
  for (const word of text.toUpperCase().split(/[^A-Z]+/)) {
    if (word.length === 3 && known.has(word)) return word;
  }
  // City name inside a longer phrase; try longer names first ("new york" before "york")
  const aliases = Object.keys(cityAliases).sort((a, b) => b.length - a.length);
  for (const alias of aliases) {
    if (new RegExp(`(^| )${alias}( |$)`).test(t)) return cityAliases[alias];
  }
  return null;
}
