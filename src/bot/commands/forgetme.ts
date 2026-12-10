import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  MessageFlags,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

export const data = new SlashCommandBuilder()
  .setName('forgetme')
  .setDescription('Delete your travel information and withdraw from the current trip');

export async function execute(
  interaction: ChatInputCommandInteraction,
  tripService: TripService,
): Promise<void> {
  // /forgetme works from a DM or a guild channel
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await tripService.forgetMember({
    discordUserId: interaction.user.id,
    channelId:     interaction.channelId ?? undefined,
    interaction,
  });
}
