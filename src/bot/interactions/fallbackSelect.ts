import type { StringSelectMenuInteraction } from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

/** Custom ID formats: "fallback_city:<memberId>" and "fallback_budget:<memberId>" */
export const CUSTOM_ID_PREFIX = 'fallback_';

export function parseFallbackCustomId(
  customId: string,
): { field: 'city' | 'budget'; memberId: number } | null {
  const m = /^fallback_(city|budget):(\d+)$/.exec(customId);
  if (!m) return null;
  return { field: m[1] as 'city' | 'budget', memberId: Number(m[2]) };
}

export async function handleFallbackSelect(
  interaction: StringSelectMenuInteraction,
  tripService: TripService,
): Promise<void> {
  // Discord requires an acknowledgement within 3 seconds, so do this before
  // any database or AI work. deferUpdate() keeps the original message in place.
  await interaction.deferUpdate();

  const parsed = parseFallbackCustomId(interaction.customId);
  const value  = interaction.values[0];
  if (!parsed || !value) return;

  await tripService.applyFallbackChoice({
    ...parsed,
    value,
    discordUserId: interaction.user.id,
    interaction,
  });
}
