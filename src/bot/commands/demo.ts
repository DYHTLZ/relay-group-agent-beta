import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type AutocompleteInteraction,
  MessageFlags,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';
import { searchDestinations } from '../../data/places.js';

/** /demo — a trip with four sample travellers, so one person can try the whole flow. */
export const data = new SlashCommandBuilder()
  .setName('demo')
  .setDescription('Try Relay solo: a trip with 4 sample travellers who have already answered')
  .addStringOption(opt =>
    opt.setName('destination')
      .setDescription('Where the group is going')
      .setRequired(true)
      .setAutocomplete(true),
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
    await interaction.reply({ content: 'This command must be used in a server channel.', flags: MessageFlags.Ephemeral });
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

/** Suggest destinations as the user types (Discord allows 25 at a time). */
export async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const typed = interaction.options.getFocused();
  await interaction.respond(searchDestinations(String(typed)));
}
