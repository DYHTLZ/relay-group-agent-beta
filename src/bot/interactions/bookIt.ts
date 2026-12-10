import { MessageFlags } from 'discord.js';
import type { ButtonInteraction } from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

/** Custom ID format: "book_it:<tripId>" */
export const CUSTOM_ID_PREFIX = 'book_it:';

export function buildCustomId(tripId: number): string {
  return `${CUSTOM_ID_PREFIX}${tripId}`;
}

export async function handleBookIt(
  interaction: ButtonInteraction,
  tripService: TripService,
): Promise<void> {
  const tripId = parseInt(interaction.customId.split(':')[1], 10);
  if (isNaN(tripId)) {
    await interaction.reply({ content: 'Invalid booking button.', flags: MessageFlags.Ephemeral });
    return;
  }

  // Acknowledge immediately — DM sent asynchronously
  await interaction.reply({ content: '📬 Sending your mock booking quote by DM!', flags: MessageFlags.Ephemeral });

  await tripService.sendMockBooking({
    tripId,
    discordUserId: interaction.user.id,
  });
}
