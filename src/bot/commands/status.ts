import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  MessageFlags,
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
    await interaction.reply({ content: 'Could not determine the channel.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await tripService.showStatus({ channelId: interaction.channelId, interaction });
}
