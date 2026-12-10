# Relay: group trip planning in Discord

Relay takes the organiser out of the middle of a group trip. It asks each traveller **privately**
for their real constraints (home city, budget, dates they can't do), finds what works for everyone,
offers 2–3 options with honest trade-offs, runs the vote, and hands back a mock booking quote.
The group only ever sees shared outcomes, never who said what.

Built for the IBM AI Builders Challenge (Wildcard). Runs on Railway using the Claude API; it can also run IBM Granite locally through Ollama.

## Try it

1. Join the demo server: **[invite link: add before submitting]**
2. In `#trip-planning`, run **`/demo`** and start typing a destination (40 cities: world capitals and big US cities). Four sample travellers have
   already answered.
3. Press **Join trip**, answer the bot in your DMs (for example: *"flying from chicago, around
   1500, can't do christmas eve"*).
4. When you finish, options are posted with the dates that work for everyone. The sample
   travellers split their votes, so **your vote decides**. Press **Book it** for your quote.
5. `/endtrip` deletes the trip and everyone's answers.

| Command | What it does |
| --- | --- |
| `/newtrip` | Start a real trip: destination, rough dates, optional deadline |
| `/demo` | Same, with four sample travellers so one person can try everything |
| `/status` | Progress for this channel's trip |
| `/advance` | Organiser: move on without waiting for everyone |
| `/forgetme` | Delete your answers and leave the trip |
| `/endtrip` | Organiser: end the trip and delete all answers |

## How the AI is used

The AI reads and writes language; plain code makes every calculation and decision.

| Step | Done by |
| --- | --- |
| Read a traveller's message into structured constraints | **IBM Granite** (JSON schema enforced, then validated with Zod) |
| Flag impossible days, past dates, unrealistic budgets, contradictions | **AI first**, then **code double-checks** (code decides what is saved) |
| Turn city names into airports, work out date ranges ("back by the 28th") | Code |
| Merge answers, decide the next question | Code |
| Find dates nobody is blocked on, score hotels against budgets and wants | Code |
| Choose 2–3 options and write honest trade-offs | **IBM Granite** (only sees anonymised constraints) |
| Count votes, close the vote, break ties | Code |

If Granite is unavailable or can't read a message, the bot switches to step-by-step menus, so
nobody gets stuck. Accuracy on our 10 messy test messages: **42/48 field checks** for Granite
alone; date arithmetic was then moved into code (see `docs/bob-log.md`).

**Privacy:** every message the bot posts in a channel is checked against every member's names and
budget figures before sending. A match blocks the message. Budgets and individual votes only ever
go by DM.

## Run it yourself

Requirements: Node.js 22 or newer, a Discord bot (token, application ID, server ID), and either
a Claude API key or [Ollama](https://ollama.com) with a Granite model.

```bash
npm install
cp .env.example .env        # fill in the Discord values and ANTHROPIC_API_KEY
npm run dev                 # development, restarts on file changes
```

### Deploy on Railway

1. New Project → Deploy from GitHub repo → pick this repo. Railway builds the `Dockerfile`.
2. Variables: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, `ANTHROPIC_API_KEY`,
   and `DATABASE_PATH=/data/relay.db`.
3. Add a Volume mounted at `/data`, so trips survive redeploys.
4. The bot needs no public URL. Logs should show `Claude API ready` and `Logged in as …`.

| Script | Purpose |
| --- | --- |
| `npm test` | Unit tests (no Discord or Ollama needed) |
| `npm run eval` | Runs the 10 test messages through the real Granite model and scores each field |
| `npm run build` then `npm start` | Production build |
| `start-bot.bat` | Windows: builds, then keeps the bot running and restarts it if it stops |

## Project layout

```
src/bot/        Discord commands, buttons, menus, DMs
src/trip/       tripService (the one orchestrator), intake logic, privacy guard, state machine
src/ai/         Granite via Ollama: prompts, JSON schemas, validation, date rules
src/scoring/    dates and budgets (pure functions)
src/data/       place names -> codes
src/db/         SQLite schema and queries
data/           sample hotels and flight prices for 40 destinations (fictional, for the demo)
docs/           spec and development log
```

## How it was built

Relay is our team's startup idea; an earlier iMessage prototype existed before the challenge.
This repository was started fresh during the challenge. The first part was built with **IBM Bob**;
after our Bob trial credits ran out, development continued with **Claude**. Every step, and which
tool did it, is recorded in [`docs/bob-log.md`](docs/bob-log.md).

Hotel names and prices are fictional sample data. "Book it" produces a demo quote; nothing is
booked or charged.
