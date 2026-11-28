import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';
import { destinationChoices } from '../../data/places.js';

/** /demo — a trip with four sample travellers, so one person can try the whole flow. */
export const data = new SlashCommandBuilder()
  .setName('demo')
  .setDescription('Try Relay solo: a trip with 4 sample travellers who have already answered')
  .addStringOption(opt =>
    opt.setName('destination')
      .setDescription('Where the group is going')
      .setRequired(true)
      .addChoices(...destinationChoices()),
  )
  .addStringOption(opt =>
    opt.setName('dates')
      .setDescription('Rough date range (default "Dec 18–31")')
      .setRequired(false),
  );

export async function execute(
  interaction: ChatInputCommandInteraction,
  tripService: TripService,
): Promise<void> {
  if (!interaction.guildId || !interaction.channelId) {
    await interaction.reply({ content: 'This command must be used in a server channel.', ephemeral: true });
    return;
  }
  await interaction.deferReply();
  await tripService.createDemoTrip({
    guildId:     interaction.guildId,
    channelId:   interaction.channelId,
    organiserId: interaction.user.id,
    destination: interaction.options.getString('destination', true),
    roughDates:  interaction.options.getString('dates') ?? 'Dec 18–31',
    deadlineStr: null,
    interaction,
  });
}
