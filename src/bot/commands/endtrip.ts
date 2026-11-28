import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

/** /endtrip — organiser ends the channel's trip and deletes everyone's answers. */
export const data = new SlashCommandBuilder()
  .setName('endtrip')
  .setDescription("End this channel's trip and delete everyone's answers (organiser only)");

export async function execute(
  interaction: ChatInputCommandInteraction,
  tripService: TripService,
): Promise<void> {
  if (!interaction.channelId) {
    await interaction.reply({ content: 'This command must be used in a server channel.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  await tripService.endTrip({ channelId: interaction.channelId, requesterId: interaction.user.id, interaction });
}
