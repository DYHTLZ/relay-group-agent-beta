import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

export const data = new SlashCommandBuilder()
  .setName('status')
  .setDescription('Show the current trip status for this channel');

export async function execute(
  interaction: ChatInputCommandInteraction,
  tripService: TripService,
): Promise<void> {
  if (!interaction.channelId) {
    await interaction.reply({ content: 'Could not determine the channel.', ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  await tripService.showStatus({ channelId: interaction.channelId, interaction });
}
