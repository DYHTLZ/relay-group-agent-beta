import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  MessageFlags,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

export const data = new SlashCommandBuilder()
  .setName('advance')
  .setDescription('(Organiser only) Force-advance the trip to the next stage');

export async function execute(
  interaction: ChatInputCommandInteraction,
  tripService: TripService,
): Promise<void> {
  if (!interaction.channelId) {
    await interaction.reply({ content: 'Could not determine the channel.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await tripService.advanceTrip({
    channelId:    interaction.channelId,
    requesterId:  interaction.user.id,
    interaction,
  });
}
