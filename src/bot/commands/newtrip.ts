import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type AutocompleteInteraction,
  MessageFlags,
} from 'discord.js';
import type { TripService } from '../../trip/tripService.js';
import { searchDestinations } from '../../data/places.js';

export const data = new SlashCommandBuilder()
  .setName('newtrip')
  .setDescription('Start a new group trip')
  .addStringOption(opt =>
    opt.setName('destination')
      .setDescription('Where the group is going')
      .setRequired(true)
      .setAutocomplete(true),
  )
  .addStringOption(opt =>
    opt.setName('dates')
      .setDescription('Rough date range (e.g. "Dec 18–31")')
      .setRequired(false),
  )
  .addStringOption(opt =>
    opt.setName('deadline')
      .setDescription('Intake deadline (e.g. "Dec 2, 10pm ET"). Leave blank for none.')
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

  const destination = interaction.options.getString('destination', true);
  const roughDates  = interaction.options.getString('dates')    ?? null;
  const deadlineStr = interaction.options.getString('deadline') ?? null;

  await interaction.deferReply();

  await tripService.createTrip({
    guildId:      interaction.guildId,
    channelId:    interaction.channelId,
    organiserId:  interaction.user.id,
    destination,
    roughDates,
    deadlineStr,
    interaction,
  });
}

/** Suggest destinations as the user types (Discord allows 25 at a time). */
export async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const typed = interaction.options.getFocused();
  await interaction.respond(searchDestinations(String(typed)));
}
