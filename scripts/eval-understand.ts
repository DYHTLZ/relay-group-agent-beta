/**
 * scripts/eval-understand.ts
 *
 * Runs all 10 intake-reply cases from test/fixtures/intake-replies.json
 * through the real Ollama model and prints pass/fail per field.
 *
 * Usage:
 *   npm run eval
 *
 * Requires Ollama running locally with the model from .env (or the default).
 * Set OLLAMA_BASE_URL and OLLAMA_MODEL in .env or as env vars.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { OllamaLLM, readEnv } from '../src/ai/ollama.js';
import { airportList } from '../src/data/places.js';
import type { UnderstandResult } from '../src/ai/schemas.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesPath = join(__dirname, '../test/fixtures/intake-replies.json');

type DateRange = [string, string];

interface FixtureCase {
  id: string;
  reply: string;
  prior?: Record<string, unknown>;
  expect: {
    home?: string;
    budget_usd?: number | null;
    budget_stretch_usd?: number | null;
    budget_includes_flight?: boolean;
    budget_preference?: string;
    hard_unavailable?: DateRange[];
    soft_unavailable?: DateRange[];
    wants?: string[];
    avoid?: string[];
    needs_followup?: string[];
    intent?: string;
    constraints_changed?: boolean;
    note?: string;
  };
}

const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8')) as {
  cases: FixtureCase[];
};

const OLLAMA_BASE_URL = (readEnv('OLLAMA_BASE_URL', 'OLLAMA_URL') ?? 'http://localhost:11434').replace(/\/+$/, '');
const OLLAMA_MODEL    = readEnv('OLLAMA_MODEL') ?? 'granite3.3:8b';
const LLM_TIMEOUT_MS  = Number(readEnv('LLM_TIMEOUT_MS') ?? 30_000);

const llm = new OllamaLLM(OLLAMA_BASE_URL, OLLAMA_MODEL, LLM_TIMEOUT_MS);

// ---------------------------------------------------------------------------
// Field checker
// ---------------------------------------------------------------------------

interface FieldResult {
  field:    string;
  expected: unknown;
  actual:   unknown;
  pass:     boolean;
}

function checkResult(result: UnderstandResult, ex: FixtureCase['expect']): FieldResult[] {
  const checks: FieldResult[] = [];

  function check(field: string, expected: unknown, actual: unknown): void {
    const pass = JSON.stringify(expected) === JSON.stringify(actual);
    checks.push({ field, expected, actual, pass });
  }

  if ('intent' in ex) check('intent', ex.intent, result.intent);
  if ('constraints_changed' in ex) check('constraints_changed', ex.constraints_changed, result.constraints_changed);
  if ('home' in ex) check('home_city', ex.home ?? null, result.home_city);
  if ('budget_usd' in ex) check('budget_usd', ex.budget_usd ?? null, result.budget_usd);
  if ('budget_stretch_usd' in ex) check('budget_stretch_usd', ex.budget_stretch_usd ?? null, result.budget_stretch_usd);
  if ('budget_includes_flight' in ex) check('budget_includes_flight', ex.budget_includes_flight, result.budget_includes_flight);
  if ('budget_preference' in ex) check('budget_preference', ex.budget_preference ?? null, result.budget_preference);
  if ('hard_unavailable' in ex) check('hard_unavailable', ex.hard_unavailable ?? [], result.hard_unavailable);
  if ('soft_unavailable' in ex) check('soft_unavailable', ex.soft_unavailable ?? [], result.soft_unavailable);
  if ('wants' in ex && Array.isArray(ex.wants)) {
    for (const want of ex.wants) {
      const matched = result.wants.some(w => w.toLowerCase().includes(want.toLowerCase()));
      checks.push({ field: `wants.includes("${want}")`, expected: true, actual: matched, pass: matched });
    }
  }
  if ('avoid' in ex && Array.isArray(ex.avoid)) {
    for (const a of ex.avoid) {
      const matched = result.avoid.some(av => av.toLowerCase().includes(a.toLowerCase()));
      checks.push({ field: `avoid.includes("${a}")`, expected: true, actual: matched, pass: matched });
    }
  }
  if ('needs_followup' in ex && Array.isArray(ex.needs_followup)) {
    for (const f of ex.needs_followup) {
      const matched = result.needs_followup.includes(f);
      checks.push({ field: `needs_followup.includes("${f}")`, expected: true, actual: matched, pass: matched });
    }
  }

  return checks;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const GREEN  = '\x1b[32m';
const RED    = '\x1b[31m';
const YELLOW = '\x1b[33m';
const RESET  = '\x1b[0m';
const BOLD   = '\x1b[1m';

let totalPass = 0;
let totalFail = 0;
let totalError = 0;

console.log(`\n${BOLD}eval-understand — ${OLLAMA_MODEL} @ ${OLLAMA_BASE_URL}${RESET}\n`);
console.log(`Running ${fixtures.cases.length} cases...\n`);
const started = Date.now();

for (const c of fixtures.cases) {
  const prior = c.prior
    ? {
        home_city:            (c.prior['home'] as string | null) ?? null,
        hard_unavailable:     (c.prior['hard_unavailable'] as DateRange[]) ?? [],
        soft_unavailable:     [],
        budget_usd:           (c.prior['budget_usd'] as number | null) ?? null,
        budget_stretch_usd:   null,
        budget_includes_flight: true,
        budget_preference:    null,
        wants:                [],
        avoid:                [],
        needs_followup:       [],
        raw_notes:            '',
        intent:               'answer' as const,
        constraints_changed:  true,
      }
    : null;

  process.stdout.write(`${BOLD}${c.id}${RESET} "${c.reply.slice(0, 70)}${c.reply.length > 70 ? '…' : ''}"\n`);

  let result: UnderstandResult | null = null;
  try {
    result = await llm.understand({
      userMessage:      c.reply,
      knownConstraints: prior,
      recentMessages:   [],
      // Same context the bot sends: the fixtures assume a Tokyo trip, Dec 18-31 2026
      context: {
        today:           '2026-11-27',
        tripDestination: 'Tokyo',
        tripDates:       'Dec 18–31, 2026',
        airports:        airportList(),
      },
    });
  } catch (err) {
    console.log(`  ${RED}ERROR${RESET} ${err}\n`);
    totalError++;
    continue;
  }

  if (!result) {
    console.log(`  ${RED}FAIL${RESET} — model returned null (Zod failed twice)\n`);
    totalFail++;
    continue;
  }

  const checks = checkResult(result, c.expect);
  let casePass = true;

  for (const ch of checks) {
    if (ch.pass) {
      console.log(`  ${GREEN}✓${RESET} ${ch.field}`);
      totalPass++;
    } else {
      console.log(`  ${RED}✗${RESET} ${ch.field}: expected ${JSON.stringify(ch.expected)}, got ${JSON.stringify(ch.actual)}`);
      totalFail++;
      casePass = false;
    }
  }

  if (c.expect.note) {
    console.log(`  ${YELLOW}note${RESET}: ${c.expect.note}`);
  }

  console.log('');
}

const total = totalPass + totalFail + totalError;
console.log(`${BOLD}Results: ${GREEN}${totalPass} passed${RESET} / ${RED}${totalFail} failed${RESET} / ${totalError} errors  (${total} field checks)${RESET}`);
console.log(`Average ${((Date.now() - started) / 1000 / fixtures.cases.length).toFixed(1)}s per message\n`);

process.exit(totalFail + totalError > 0 ? 1 : 0);
