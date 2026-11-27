# IBM Bob development log

This log records how IBM Bob was used to build the Relay group agent for the AI Builders Challenge (Wildcard).
It feeds the "AI & Technical Approach" section of the project page and the video.

## Disclosure
- Relay is our team's startup. A separate iMessage prototype existed before the challenge opened on November 2, 2026; none of its code is used here.
- This repository was started fresh on 2026.11.27 and built with IBM Bob as the primary development tool.
- The spec, sample data (`data/`) and test fixtures (`test/fixtures/`) were prepared with help from Claude before coding began. All application code was produced through IBM Bob.

## Entries

### 2026-11-27 · M0 · Project plan and open questions
- **Prompt to Bob:** Gave Bob docs/spec.md and the M0 prompt: propose a folder structure,
  module boundaries and test setup for a TypeScript + discord.js + better-sqlite3 + Zod project,
  plus open questions before writing code.
- **What Bob produced:** A proposed folder structure and module split (bot handlers, trip state
  machine, scheduler, AI layer, scoring), a Vitest setup, and 12 open questions covering Discord
  intents, deadlines, AI fallback, budget scoring and privacy checks.
- **What we changed and why:** Answered all 12 questions (with planning help from Claude).
  Key decisions: no Message Content intent, a button-based fallback if the AI is down,
  budget as a soft penalty rather than a hard filter, and a stricter privacy name check.
- **Screenshot:** `docs/img/2026-11-27-m0-plan.png`
- **Notes:** Bob's questions caught gaps in the spec, like what happens if a member never enables DMs.

### 2026-11-27 · M1 · Bob began scaffolding the project
- **Prompt to Bob:** None new. After the M0 plan, Bob checked the existing repo (data/,
  test/fixtures/) and started scaffolding on its own: DB layer and six query modules,
  AI layer (schemas, prompts, LLM interface, Ollama implementation) and scoring functions.
- **What Bob produced:** About 23 files from an 11-step task list, following its proposed
  structure (bot/, trip/, scoring/, ai/, scheduler/, db/).
- **What we changed and why:** Bob moved from planning to building before our answers to its
  12 open questions were in, so we paused it to apply them (see next entry).
- **Screenshot:** `docs/img/2026-11-27-m1-scaffold.png`
- **Notes:** Bob read our existing seed data and fixtures before writing code, which kept it
  consistent with the spec.

### 2026-11-27 · M1 · Design review and corrections
- **Prompt to Bob:** Sent our answers to its 12 open questions, plus five corrections: build
  /newtrip -> Join -> DM intake end-to-end before AI and scoring; store deadlines in SQLite and
  re-schedule on startup; apply the privacy guard to every bot output (sends, card edits,
  interaction replies, embeds); use the existing intake-replies.json fixtures; add an
  "npm run eval" script that tests the 10 cases against real Granite.
- **What Bob produced:** Now I have a complete picture. Let me plan carefully and execute all 5 changes:
- **What we changed and why:** Reviewing the plan surfaced four gaps: in-memory timers would
  lose deadlines on restart, the privacy guard only covered channel.send(), AI tests only used
  mocked model output, and too much was being built at once to debug safely.
- **Screenshot:** `docs/img/2026-11-27-m1-review.png`
- **Notes:** Design review done with planning help from Claude; all code changes made by Bob.