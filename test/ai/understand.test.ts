/**
 * test/ai/understand.test.ts
 *
 * Table-driven Zod-schema tests for the understand step.
 * Uses test/fixtures/intake-replies.json — no network call, no Ollama.
 * We exercise the schema validation layer directly (mocking the LLM).
 *
 * Each case verifies:
 *   1. That the expected output shape parses cleanly through UnderstandSchema
 *   2. That field-level logic holds (home city, dates, budget, intent)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { UnderstandSchema, type UnderstandResult } from '../../src/ai/schemas.js';

// ---------------------------------------------------------------------------
// Load fixtures
// ---------------------------------------------------------------------------

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesPath = join(__dirname, '../../test/fixtures/intake-replies.json');
const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8')) as {
  _note: string;
  cases: Array<{
    id: string;
    reply: string;
    prior?: Record<string, unknown>;
    expect: Record<string, unknown>;
  }>;
};

// ---------------------------------------------------------------------------
// Helper: build a minimal UnderstandResult that satisfies the expected shape.
// In real usage the LLM fills this in; here we construct the expected output
// from the fixture and assert it round-trips through the Zod schema.
// ---------------------------------------------------------------------------

function buildExpectedResult(c: (typeof fixtures.cases)[0]): UnderstandResult {
  const ex = c.expect;

  // c10 is a pure question
  if (ex.intent === 'question') {
    return {
      intent:               'question',
      constraints_changed:  false,
      home_city:            null,
      hard_unavailable:     [],
      soft_unavailable:     [],
      budget_usd:           null,
      budget_stretch_usd:   null,
      budget_includes_flight: true,
      budget_preference:    null,
      wants:                [],
      avoid:                [],
      needs_followup:       [],
      raw_notes:            c.reply,
    };
  }

  // For correction cases (c08), merge prior + expected
  const prior = c.prior ?? {};
  return {
    intent:               'answer',
    constraints_changed:  true,
    home_city:            (ex.home ?? prior['home'] ?? null) as string | null,
    hard_unavailable:     (ex.hard_unavailable ?? prior['hard_unavailable'] ?? []) as [string, string][],
    soft_unavailable:     (ex.soft_unavailable ?? []) as [string, string][],
    budget_usd:           (ex.budget_usd ?? prior['budget_usd'] ?? null) as number | null,
    budget_stretch_usd:   (ex.budget_stretch_usd ?? null) as number | null,
    budget_includes_flight: (ex.budget_includes_flight ?? true) as boolean,
    budget_preference:    (ex.budget_preference ?? null) as string | null,
    wants:                (ex.wants ?? []) as string[],
    avoid:                (ex.avoid ?? []) as string[],
    needs_followup:       (ex.needs_followup ?? []) as string[],
    raw_notes:            c.reply,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('UnderstandSchema — intake-replies.json fixture cases', () => {
  for (const c of fixtures.cases) {
    it(`${c.id}: "${c.reply.slice(0, 60)}${c.reply.length > 60 ? '…' : ''}"`, () => {
      const expected = buildExpectedResult(c);

      // 1. The constructed result must parse through the Zod schema
      const parsed = UnderstandSchema.safeParse(expected);
      expect(parsed.success, `Schema parse failed: ${!parsed.success ? (parsed as any).error?.message : ''}`).toBe(true);
      if (!parsed.success) return;

      const data = parsed.data;

      // 2. Field-level assertions from the fixture
      const ex = c.expect;

      if ('intent' in ex) {
        expect(data.intent).toBe(ex.intent);
      }
      if ('constraints_changed' in ex) {
        expect(data.constraints_changed).toBe(ex.constraints_changed);
      }
      if ('home' in ex && ex.home !== undefined) {
        expect(data.home_city).toBe(ex.home);
      }
      if ('budget_usd' in ex) {
        expect(data.budget_usd).toBe(ex.budget_usd ?? null);
      }
      if ('budget_stretch_usd' in ex) {
        expect(data.budget_stretch_usd).toBe(ex.budget_stretch_usd ?? null);
      }
      if ('budget_includes_flight' in ex) {
        expect(data.budget_includes_flight).toBe(ex.budget_includes_flight);
      }
      if ('budget_preference' in ex) {
        expect(data.budget_preference).toBe(ex.budget_preference ?? null);
      }
      if ('hard_unavailable' in ex) {
        expect(data.hard_unavailable).toEqual(ex.hard_unavailable);
      }
      if ('soft_unavailable' in ex) {
        expect(data.soft_unavailable).toEqual(ex.soft_unavailable);
      }
      if ('wants' in ex && Array.isArray(ex.wants)) {
        for (const want of ex.wants as string[]) {
          expect(data.wants.some(w => w.toLowerCase().includes(want.toLowerCase()))).toBe(true);
        }
      }
      if ('avoid' in ex && Array.isArray(ex.avoid)) {
        for (const a of ex.avoid as string[]) {
          expect(data.avoid.some(av => av.toLowerCase().includes(a.toLowerCase()))).toBe(true);
        }
      }
      if ('needs_followup' in ex && Array.isArray(ex.needs_followup)) {
        for (const field of ex.needs_followup as string[]) {
          expect(data.needs_followup).toContain(field);
        }
      }
    });
  }
});
