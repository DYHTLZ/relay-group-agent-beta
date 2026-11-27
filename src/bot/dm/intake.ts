import type { Message } from 'discord.js';
import type { TripService } from '../../trip/tripService.js';

/**
 * Handle a DM message during the intake phase.
 * Only called for messages in DM channels (channel.isDMBased() === true).
 *
 * Regex fast-paths for vote numbers (1/2/3) are checked first so simple
 * replies in a DM during voting don't need an AI call.
 */

/** Regex to match a bare vote number: "1", "2", "3" (possibly with a period or punctuation) */
const VOTE_RE = /^\s*([123])[.!]?\s*$/;

export async function handleDmMessage(
  message: Message,
  tripService: TripService,
): Promise<void> {
  // Ignore bot messages
  if (message.author.bot) return;

  const text = message.content.trim();

  // Fast-path: voting by DM reply (plain number)
  const voteMatch = VOTE_RE.exec(text);
  if (voteMatch) {
    const rank = parseInt(voteMatch[1], 10);
    await tripService.handleDmVote({
      discordUserId: message.author.id,
      optionRank:    rank,
      message,
    });
    return;
  }

  // All other DM messages go to the intake handler
  await tripService.handleDmIntake({
    discordUserId: message.author.id,
    text,
    message,
  });
}
