import { MessageFlags } from 'discord.js';
import type { ButtonInteraction } from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

/** Custom ID format: "vote:<tripId>:<optionRank>" */
export const CUSTOM_ID_PREFIX = 'vote:';

export function buildCustomId(tripId: number, optionRank: number): string {
  return `${CUSTOM_ID_PREFIX}${tripId}:${optionRank}`;
}

export async function handleCastVote(
  interaction: ButtonInteraction,
  tripService: TripService,
): Promise<void> {
  // Parse "vote:<tripId>:<optionRank>"
  const parts = interaction.customId.split(':');
  const tripId     = parseInt(parts[1], 10);
  const optionRank = parseInt(parts[2], 10);

  if (isNaN(tripId) || isNaN(optionRank)) {
    await interaction.reply({ content: 'Invalid vote button.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  await tripService.castVote({
    tripId,
    discordUserId: interaction.user.id,
    optionRank,
    interaction,
  });
}
