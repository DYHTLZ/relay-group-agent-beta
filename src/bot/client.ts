import {
  Client,
  GatewayIntentBits,
  Partials,
  type Interaction,
  type Message,
} from 'discord.js';

// ---------------------------------------------------------------------------
// Discord client setup
//
// Intents used:
//   Guilds         — required for guild commands, channel access
//   DirectMessages — required to receive DM messages from users
//
// Partial.Channel  — required to receive DM channel events when the channel
//                    is not cached (necessary for DMs with new users)
//
// No MESSAGE_CONTENT intent — we only read text from modals and DM messages
// (DM messages don't require the privileged intent since Discord 2022).
// ---------------------------------------------------------------------------

export function createClient(): Client {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.DirectMessages,
      // Channel messages arrive with empty text without the privileged
      // Message Content intent, except ones that @mention the bot. We only
      // use them to point people to their DMs.
      GatewayIntentBits.GuildMessages,
    ],
    partials: [Partials.Channel],
  });
}

/** Type guard: check if an interaction is in a DM (no guild). */
export function isDMInteraction(interaction: Interaction): boolean {
  return interaction.guildId === null;
}
