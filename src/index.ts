/**
 * src/index.ts — entry point
 *
 * Loads env, initialises DB, creates the Discord client, registers commands,
 * wires all event handlers, then logs in.
 */

import { REST, Routes, Events, type Interaction, type Message, MessageFlags } from 'discord.js';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

import { initDb } from './db/database.js';
import { getTripsNeedingSchedule } from './db/queries/trips.js';
import { createClient } from './bot/client.js';
import { TripServiceImpl, VOTE_WINDOW_MS } from './trip/tripService.js';
import { Scheduler } from './scheduler/scheduler.js';
import { createLLM } from './ai/index.js';

import * as newtripCmd  from './bot/commands/newtrip.js';
import * as statusCmd   from './bot/commands/status.js';
import * as forgetmeCmd from './bot/commands/forgetme.js';
import * as advanceCmd  from './bot/commands/advance.js';
import * as demoCmd     from './bot/commands/demo.js';
import * as endtripCmd  from './bot/commands/endtrip.js';

import { handleJoinTrip,  CUSTOM_ID_PREFIX as JOIN_PREFIX  } from './bot/interactions/joinTrip.js';
import { handleCastVote,  CUSTOM_ID_PREFIX as VOTE_PREFIX  } from './bot/interactions/castVote.js';
import { handleBookIt,    CUSTOM_ID_PREFIX as BOOK_PREFIX  } from './bot/interactions/bookIt.js';
import { handleFallbackSelect, CUSTOM_ID_PREFIX as FALLBACK_PREFIX } from './bot/interactions/fallbackSelect.js';
import { handleDmMessage } from './bot/dm/intake.js';

// ---------------------------------------------------------------------------
// Env validation — derive required names from .env.example, never log values
// ---------------------------------------------------------------------------

function checkEnv(): void {
  // Resolve .env.example from project root (cwd), not relative to the compiled
  // file location, so this works both with tsx (src/) and node (dist/).
  const examplePath = join(process.cwd(), '.env.example');

  let exampleContent: string;
  try {
    exampleContent = readFileSync(examplePath, 'utf8');
  } catch {
    // .env.example not readable — fall through to hard-coded minimum check below
    exampleContent = '';
  }

  // Parse every KEY= line in .env.example.
  // Skip full-line comments, blank lines, and lines marked "# optional".
  const requiredFromExample = exampleContent
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
    .filter(line => !line.includes('# optional'))
    .map(line => line.split('=')[0].trim())
    .filter(Boolean);

  // Always require the three Discord vars even if .env.example is missing
  const required = requiredFromExample.length > 0
    ? requiredFromExample
    : ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_GUILD_ID'];

  const missing = required.filter(key => !process.env[key]);

  if (missing.length > 0) {
    console.error('Missing required environment variable(s):');
    for (const key of missing) console.error(`  ${key}`);
    console.error('\nCopy .env.example to .env and fill in the values.');
    process.exit(1);
  }
}

checkEnv();

const TOKEN    = process.env.DISCORD_TOKEN!;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID!;
const GUILD_ID  = process.env.DISCORD_GUILD_ID!;

// ---------------------------------------------------------------------------
// Initialise services
// ---------------------------------------------------------------------------

// On Railway, point DATABASE_PATH at a mounted volume (e.g. /data/relay.db) so trips survive redeploys
const dbPath = process.env.DATABASE_PATH || 'relay.db';
try { mkdirSync(dirname(dbPath), { recursive: true }); } catch {}
initDb(dbPath);
console.log(`[DB] Using ${dbPath}`);

const client    = createClient();
const llm       = createLLM();

// Scheduler callbacks reference tripService; break the circular init by using
// a late-bound wrapper so the reference is resolved at call time, not at construction.
const scheduler = new Scheduler({
  onIntakeDeadline:      (id: number): Promise<void> => tripService.onIntakeDeadline(id),
  onVoteDeadline:        (id: number): Promise<void> => tripService.onVoteDeadline(id),
  nudgeIntakeStragglers: (id: number): Promise<void> => tripService.nudgeIntakeStragglers(id),
  nudgeNonVoters:        (id: number): Promise<void> => tripService.nudgeNonVoters(id),
});

const tripService: TripServiceImpl = new TripServiceImpl(client, llm, scheduler);

// ---------------------------------------------------------------------------
// Register slash commands (guild-scoped, idempotent)
// ---------------------------------------------------------------------------

const commands = [
  newtripCmd.data.toJSON(),
  statusCmd.data.toJSON(),
  forgetmeCmd.data.toJSON(),
  advanceCmd.data.toJSON(),
  demoCmd.data.toJSON(),
  endtripCmd.data.toJSON(),
];

const rest = new REST({ version: '10' }).setToken(TOKEN);

async function registerCommands(): Promise<void> {
  console.log('[Bot] Registering slash commands...');
  await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
  console.log('[Bot] Commands registered.');
}

// ---------------------------------------------------------------------------
// Discord event handlers
// ---------------------------------------------------------------------------

client.once(Events.ClientReady, async (c) => {
  console.log(`[Bot] Logged in as ${c.user.tag}`);
  await registerCommands();
  restoreSchedules();
  // Fire-and-forget: warm up the model so the first DM doesn't time out.
  void llm.warmup();
});

/**
 * Re-arm timers for any trips that had a pending deadline before the last
 * restart.  Deadlines are stored in SQLite, so nothing is lost across
 * restarts; we just need to re-create the in-memory setTimeout/setInterval.
 */
function restoreSchedules(): void {
  const trips = getTripsNeedingSchedule();
  let restored = 0;
  for (const trip of trips) {
    if (trip.deadline === null) continue;
    if (trip.status === 'intake') {
      scheduler.scheduleIntakeDeadline(trip.id, trip.deadline);
      scheduler.scheduleNudges(trip.id, trip.deadline);
      restored++;
    } else if (trip.status === 'voting') {
      scheduler.scheduleVoteDeadline(trip.id, trip.deadline);
      scheduler.scheduleVoteNudge(trip.id, trip.deadline - VOTE_WINDOW_MS / 2);
      restored++;
    }
  }
  if (restored > 0) {
    console.log(`[Bot] Restored ${restored} pending timer(s) from database.`);
  }
}

client.on(Events.InteractionCreate, async (interaction: Interaction) => {
  // Destination suggestions while typing; must answer fast and never reply twice
  if (interaction.isAutocomplete()) {
    try {
      if (interaction.commandName === 'newtrip') await newtripCmd.autocomplete(interaction);
      else if (interaction.commandName === 'demo') await demoCmd.autocomplete(interaction);
    } catch (err) {
      console.error('[Bot] Autocomplete error:', err);
    }
    return;
  }
  try {
    if (interaction.isChatInputCommand()) {
      switch (interaction.commandName) {
        case 'newtrip':  await newtripCmd.execute(interaction,  tripService); break;
        case 'status':   await statusCmd.execute(interaction,   tripService); break;
        case 'forgetme': await forgetmeCmd.execute(interaction, tripService); break;
        case 'advance':  await advanceCmd.execute(interaction,  tripService); break;
        case 'demo':     await demoCmd.execute(interaction,     tripService); break;
        case 'endtrip':  await endtripCmd.execute(interaction,  tripService); break;
      }
    } else if (interaction.isButton()) {
      const id = interaction.customId;
      if      (id.startsWith(JOIN_PREFIX))  await handleJoinTrip(interaction,  tripService);
      else if (id.startsWith(VOTE_PREFIX))  await handleCastVote(interaction,  tripService);
      else if (id.startsWith(BOOK_PREFIX))  await handleBookIt(interaction,    tripService);
      else console.warn(`[Bot] No handler for button "${id}"`);
    } else if (interaction.isStringSelectMenu()) {
      const id = interaction.customId;
      if (id.startsWith(FALLBACK_PREFIX)) await handleFallbackSelect(interaction, tripService);
      else console.warn(`[Bot] No handler for select menu "${id}"`);
    }
  } catch (err) {
    console.error('[Bot] Unhandled interaction error:', err);
    // Best-effort: tell the user something went wrong
    if ('reply' in interaction && typeof (interaction as any).reply === 'function') {
      try {
        const i = interaction as any;
        const payload = { content: 'Something went wrong. Please try again.', flags: MessageFlags.Ephemeral };
        if (i.deferred || i.replied) await i.followUp(payload);
        else await i.reply(payload);
      } catch {}
    }
  }
});

/** Reply when someone talks to the bot in a channel instead of by DM. */
const CHANNEL_HINT =
  "I keep everyone's answers private, so I only read **direct messages**. " +
  'Press **Join trip** on the trip card (or run /demo to try it), then answer me in your DMs.';

client.on(Events.MessageCreate, async (message: Message) => {
  // In a server channel, only answer an @mention, pointing people to their DMs
  if (!message.channel.isDMBased()) {
    if (message.author.bot || !client.user || !message.mentions.users.has(client.user.id)) return;
    try {
      await message.reply(CHANNEL_HINT);
    } catch (err) {
      console.error('[Bot] Could not reply to a mention:', err);
    }
    return;
  }
  try {
    await handleDmMessage(message, tripService);
  } catch (err) {
    console.error('[Bot] Unhandled DM error:', err);
  }
});

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

client.login(TOKEN).catch(err => {
  console.error('[Bot] Login failed:', err);
  process.exit(1);
});
