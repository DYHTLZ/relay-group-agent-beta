# Relay Group Agent — AI Builders Challenge Spec

Nov 15, 2026 · @D1vinity

## Overview

We will rebuild Relay's group trip agent from scratch with IBM Bob, as a Discord bot, and submit it to the Wildcard Challenge by December 10, 5:00 PM ET.

The agent takes the organiser out of the middle of a group trip. It asks each traveller privately for their real constraints, finds what works for everyone, offers two or three options with honest trade-offs, runs the vote, and hands off a mock booking quote.

This is a new codebase in a new public repo. The existing Relay bot (iMessage, Photon, built in October) is a design reference only: no code is copied, and the project page says plainly what existed before the challenge. Every line of the new build goes through Bob, and we keep a log of how.

**Why Discord:** the challenge community already runs on Discord, so judges and mentors can join a demo server in one click. A bot can post in a shared trip channel, take button presses privately and DM each member, which shows the private-input, shared-outcome idea clearly, with no Mac or iMessage bridge needed.

## Scope

The prototype covers planning through the vote; booking is a mock quote. Anything that doesn't show up in the 3-minute demo waits.

| In for Dec 10 | Out (say so as next steps) |
| --- | --- |
| Start a trip in a Discord channel, join with a button | iMessage, WhatsApp |
| Private DM intake: home city, dates, budget, wants | Real booking and payment |
| Constraint extraction from free text | Live flight and hotel APIs |
| Date window and budget fit for the whole group | Loyalty accounts, traveller ID details |
| 2–3 options with trade-offs and a per-person budget line | Rebooking after cancellations |
| Voting by reply, deadline, private nudges | Multi-trip memory across trips |
| Group summary that never reveals whose constraint it was | Payments, refunds, the Monitor stage |
| Mock "book it" quote |  |
| Seed data for two destinations |  |

## User flow

The trip channel only ever sees shared outcomes; everything personal happens in one-to-one DMs with the bot.

1. **Organiser starts the trip.** In the friends' Discord server (or our demo server), the organiser runs `/newtrip` with a destination and rough dates. The bot posts a trip card with a 4-letter code and a **Join trip** button.
2. **Everyone joins.** Pressing the button adds the member and the bot opens a DM. A bot can DM anyone who shares a server with it unless they've turned off DMs from server members; if the DM fails, the bot replies with an ephemeral message (visible only to them) asking them to allow DMs.
3. **Private intake.** In the DM, the bot asks a few short questions in plain language: where they fly from, dates that don't work, a real budget, what they want to do. People answer however they like ("could leave the 20th but would rather not").
4. **Progress in the channel.** The trip card updates with counts only: "4 of 5 have answered." The bot nudges stragglers by DM, never in front of everyone.
5. **Options.** When everyone has answered, or at the organiser's deadline, the bot posts 2–3 options in the trip channel: area, hotel, rough total, and the trade-off named without naming people. Each person also gets a DM with what each option means for their own budget.
6. **Vote.** People press option button 1, 2 or 3 under the post, or reply with the number in their DM. A press gets an ephemeral confirmation, so individual votes stay private; the channel sees only the tally. The vote closes on a majority, when all have voted, or at the deadline; ties go to the organiser.
7. **Mock booking.** After the decision, a **Book it** button returns a mock quote by DM: flight, hotel nights, total, and a clearly fake "pay" button. This marks where Relay's human booking step plugs in.

## Architecture and stack

One Node service runs everything; the AI layer is the only part that talks to a model, and plain code makes every decision.

&#91;embedded content: architecture · Discord, bot service, AI layer, plain code\]

Discord events enter through the handlers, the state machine moves each trip forward, and the AI layer only turns messages into structured data and data back into messages.

| Layer | Choice | Why |
| --- | --- | --- |
| Language | TypeScript on Node 22 | Same as the team already knows |
| Chat | Discord via discord.js | Channels, buttons, DMs; judges are already there |
| Validation | Zod | Every AI output is checked before use |
| Storage | SQLite (better-sqlite3) | One file, safe writes, no server |
| AI | IBM Granite via Ollama (local) | IBM technology; swappable behind `LLM` |
| Tests | Vitest | Fast, runs in CI on every push |
| Hosting | A computer left on running Ollama and the bot, or a container host plus hosted Granite | The bot must stay up for judges |

## AI layer vs deterministic code

The model interprets and explains; plain code does every calculation and every decision. That keeps the demo reliable and gives judges a clear story about why the AI is core, not an add-on.

| Job | Done by | Notes |
| --- | --- | --- |
| Read a DM into intent + constraints | AI (`understand`) | Returns JSON validated by a Zod schema; one retry on bad output; marks each constraint hard or soft |
| Merge new answers into what's known | Code | Never let the model drop a field it didn't mention |
| Find dates that work for everyone | Code | Intersect hard date windows; rank by soft-preference conflicts |
| Filter and score options from seed data | Code | Budget fit per person, group size, area tags |
| Pick 2–3 options and name trade-offs | AI (`propose`) | Gets only the scored shortlist plus anonymised constraints |
| Per-person budget line | Code | "Option 2 keeps you $90 under your budget" |
| Write every reply | AI (`speak`) | Short, friendly, no promises the code didn't make |
| Parse a vote, `book it`, deadline | Code first, AI fallback | Regex for `1`/`2`/`3`; AI only for "the cheap one" |
| Close the vote, nudge, tie-break | Code | Timers in the scheduler |

**Model provider:** IBM's open Granite model for all three AI jobs, run locally with Ollama during development (IBM Cloud card verification failed, so watsonx is on hold). Calls go through a small `LLM` interface with an Ollama implementation; a watsonx or hosted-Granite implementation can be added later without touching anything else. Use Ollama's JSON-schema output so replies match the Zod schema. Decide by December 7 how the bot runs during judging: a computer left on with Ollama, or a hosted Granite API. In M2, test the understand step on the 10 messy sample replies first; if Granite's JSON fails Zod often, shrink the schema or split it into two smaller calls before adding features.

**Guardrail:** `speak` gets a list of facts it may state. If a number or date isn't in that list, it doesn't go in the message.

## Data model

Six SQLite tables hold all state; travel data is two static JSON files. SQLite replaces the old single JSON file, so a crash mid-write can't lose trips.

| Table | Key fields |
| --- | --- |
| `trips` | id, code, guild\_id, channel\_id, organiser\_id, destination, rough\_dates, deadline, status (`intake` → `options` → `voting` → `decided`) |
| `members` | trip\_id, discord\_user\_id, first\_name, joined\_at, intake\_done |
| `constraints` | member\_id, home\_city, hard\_dates, soft\_dates, budget\_usd, wants, raw\_notes |
| `options` | trip\_id, rank, area, hotel\_id, nightly\_usd, est\_total\_usd, tradeoff\_text |
| `votes` | trip\_id, member\_id, option\_rank, voted\_at |
| `messages` | member\_id, direction, text, at (last 20 per person, for AI context) |

**Seed data:** `data/hotels.json` and `data/flights.json` for two destinations (for example Tokyo and Los Angeles), 8–12 hotels each across price bands and areas, plus rough round-trip fares from 6–8 home cities. Mark it as sample data in the demo.

## Privacy rules

Private inputs, one shared outcome: this is the feature, so it gets tests, not just prompts.

- **Group messages never name whose constraint drove a choice.** "Leaving the 20th would save about $110 each but fits one person worse" is fine; "Jordan can't do the 20th" is not.
- **Budgets never appear in the group.** Per-person budget lines go by DM only.
- **The `propose` and group-facing `speak` prompts never receive names next to constraints.** Code passes anonymised constraints, so the model can't leak what it never saw.
- **A test checks every group message** against each member's name and budget figure before sending; a match blocks the send and logs it.
- **No real personal data in the repo.** Demo travellers are made-up people; `.env` and the database file are gitignored; no secrets go into Bob's context.
- **`/forgetme` in a DM** deletes that person's constraints and messages.

## Build plan with IBM Bob

Five milestones, finishing on December 9 to leave a day of buffer. Each milestone starts with a prompt to Bob; paste this spec into Bob's context first so it knows the whole picture. Don't give Bob the old Relay repo or any `.env` file.

**Schedule (revised November 27):** 12 days remain. Start from the starter kit: `data/`, `test/fixtures/` and `docs/bob-log.md` are ready; commit them first and note in the log that they were prepared with Claude. If you fall behind, cut in this order: the Los Angeles data, `/forgetme`, then the Book it mock. Never cut the live vote.

**Keep a Bob log from day one** (`docs/bob-log.md`): date, the prompt, what Bob produced, what you changed, and a screenshot of key moments. It becomes the "how we used IBM Bob" part of the project page and the video.

### M0 · Nov 28 · Setup

- [ ] Every team member finishes the SkillsBuild course and saves the certificate
- [ ] Start the IBM Bob trials; create a new public repo
- [ ] Create the Discord application and bot in the Developer Portal and a demo server; install Ollama and pull a Granite model
- [ ] Confirm the team list (5 people maximum) and post the prior-work question in the challenge Discord

```text
Read the attached spec for the Relay group agent. Before writing code, propose:
(1) a folder structure for a TypeScript Node 22 project using discord.js, better-sqlite3 and Zod;
(2) the module boundaries (bot handlers, trip state machine, scheduler, AI layer, scoring);
(3) a test setup with Vitest. List open questions you'd want answered first.
```

### M1 · Nov 29–Dec 1 · Bot skeleton

```text
Implement the trip skeleton with discord.js: a /newtrip slash command (registered per guild
for fast iteration) creates a trip with a unique 4-letter code and posts a trip card with a
"Join trip" button. Pressing it adds the user as a member, opens a DM and starts a fixed intake:
home city, dates that don't work, budget in USD, what they want to do. If the DM fails, reply
with an ephemeral message asking them to allow DMs from server members. Read free text only from
DMs and interactions so we don't need the privileged Message Content intent. Store everything in
SQLite per the data model. Edit the trip card to show "N of M have answered" after each intake.
Add tests for code generation and joining.
```

### M2 · Dec 2–3 · Understanding constraints

```text
Add an LLM interface with an Ollama implementation (Granite model, JSON-schema output; URL and model name from .env). Build understand(message, knownConstraints)
that returns intent and merged constraints as JSON validated by a Zod schema, retrying once on
invalid output. Constraints mark each date rule as hard or soft. Then write pure functions:
commonDateWindows(members) and budgetFit(option, member). Write table-driven tests for 10 messy
real-style replies and for date edge cases (no overlap, one flexible person, overnight flights).
```

### M3 · Dec 4–6 · Options, voting, privacy

```text
Load data/hotels.json and data/flights.json. Score hotels for the group (budget fit per member,
area tags vs wants) and pass the top 5, with anonymised constraints only, to propose(), which
returns 2-3 options with a trade-off sentence each. Post options to the trip channel with buttons 1-3; DM each member
their own budget line. Take votes from button presses (ephemeral confirmation) or DM replies, close on majority / all voted / deadline, organiser
breaks ties. Nudge non-voters by DM. Add a pre-send check that blocks any channel message containing
a member's name or budget figure, with tests.
```

### M4 · Dec 7–8 · Booking mock, polish, deploy

```text
Add "book it" in DMs: reply with a mock quote (flight, nights, total) and a clearly labelled demo
pay button. Add /status and /forgetme. Review the whole codebase for error handling, timeouts on
LLM calls, and messages that could confuse a first-time user. Write a Dockerfile and deploy notes
for an always-on host. Write a seed script that creates a demo trip with five fake travellers.
```

### M5 · Dec 8–9 · Submission

- [ ] Record the video with the demo script below; upload and test the public link
- [ ] Slides, project page, all certificates, team list
- [ ] Submit by December 9; the hard deadline is December 10, 5:00 PM ET

## Demo script and submission checklist

The video follows the challenge's suggested timing and uses one screen recording with the Discord trip channel and one traveller's DM side by side.

| Time | What's said | What's on screen |
| --- | --- | --- |
| 0:00–0:30 | Project name, team, schools, Wildcard Challenge | Title slide |
| 0:30–1:00 | The organiser problem: five people, twenty messages, one stale spreadsheet | A messy group chat screenshot |
| 1:00–1:45 | What we built; what the AI does vs. what code does; how Bob built it | Architecture diagram, Bob log excerpts |
| 1:45–2:30 | Live run: `/newtrip`, a private answer, options in the group, a DM budget line, the vote closing | Trip channel and a DM side by side |
| 2:30–3:00 | Impact, honest note that it builds on our startup Relay, next steps (booking, iMessage, Monitor) | Closing slide |

- [ ] Prototype runs on an always-on host and a judge can join the demo server from an invite link on the project page
- [ ] Project page: problem statement; AI and technical approach, including Bob usage; what existed before the challenge
- [ ] Public video link tested in a private browser window
- [ ] Slides uploaded or publicly linked
- [ ] All team members added, each with their SkillsBuild certificate
- [ ] Public repo has a README and no secrets (scan for keys before publishing)
