/**
 * test/data/destinations.test.ts — the expanded destination list:
 * 30 capitals (IMF 2026 top-30 economies) + the 10 largest US cities.
 */
import { describe, it, expect } from 'vitest';
import hotels from '../../data/hotels.json' with { type: 'json' };
import flights from '../../data/flights.json' with { type: 'json' };
import { resolveDestination, searchDestinations, knownAirports } from '../../src/data/places.js';
import { data as newtripData } from '../../src/bot/commands/newtrip.js';

const dests = (hotels as any).destinations as Record<string, { name: string; hotels: any[] }>;
const fares = (flights as any).round_trip_usd as Record<string, Record<string, number>>;

describe('destination data', () => {
  it('has 40 destinations, each with hotels and a fare from every home airport', () => {
    expect(Object.keys(dests)).toHaveLength(40);
    for (const [code, d] of Object.entries(dests)) {
      expect(d.hotels.length, code).toBeGreaterThanOrEqual(6);
      expect(d.hotels.some(h => h.max_guests >= 5), `${code} group stay`).toBe(true);
      for (const a of knownAirports()) expect(typeof fares[code]?.[a], `${code} from ${a}`).toBe('number');
    }
  });

  it('flying "home" costs nothing', () => {
    expect(fares.CHI.ORD).toBe(0);
    expect(fares.NYC.JFK).toBe(0);
    expect(fares.LAX.LAX).toBe(0);
    expect(fares.WAS.DCA).toBe(0);
  });

  it('hotel ids are unique', () => {
    const ids = Object.values(dests).flatMap(d => d.hotels.map(h => h.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the airport menu stays within Discord\'s 25-option limit', () => {
    expect(knownAirports().length).toBeLessThanOrEqual(25);
  });
});

describe('finding destinations', () => {
  it('resolves names, aliases and codes', () => {
    expect(resolveDestination('London')).toBe('LON');
    expect(resolveDestination('dc')).toBe('WAS');
    expect(resolveDestination('nyc')).toBe('NYC');
    expect(resolveDestination('cdmx')).toBe('MEX');
    expect(resolveDestination('brasilia')).toBe('BSB');
    expect(resolveDestination('tokyo')).toBe('TYO');
    expect(resolveDestination('la')).toBe('LAX');
    expect(resolveDestination('Atlantis')).toBeNull();
  });

  it('autocomplete returns at most 25, best matches first', () => {
    expect(searchDestinations('')).toHaveLength(25);
    expect(searchDestinations('par')[0]).toEqual({ name: 'Paris', value: 'PAR' });
    expect(searchDestinations('san').map(c => c.value)).toEqual(expect.arrayContaining(['SAN', 'SAT']));
  });

  it('/newtrip uses autocomplete instead of a fixed list', () => {
    const opt = (newtripData.toJSON().options as any[]).find(o => o.name === 'destination');
    expect(opt.autocomplete).toBe(true);
    expect(opt.choices ?? []).toHaveLength(0);
  });
});
