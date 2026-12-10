import { MessageFlags } from 'discord.js';
import type { ButtonInteraction, GuildMember } from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

/** Custom ID format: "join_trip:<tripCode>" */
export const CUSTOM_ID_PREFIX = 'join_trip:';

export function buildCustomId(tripCode: string): string {
  return `${CUSTOM_ID_PREFIX}${tripCode}`;
}

export async function handleJoinTrip(
  interaction: ButtonInteraction,
  tripService: TripService,
): Promise<void> {
  const tripCode = interaction.customId.slice(CUSTOM_ID_PREFIX.length);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Server nickname is only available on a GuildMember (not a plain User)
  const guildMember = interaction.member as GuildMember | null;
  const nickname    = guildMember?.nickname ?? null;

  await tripService.joinTrip({
    tripCode,
    discordUser: {
      id:          interaction.user.id,
      username:    interaction.user.username,
      displayName: interaction.user.displayName,
      nickname,
    },
    guildId: interaction.guildId ?? undefined,
    interaction,
  });
}
