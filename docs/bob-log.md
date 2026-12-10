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
---

## From here on: built with Claude

Our IBM Bob trial credits ran out on 2026-11-27, partway through M1. Everything above this line
was built with IBM Bob. From this point, development continues with Claude (Anthropic), and each
entry below says so.

### 2026-11-27 · M1 · Live-test bug fixes (Claude)
- **Tool:** Claude
- **Problem found in live testing:** In a DM, "Chicago" fell back to the step-by-step menu, and
  choosing a city then showed "didn't respond in time".
- **Causes:** (1) The bot had no handler for select menus at all, so Discord timed out on every
  menu choice. (2) The AI fallback was likely triggered by the Ollama settings: the code read
  OLLAMA_BASE_URL while our .env used OLLAMA_URL, and .env.example put "# optional" on the same
  line as values, which can end up inside the model name.
- **What changed:**
  - New `src/bot/interactions/fallbackSelect.ts`, routed in `src/index.ts`; it acknowledges
    within Discord's 3-second limit before doing any work.
  - Step-by-step intake now runs city menu → budget menu → dates text, and finishes without the
    AI if needed, so nobody gets stuck. Menus can only be used by the member they were sent to.
  - Ollama: accepts OLLAMA_URL or OLLAMA_BASE_URL, ignores inline comments, and at startup checks
    that Ollama is running and the model is installed, printing exactly how to fix it if not.
  - "Typing…" indicator while the AI reads a DM.
  - `.env.example` rewritten with comments on their own lines; `.gitignore` now excludes the
    SQLite side files (`*.db-shm`, `*.db-wal`).
  - New tests in `test/bot/fallback.test.ts`, including one that fails if any button or menu the
    bot creates has no handler. 99 tests passing.

### 2026-11-27 · M3 · Vote buttons rejected every vote (Claude)
- **Tool:** Claude
- **Problem found in live testing:** Options posted in the channel, but pressing Option 1 or 2
  replied "This vote is no longer open."
- **Cause:** After posting options, the trip stayed in the `options` stage. Only the organiser's
  `/advance` command moved it to `voting`, and no vote deadline was ever scheduled.
- **What changed:**
  - Posting options now opens the vote straight away, with a 24-hour deadline saved in the
    database so it survives restarts.
  - If posting fails, the trip stays in `options`; `/advance` re-posts the options, then opens
    the vote.
  - Up to 3 options instead of 2; the destination shows by name ("Los Angeles", not "LAX"); when
    the AI can't write trade-offs, the plain text compares price and tags instead of repeating
    the total.
  - New tests in `test/trip/voting.test.ts`. 102 tests passing.

### 2026-11-28 · M2 · Making the AI actually understand messages (Claude)
- **Tool:** Claude
- **Problem found in live testing:** Every DM fell back to the step-by-step menus, even simple
  answers like "Chicago", and option descriptions were never written by the AI. Separately,
  `/newtrip` rejected destinations typed as names ("Tokyo").
- **Cause:** The instructions sent to Granite asked for "constraints as JSON" but never listed
  the fields or their format. Granite invented its own field names, validation rejected them,
  and every message fell back. The option and message steps had the same gap. `/newtrip` only
  accepted codes like TYO.
- **What changed:**
  - The instructions now spell out every field with an example answer, plus the trip's dates,
    today's date (so "the 19th" gets the right year) and the list of known home airports.
  - Ollama is sent the exact JSON shape as its `format`, so the model is held to it while
    writing (falls back to plain JSON mode on older Ollama versions).
  - Near-miss answers are tidied before checking ("$1,500" → 1500, a single date → a range).
  - Plain code (`src/data/places.ts`) turns city names into airport codes ("Chicago" → ORD,
    "champaign but ORD" → ORD). A city with no flight data gets the airport menu.
  - Plain code (`src/trip/intake.ts`) now merges each answer with what's already known and
    decides the next question: city, then budget, then one optional question about dates and
    preferences, then done. The model can no longer erase something said earlier.
  - Option descriptions only accept hotels that were actually offered.
  - `/newtrip` shows a destination list to pick from, and also accepts names.
  - `npm run eval` passes the same trip context as the bot and reports seconds per message.
  - New tests: `test/ai/understanding.test.ts`, `test/bot/conversation.test.ts`.
    116 tests passing.
- **Still to do:** run `npm run eval` against real Granite on the team's machine and record the
  score here.

### 2026-11-28 · M2 · First real Granite eval, and date fixes (Claude)
- **Tool:** Claude (eval run by the team on Granite 3.3 8B via Ollama)
- **Result:** 42 of 48 field checks passed (88%), averaging 3.3 seconds per message. Before the
  format fix, every message failed.
- **The 6 misses:** date arithmetic ("can't do anything before the 19th", "back by the 28th",
  "I CAN do the 19th now"), one soft preference ("could leave the 20th but would rather not"),
  and the model not flagging a missing budget.
- **What changed:** Following the spec's rule that the AI reads and code calculates:
  - New `src/ai/dateRules.ts` works out the trip's real date range from the organiser's text
    ("Dec 18–31", "Dec 28 - Jan 3") and corrects the boundary day for common phrasings:
    before / after / back by / "I can do the Nth now" / "would rather not".
  - Granite is also given the exact trip dates in ISO form.
  - Which answers are still missing is now decided by code, not the model.
  - New tests feed Granite's actual wrong answers through the fixes, plus 8 phrasings that were
    not in the eval, to check the rules aren't only fitted to those 10 messages. 130 tests passing.
- **Next:** re-run `npm run eval` and record the new score.

### 2026-11-28 · M3 · Dates for everyone, live vote count, vote reminders (Claude)
- **Tool:** Claude
- **Gaps found reviewing M3 against the spec:** the date-window code existed but was never
  used (every trip assumed 5 nights and showed no dates); the channel showed no vote count
  until the vote closed; only intake had reminders.
- **What changed:**
  - Options now show **dates that work for everyone**: code takes the organiser's date range
    and every member's blocked days, picks the longest stretch nobody is blocked (up to 7
    nights), and avoids "rather not" days where possible. Prices use those nights. If no
    dates work for everyone, the post says so without naming anyone.
  - Only members who finished intake are used for planning (per spec).
  - The trip card shows the live count ("2 of 5 voted"), then "Decided", and hides the Join
    button after intake. Individual votes stay private.
  - One reminder DM to non-voters halfway through the vote, saved so it survives restarts
    (skipped if the bot was off at that moment, rather than sent late).
  - New tests in `test/trip/dates-and-votes.test.ts`. 138 tests passing.

### 2026-11-28 · M4 · Solo demo, cleanup, production start, README (Claude)
- **Tool:** Claude
- **Why:** The team can't easily test with several people, and the video needs a full run.
- **What changed:**
  - **`/demo`**: a trip with four sample travellers (Maya, Leo, Priya, Sam) who have already
    answered, with varied home cities, budgets and blocked dates. One person joins as the fifth,
    answers in DMs, and gets the full flow. The sample travellers vote 1, 2, 1, 2, so the real
    person's vote decides. They never receive DMs.
  - **`/endtrip`**: organiser ends the trip; the card shows it ended and every member's answers
    are deleted.
  - **One active trip per channel.**
  - **Bugs fixed:**
    - `/status`, `/advance` and `/forgetme` acted on the *oldest* trip in a channel; they now
      use the newest.
    - The mock quote always used Option 1; it now uses the winning option, and shows the dates.
    - `npm start` (the production build) crashed at startup because the database schema file
      wasn't copied; the build now copies it.
  - The chosen trip dates are saved (existing databases are upgraded automatically).
  - `/forgetme` now re-checks whether everyone remaining has answered or voted.
  - **Hosting decision:** run on a team computer that stays on, with Ollama, using
    `start-bot.bat` (builds once, restarts the bot if it stops).
  - **README** rewritten for judges: how to try it, how the AI is used, how to run it.
  - New tests in `test/trip/demo-and-endtrip.test.ts`, including a full solo demo run.
    143 tests passing.

### 2026-12-09 · Hosting · Claude API and Railway (Claude)
- **Tool:** Claude
- **Why:** Running Ollama on a team laptop through judging (Dec 11–18) was fragile. The bot now
  runs in the cloud on Railway and uses the Claude API for the AI steps.
- **What changed:**
  - New `src/ai/claude.ts`: the same three AI jobs (read a message, write option trade-offs,
    write a message) through the Claude API. Each call forces one tool whose input schema is the
    exact answer format, so replies are always structured.
  - All the existing checks still run on every answer, whichever provider: validation, airport
    codes, the date rules and missing-answer logic (moved to `src/ai/postprocess.ts`).
  - `src/ai/index.ts` picks the provider: Claude when `ANTHROPIC_API_KEY` is set, Ollama with
    `LLM_PROVIDER=ollama`. Default model `claude-haiku-5-5`, changeable with `CLAUDE_MODEL`.
  - `DATABASE_PATH` lets the SQLite file live on a Railway volume; `npm start` no longer needs a
    `.env` file; `Dockerfile` and `railway.json` added; `npm run eval` uses whichever provider is
    configured.
  - New tests in `test/ai/claude.test.ts`. 147 tests passing.

### 2026-12-09 · Data · 40 destinations (Claude)
- **Tool:** Claude
- **What changed:**
  - Destinations grew from 2 to 40: the capitals of the 30 largest economies (IMF 2026 nominal
    GDP ranking) and the 10 most populous US cities (Census Bureau, July 2025 estimates).
  - Each new destination has six fictional sample stays in real neighbourhoods (hostel bed to
    group house, priced by a rough cost-of-living factor) and estimated round-trip fares from
    every home airport, worked out from great-circle distance. All clearly labelled as sample data.
  - Home airports grew from 8 to 15 (added Houston, Phoenix, Philadelphia, San Antonio, San Diego,
    Dallas–Fort Worth, Washington); flying "home" costs $0.
  - Discord allows at most 25 choices in a slash-command list, so `/newtrip` and `/demo` now
    suggest destinations as you type (names, aliases like "dc" or "cdmx", or codes).
  - New tests, including a full solo `/demo` run in every one of the 40 destinations.
    194 tests passing.

### 2026-12-09 · Fix · Silent bot in channels (Claude)
- **Tool:** Claude
- **Problem found in testing:** typing an answer in the trip channel got no reply.
- **Cause:** by design the bot only reads DMs (it doesn't use Discord's privileged Message Content
  intent), so channel messages never reached it and it stayed silent.
- **What changed:** if someone @mentions the bot in a channel, it now replies that answers are
  private and go by DM, and how to join. Everything else in channels is still ignored.

### 2026-12-09 · Fix · Answers ignored when the AI call fails (Claude)
- **Tool:** Claude
- **Problem found in live testing:** "I'll fly from chicago, budget 4000-5000…" got "I had trouble
  reading that" and the city menu, meaning the AI call returned nothing.
- **What changed:** when the AI is unavailable, a plain-code reader (`src/ai/quickRead.ts`) now
  picks out a known home city, a budget (including ranges like 4000-5000 and "1.5k") and common
  wishes, so clear answers still go through. Menus only appear when nothing can be read.
  The AI failure itself is logged with its exact cause. 197 tests passing.

### 2026-12-09 · Fix · Claude API rejected every call (Claude)
- **Tool:** Claude
- **Problem found in live testing (Railway logs):** every AI call failed with
  `400 tool_choice: type "tool" and "any" are not supported for this model`, so every DM fell
  back to the menus.
- **Cause:** the Claude provider forced a specific tool to get structured answers; this model
  doesn't allow forcing a tool.
- **What changed:** the tool is now offered with `tool_choice: auto` and the system prompt says to
  call it; if the model answers in text instead, the JSON is read from the text. All answers are
  still validated. Also replaced Discord's deprecated `ephemeral: true` option with
  `flags: MessageFlags.Ephemeral` (the warning in the logs). 198 tests passing.

### 2026-12-09 · Feature · Impossible dates and budgets (Claude)
- **Tool:** Claude
- **Why:** the bot accepted answers that can't be booked, like "Dec 34".
- **What changed (plain code, `src/trip/validate.ts`):**
  - **Days that don't exist** ("Dec 34", "Feb 30" outside a leap year, "12/34", "the 32nd",
    "Dec 18–34"): the bot keeps the rest of the message (city, budget), saves none of its dates,
    and asks which day was meant. This also stops the AI from quietly "correcting" Dec 34 to
    another day. Impossible ISO dates are dropped during parsing too.
  - **Past dates, and dates outside the trip**, are left out with a short explanation.
  - **`/newtrip` dates** are checked: impossible days, dates in the past, an end before the
    start, or a range over 90 days are rejected with an example of the right format.
  - **Budgets:** under $50 or over $100,000, or a stretch amount below the budget, isn't saved
    and is asked again. A budget below the cheapest possible 3-night trip from the traveller's
    city (cheapest stay plus round-trip fare) is saved, with a private warning giving that amount.
  - New tests in `test/trip/validate.test.ts`. 210 tests passing.

### 2026-12-09 · Feature · AI check first, code double check (Claude)
- **Tool:** Claude
- **What changed:**
  - The AI now checks every traveller message itself and returns an `issues` list with each
    answer: impossible days, past dates, dates outside the trip, unrealistic budgets (it's given
    the destination's cheapest stay and the fare from each home airport), contradictions, and
    anything it couldn't read confidently. Each issue comes with a friendly question to ask.
  - Code then double-checks (`reconcileIssues` in `src/trip/validate.ts`), and code always
    decides what is saved:
    - both flag the same problem → code's message, with exact figures, is shown;
    - past and out-of-trip dates are pure arithmetic → an AI flag code can't confirm is dropped;
    - an AI budget concern is shown only if code agrees the budget is tight;
    - impossible days, contradictions and unclear answers the AI spots are shown, since code may
      not recognise every phrasing (e.g. "the thirty-third of December"), and dates from that
      message aren't trusted;
    - code's own flags are always shown, including a new one: every day of the trip blocked.
  - Each disagreement between the two checks is logged (`[Check] … AI flagged / missed …`).
  - New tests in `test/trip/doublecheck.test.ts`. 221 tests passing.
