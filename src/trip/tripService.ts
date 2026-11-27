/**
 * trip/tripService.ts — the single orchestrator
 *
 * This is the ONLY place where a state transition, DB write, and Discord send
 * happen together. Bot handlers and the scheduler call this; nothing else does.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  EmbedBuilder,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type Message as DiscordMessage,
  type Client,
  type TextBasedChannel,
} from 'discord.js';

import { assertTransition, decideIntakeAdvance, type TripStatus } from './stateMachine.js';
import { checkGroupMessage, type MemberPrivate } from './privacyGuard.js';

import { insertTrip, getTripByCode, getTripByChannelId, updateTripStatus, updateTripDeadline, updateCardMessageId, type Trip } from '../db/queries/trips.js';
import { insertMember, getMemberByDiscordId, getMembersForTrip, markIntakeDone, withdrawMember, countIntakeDone } from '../db/queries/members.js';
import { upsertConstraints, getConstraintsByMemberId, deleteConstraints } from '../db/queries/constraints.js';
import { insertOptions, getOptionsForTrip, clearOptions, type OptionInput } from '../db/queries/options.js';
import { castVote as dbCastVote, getVotesForTrip, getVoteTally, deleteVote } from '../db/queries/votes.js';
import { appendMessage, getRecentMessages, deleteMessages } from '../db/queries/messages.js';

import type { LLM } from '../ai/llm.js';
import { FALLBACK_TEMPLATES } from '../ai/prompts.js';
import type { UnderstandResult } from '../ai/schemas.js';

import { scoreHotels, type Hotel } from '../scoring/hotels.js';
import { estimatePerPerson, budgetLine, type MemberBudget, type FlightData } from '../scoring/budget.js';
import { commonDateWindows } from '../scoring/dates.js';
import type { ScoredHotelOption } from '../ai/prompts.js';

import type { Scheduler } from '../scheduler/scheduler.js';

import hotelsData   from '../../data/hotels.json' with { type: 'json' };
import flightsData  from '../../data/flights.json' with { type: 'json' };

// ---------------------------------------------------------------------------
// Helper: generate a random 4-letter trip code
// ---------------------------------------------------------------------------

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O to avoid confusion

export function generateTripCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

// ---------------------------------------------------------------------------
// Helpers: safe group channel output with privacy guard
// ---------------------------------------------------------------------------

/**
 * Collect every string that will be visible in a group channel from a discord.js
 * MessageCreateOptions / MessageEditOptions / InteractionReplyOptions payload.
 * We check: content, all embed titles/descriptions/field values/footers/authors.
 */
function extractVisibleText(payload: string | Record<string, unknown>): string {
  if (typeof payload === 'string') return payload;
  const parts: string[] = [];
  if (typeof payload.content === 'string') parts.push(payload.content);
  const embeds = Array.isArray(payload.embeds) ? payload.embeds : [];
  for (const e of embeds) {
    if (!e || typeof e !== 'object') continue;
    const em = e as Record<string, unknown>;
    if (typeof em.title       === 'string') parts.push(em.title);
    if (typeof em.description === 'string') parts.push(em.description);
    if (typeof (em.footer as any)?.text === 'string') parts.push((em.footer as any).text);
    if (typeof (em.author as any)?.name === 'string') parts.push((em.author as any).name);
    if (Array.isArray(em.fields)) {
      for (const f of em.fields as Array<{ name?: string; value?: string }>) {
        if (typeof f.name  === 'string') parts.push(f.name);
        if (typeof f.value === 'string') parts.push(f.value);
      }
    }
    // EmbedBuilder exposes data under .data
    if (em.data && typeof em.data === 'object') {
      parts.push(...extractVisibleText(em.data as Record<string, unknown>).split('\n').filter(Boolean));
    }
  }
  return parts.join('\n');
}

function guardCheck(payload: string | Record<string, unknown>, members: MemberPrivate[]): boolean {
  const text  = extractVisibleText(payload);
  const check = checkGroupMessage(text, members);
  if (!check.safe) {
    console.error('[PrivacyGuard] BLOCKED group message. Violations:', check.violations);
    console.error('[PrivacyGuard] Visible text was:', text.slice(0, 300));
  }
  return check.safe;
}

/** Channel.send() — guarded. */
async function safeChannelSend(
  channel: TextBasedChannel,
  content: string | Record<string, unknown>,
  members: MemberPrivate[],
): Promise<import('discord.js').Message | null> {
  if (!guardCheck(content, members)) return null;
  return (channel as any).send(content as any) as Promise<import('discord.js').Message>;
}

/** Message.edit() — guarded. Used to update the trip card. */
async function safeMessageEdit(
  message: import('discord.js').Message,
  content: Record<string, unknown>,
  members: MemberPrivate[],
): Promise<void> {
  if (!guardCheck(content, members)) return;
  await (message as any).edit(content as any);
}

// ---------------------------------------------------------------------------
// TripService interface (exposed to bot handlers)
// ---------------------------------------------------------------------------

export interface TripService {
  createTrip(params: CreateTripParams): Promise<void>;
  joinTrip(params: JoinTripParams): Promise<void>;
  handleDmIntake(params: DmIntakeParams): Promise<void>;
  handleDmVote(params: DmVoteParams): Promise<void>;
  castVote(params: CastVoteParams): Promise<void>;
  advanceTrip(params: AdvanceTripParams): Promise<void>;
  showStatus(params: ShowStatusParams): Promise<void>;
  forgetMember(params: ForgetMemberParams): Promise<void>;
  sendMockBooking(params: MockBookingParams): Promise<void>;
  // Called by the scheduler
  onIntakeDeadline(tripId: number): Promise<void>;
  onVoteDeadline(tripId: number): Promise<void>;
  nudgeIntakeStragglers(tripId: number): Promise<void>;
}

// ---------------------------------------------------------------------------
// Param types
// ---------------------------------------------------------------------------

interface CreateTripParams {
  guildId:      string;
  channelId:    string;
  organiserId:  string;
  destination:  string;
  roughDates:   string | null;
  deadlineStr:  string | null;
  interaction:  ChatInputCommandInteraction;
}

interface JoinTripParams {
  tripCode:     string;
  discordUser:  { id: string; username: string; displayName: string; nickname: string | null };
  guildId?:     string;
  interaction:  ButtonInteraction;
}

interface DmIntakeParams {
  discordUserId: string;
  text:          string;
  message:       DiscordMessage;
}

interface DmVoteParams {
  discordUserId: string;
  optionRank:    number;
  message:       DiscordMessage;
}

interface CastVoteParams {
  tripId:        number;
  discordUserId: string;
  optionRank:    number;
  interaction:   ButtonInteraction;
}

interface AdvanceTripParams {
  channelId:    string;
  requesterId:  string;
  interaction:  ChatInputCommandInteraction;
}

interface ShowStatusParams {
  channelId:    string;
  interaction:  ChatInputCommandInteraction;
}

interface ForgetMemberParams {
  discordUserId: string;
  channelId?:    string;
  interaction:   ChatInputCommandInteraction;
}

interface MockBookingParams {
  tripId:        number;
  discordUserId: string;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

export class TripServiceImpl implements TripService {
  constructor(
    private readonly client:    Client,
    private readonly llm:       LLM,
    private readonly scheduler: Scheduler,
  ) {}

  // ---- createTrip ----------------------------------------------------------

  async createTrip(params: CreateTripParams): Promise<void> {
    const { guildId, channelId, organiserId, destination, roughDates, deadlineStr, interaction } = params;

    // Validate destination
    const destinations = (hotelsData as any).destinations as Record<string, { name: string }>;
    if (!destinations[destination]) {
      await interaction.editReply(`Unknown destination "${destination}". Supported: ${Object.keys(destinations).join(', ')}`);
      return;
    }

    // Generate a unique code (retry on collision — extremely rare)
    let code = generateTripCode();
    let attempts = 0;
    while (getTripByCode(code) && attempts++ < 5) {
      code = generateTripCode();
    }

    // Parse deadline if provided (best-effort — a full NLP parse is M4 scope)
    let deadline: number | null = null;
    if (deadlineStr) {
      const d = new Date(deadlineStr);
      deadline = isNaN(d.getTime()) ? null : d.getTime();
    }

    const trip = insertTrip({
      code,
      guild_id:     guildId,
      channel_id:   channelId,
      organiser_id: organiserId,
      destination,
      rough_dates:  roughDates,
      deadline,
      status:       'intake',
    });

    if (deadline) {
      this.scheduler.scheduleIntakeDeadline(trip.id, deadline);
      this.scheduler.scheduleNudges(trip.id, deadline);
    }

    // Post trip card with Join button
    const embed = new EmbedBuilder()
      .setTitle(`✈️ Trip to ${destinations[destination].name}`)
      .setDescription(roughDates ? `📅 ${roughDates}` : null)
      .addFields(
        { name: 'Code',    value: `\`${code}\``,   inline: true },
        { name: 'Status',  value: '0 of 1 answered', inline: true },
      )
      .setColor(0x3b82d4)
      .setFooter({ text: 'Press "Join trip" to join and answer a few quick questions privately.' });

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`join_trip:${code}`)
        .setLabel('Join trip')
        .setStyle(ButtonStyle.Primary),
    );

    // Post the trip card and store its message ID for future edits
    const sentMsg = await interaction.editReply({ embeds: [embed], components: [row] });
    // interaction.editReply returns the WebhookMessage which has an .id
    if (sentMsg && 'id' in sentMsg) {
      updateCardMessageId(trip.id, (sentMsg as any).id);
    }
  }

  // ---- joinTrip ------------------------------------------------------------

  async joinTrip(params: JoinTripParams): Promise<void> {
    const { tripCode, discordUser, guildId, interaction } = params;

    const trip = getTripByCode(tripCode);
    if (!trip) {
      await interaction.editReply('This trip no longer exists.');
      return;
    }
    if (trip.status !== 'intake') {
      await interaction.editReply('This trip is no longer accepting new members (intake is closed).');
      return;
    }

    // Insert or re-activate member
    const member = insertMember({
      trip_id:         trip.id,
      discord_user_id: discordUser.id,
      first_name:      discordUser.displayName.split(' ')[0] ?? null,
      username:        discordUser.username,
      display_name:    discordUser.displayName,
      nickname:        discordUser.nickname,
      intake_done:     0,
      withdrawn:       0,
    });

    // Try to open a DM
    try {
      const user   = await this.client.users.fetch(discordUser.id);
      const dmChan = await user.createDM();
      const welcome = FALLBACK_TEMPLATES.intakeWelcome(trip.destination);
      await dmChan.send(welcome);
      await dmChan.send(FALLBACK_TEMPLATES.intakeCity());
      appendMessage(member.id, 'out', welcome);
    } catch {
      await interaction.editReply(
        "✅ You've joined the trip! But I couldn't open a DM with you — please **allow DMs from server members** (Server Settings → Privacy Settings) and press **Join trip** again.",
      );
      return;
    }

    await interaction.editReply("✅ You've joined! Check your DMs — I'll ask you a few quick questions privately.");

    // Update trip card member count
    await this._updateTripCard(trip);
  }

  // ---- handleDmIntake ------------------------------------------------------

  async handleDmIntake(params: DmIntakeParams): Promise<void> {
    const { discordUserId, text, message } = params;

    // Find member by Discord user ID — search across active trips
    // (a user could theoretically be in multiple trips; find the one in intake)
    const member = await this._findActiveMemberInIntake(discordUserId);
    if (!member) {
      await message.reply("I don't have an active intake for you. Press **Join trip** in a trip channel first.");
      return;
    }

    const trip = (await import('../db/queries/trips.js')).getTripById(member.trip_id)!;

    if (trip.status !== 'intake') {
      await message.reply(FALLBACK_TEMPLATES.constraintsLocked());
      return;
    }

    appendMessage(member.id, 'in', text);

    const existing  = getConstraintsByMemberId(member.id);
    const history   = getRecentMessages(member.id, 10);
    const knownConstraints = existing
      ? constraintsRowToPartial(existing)
      : null;

    // Try AI understand(); fall back to asking the member to rephrase
    const result = await this.llm.understand({
      userMessage:      text,
      knownConstraints,
      recentMessages:   history,
    });

    if (!result) {
      // Second failure (understand() already retried once internally).
      // Switch this member to structured button/select-menu intake.
      console.error(`[TripService] LLM understand() failed twice for member ${member.id} — switching to structured fallback`);
      await this._sendStructuredIntakeFallback(member, message);
      return;
    }

    // Handle pure questions — never reveal other members' data
    if (result.intent === 'question') {
      const reply = "Great question! I can't share other members' plans — everyone's input is private. I'll share options once everyone has answered.";
      await message.reply(reply);
      appendMessage(member.id, 'out', reply);
      return;
    }

    // Persist merged constraints
    upsertConstraints({
      member_id:              member.id,
      home_city:              result.home_city,
      hard_unavailable:       JSON.stringify(result.hard_unavailable),
      soft_unavailable:       JSON.stringify(result.soft_unavailable),
      budget_usd:             result.budget_usd,
      budget_stretch_usd:     result.budget_stretch_usd,
      budget_includes_flight: result.budget_includes_flight ? 1 : 0,
      budget_preference:      result.budget_preference,
      wants:                  JSON.stringify(result.wants),
      avoid:                  JSON.stringify(result.avoid),
      needs_followup:         JSON.stringify(result.needs_followup),
      raw_notes:              result.raw_notes,
    });

    // Check if intake is complete (home city + at least some answer given)
    if (result.home_city && result.needs_followup.length === 0) {
      markIntakeDone(member.id);
      const doneMsg = FALLBACK_TEMPLATES.intakeDone();
      await message.reply(doneMsg);
      appendMessage(member.id, 'out', doneMsg);
      await this._checkAdvanceToOptions(trip);
    } else {
      // Prompt for the next missing field
      const followUpMsg = buildFollowUpPrompt(result);
      if (followUpMsg) {
        await message.reply(followUpMsg);
        appendMessage(member.id, 'out', followUpMsg);
      } else {
        await message.reply("Thanks! Got it. Let me know if anything else changes.");
      }
    }

    await this._updateTripCard(trip);
  }

  // ---- handleDmVote --------------------------------------------------------

  async handleDmVote(params: DmVoteParams): Promise<void> {
    const { discordUserId, optionRank, message } = params;

    const member = await this._findMemberInVoting(discordUserId);
    if (!member) {
      await message.reply("I don't see an active vote for you right now.");
      return;
    }

    const trip = (await import('../db/queries/trips.js')).getTripById(member.trip_id)!;
    if (trip.status !== 'voting') {
      await message.reply("The vote isn't open yet. I'll let you know when it is.");
      return;
    }

    const options = getOptionsForTrip(trip.id);
    if (!options.some(o => o.rank === optionRank)) {
      await message.reply(`Please vote for one of the options (${options.map(o => o.rank).join(', ')}).`);
      return;
    }

    dbCastVote(trip.id, member.id, optionRank);
    await message.reply(`✅ Vote recorded for Option ${optionRank}!`);

    await this._checkVoteClose(trip);
  }

  // ---- castVote (button) ---------------------------------------------------

  async castVote(params: CastVoteParams): Promise<void> {
    const { tripId, discordUserId, optionRank, interaction } = params;

    const trip = (await import('../db/queries/trips.js')).getTripById(tripId);
    if (!trip || trip.status !== 'voting') {
      await interaction.editReply('This vote is no longer open.');
      return;
    }

    const member = getMemberByDiscordId(tripId, discordUserId);
    if (!member || member.withdrawn) {
      await interaction.editReply("You're not part of this trip.");
      return;
    }

    const options = getOptionsForTrip(tripId);
    if (!options.some(o => o.rank === optionRank)) {
      await interaction.editReply(`Invalid option. Choose ${options.map(o => o.rank).join(', ')}.`);
      return;
    }

    dbCastVote(tripId, member.id, optionRank);
    await interaction.editReply(`✅ Vote recorded for Option ${optionRank}! (Only you can see this.)`);

    await this._checkVoteClose(trip);
  }

  // ---- advanceTrip (organiser /advance command) ----------------------------

  async advanceTrip(params: AdvanceTripParams): Promise<void> {
    const { channelId, requesterId, interaction } = params;

    const trip = getTripByChannelId(channelId);
    if (!trip) {
      await interaction.editReply('No active trip in this channel.');
      return;
    }

    if (trip.organiser_id !== requesterId) {
      await interaction.editReply('Only the trip organiser can force-advance the trip.');
      return;
    }

    if (trip.status === 'intake') {
      await this._advanceIntakeToOptions(trip);
      await interaction.editReply('Advancing to options...');
    } else if (trip.status === 'options') {
      // Treat as "open vote now"
      updateTripStatus(trip.id, 'voting');
      await interaction.editReply('Trip advanced to voting stage.');
    } else {
      await interaction.editReply(`Trip is already in the \`${trip.status}\` stage.`);
    }
  }

  // ---- showStatus ----------------------------------------------------------

  async showStatus(params: ShowStatusParams): Promise<void> {
    const { channelId, interaction } = params;

    const trip = getTripByChannelId(channelId);
    if (!trip) {
      await interaction.editReply('No trip found in this channel.');
      return;
    }

    const { done, total } = countIntakeDone(trip.id);
    const lines = [
      `**Trip to ${trip.destination}**  \`${trip.code}\``,
      `Status: \`${trip.status}\``,
      `Members: ${done} of ${total} have answered`,
    ];
    if (trip.deadline) {
      lines.push(`Deadline: <t:${Math.floor(trip.deadline / 1000)}:F>`);
    }
    await interaction.editReply(lines.join('\n'));
  }

  // ---- forgetMember --------------------------------------------------------

  async forgetMember(params: ForgetMemberParams): Promise<void> {
    const { discordUserId, channelId, interaction } = params;

    // Find member across all trips (most recent active one)
    let trip: Trip | undefined;
    if (channelId) {
      trip = getTripByChannelId(channelId) ?? undefined;
    }

    if (!trip) {
      // Best-effort: try to find any trip this user is in
      await interaction.editReply(
        "I couldn't find a trip associated with this channel. If you're in a DM, please run `/forgetme` in the trip's server channel.",
      );
      return;
    }

    const member = getMemberByDiscordId(trip.id, discordUserId);
    if (!member) {
      await interaction.editReply("You're not part of a trip in this channel.");
      return;
    }

    // Delete private data
    deleteConstraints(member.id);
    deleteMessages(member.id);

    // Delete vote if voting is still open
    if (trip.status === 'voting') {
      deleteVote(trip.id, member.id);
    }

    withdrawMember(member.id);

    await interaction.editReply(FALLBACK_TEMPLATES.forgetMeDone());
    await this._updateTripCard(trip);
  }

  // ---- sendMockBooking (M4) ------------------------------------------------

  async sendMockBooking(params: MockBookingParams): Promise<void> {
    const { tripId, discordUserId } = params;

    const trip = (await import('../db/queries/trips.js')).getTripById(tripId);
    if (!trip || trip.status !== 'decided') return;

    const options = getOptionsForTrip(tripId);
    const winner  = options[0]; // After vote close, only the winning option is kept
    if (!winner) return;

    const member = getMemberByDiscordId(tripId, discordUserId);
    if (!member) return;

    const flights    = flightsData as unknown as FlightData;
    const constraints = getConstraintsByMemberId(member.id);
    const memberBudget: MemberBudget = {
      memberId:               member.id,
      home_city:              constraints?.home_city ?? null,
      budget_usd:             constraints?.budget_usd ?? null,
      budget_stretch_usd:     constraints?.budget_stretch_usd ?? null,
      budget_includes_flight: (constraints?.budget_includes_flight ?? 1) === 1,
    };

    const destinations = (hotelsData as any).destinations as Record<string, { hotels: Hotel[] }>;
    const hotel = destinations[trip.destination]?.hotels.find(h => h.id === winner.hotel_id);
    if (!hotel) return;

    const estimate = estimatePerPerson(
      memberBudget,
      { hotel, nights: winner.nights, destination: trip.destination, unitCount: winner.unit_count },
      getMembersForTrip(tripId).length,
      flights,
    );

    const totalStr = estimate.totalUsd !== null ? `~$${estimate.totalUsd}` : '(unknown)';
    const flightStr = estimate.flightUsd !== null ? `~$${estimate.flightUsd} round-trip from ${constraints?.home_city}` : '(flight estimate unavailable — check your home city)';
    const lodgeStr = `~$${estimate.lodgingShareUsd}/person`;

    const mockQuote = [
      `📋 **Mock Booking Quote — ${winner.hotel_name}, ${winner.area}**`,
      `✈️ Flight: ${flightStr}`,
      `🏨 Lodging share: ${lodgeStr} × ${winner.nights} nights`,
      `💳 Your total: **${totalStr}**`,
      '',
      `> ⚠️ This is a demo quote — no real booking, no payment required.`,
      '',
      `Would book: ${winner.unit_count} × ${winner.hotel_name}`,
      `[🔘 Demo Pay Button — not real]`,
    ].join('\n');

    try {
      const user   = await this.client.users.fetch(discordUserId);
      const dmChan = await user.createDM();
      await dmChan.send(mockQuote);
    } catch (err) {
      console.error('[TripService] Could not DM mock booking:', err);
    }
  }

  // ---- Scheduler callbacks -------------------------------------------------

  async onIntakeDeadline(tripId: number): Promise<void> {
    const trip = (await import('../db/queries/trips.js')).getTripById(tripId);
    if (!trip || trip.status !== 'intake') return;

    const { done, total } = countIntakeDone(tripId);
    const decision = decideIntakeAdvance(done, total, true);

    if (decision.action === 'advance') {
      await this._advanceIntakeToOptions(trip);
    } else if (decision.action === 'extend') {
      const newDeadline = Date.now() + 24 * 60 * 60 * 1000;
      updateTripDeadline(tripId, newDeadline);
      this.scheduler.scheduleIntakeDeadline(tripId, newDeadline);
      this.scheduler.scheduleNudges(tripId, newDeadline);

      // DM the organiser
      try {
        const user   = await this.client.users.fetch(trip.organiser_id);
        const dmChan = await user.createDM();
        await dmChan.send(`⏰ The intake deadline for your trip (\`${trip.code}\`) passed but ${decision.reason} The deadline has been extended by 24 hours.`);
      } catch {}
    }
  }

  async onVoteDeadline(tripId: number): Promise<void> {
    const trip = (await import('../db/queries/trips.js')).getTripById(tripId);
    if (!trip || trip.status !== 'voting') return;
    await this._closeVote(trip, 'deadline');
  }

  async nudgeIntakeStragglers(tripId: number): Promise<void> {
    const members = getMembersForTrip(tripId);
    for (const m of members) {
      if (m.intake_done) continue;
      try {
        const user   = await this.client.users.fetch(m.discord_user_id);
        const dmChan = await user.createDM();
        await dmChan.send("👋 Just a reminder — we're still waiting on your travel info for the trip! Take a minute to reply here.");
      } catch {}
    }
  }

  // ---- Private helpers -----------------------------------------------------

  /**
   * Send a structured DM with select menus / button prompts when the LLM
   * fails to parse a free-text reply twice.  Covers the three fields most
   * likely to be missing: home city, budget, and date constraints.
   *
   * City and budget use StringSelectMenu; dates fall back to a plain text
   * prompt with a canonical example (Discord modals can't be sent proactively).
   */
  private async _sendStructuredIntakeFallback(member: import('../db/queries/members.js').Member, message: DiscordMessage): Promise<void> {
    const existing = getConstraintsByMemberId(member.id);
    const sentMessages: string[] = [];

    // --- Home city select (if not yet collected) ---
    if (!existing?.home_city) {
      const cityAliases = (flightsData as any).city_aliases as Record<string, string>;
      // Collect unique IATA codes
      const iataSet = new Set(Object.values(cityAliases) as string[]);
      const iataList = [...iataSet].sort();

      const citySelect = new StringSelectMenuBuilder()
        .setCustomId(`fallback_city:${member.id}`)
        .setPlaceholder('Pick your departure city')
        .addOptions(
          iataList.map(iata => {
            // Find a friendly label: use the first alias key that maps to this IATA
            const label = Object.entries(cityAliases).find(([, v]) => v === iata)?.[0] ?? iata;
            return new StringSelectMenuOptionBuilder()
              .setLabel(label.charAt(0).toUpperCase() + label.slice(1))
              .setValue(iata);
          }),
        );

      const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(citySelect);
      const reply = "I had trouble reading that. Let's try step by step. **Which city will you fly from?**";
      await message.reply({ content: reply, components: [row] });
      appendMessage(member.id, 'out', reply);
      sentMessages.push(reply);
    }

    // --- Budget select (if not yet collected and no city question was just asked) ---
    if (!existing?.budget_usd && sentMessages.length === 0) {
      const budgetBuckets = [
        { label: 'Under $1,000',       value: '900' },
        { label: '$1,000 – $1,500',    value: '1250' },
        { label: '$1,500 – $2,000',    value: '1750' },
        { label: '$2,000 – $3,000',    value: '2500' },
        { label: 'Over $3,000',        value: '3500' },
        { label: "I'd rather not say", value: 'skip' },
      ];

      const budgetSelect = new StringSelectMenuBuilder()
        .setCustomId(`fallback_budget:${member.id}`)
        .setPlaceholder('Pick a rough budget (flights + hotel)')
        .addOptions(
          budgetBuckets.map(b =>
            new StringSelectMenuOptionBuilder().setLabel(b.label).setValue(b.value),
          ),
        );

      const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(budgetSelect);
      const reply = "What's your rough total budget (including flights)?";
      await message.reply({ content: reply, components: [row] });
      appendMessage(member.id, 'out', reply);
      sentMessages.push(reply);
    }

    // --- Dates: plain-text prompt with canonical example ---
    if (sentMessages.length === 0) {
      const reply = FALLBACK_TEMPLATES.rephraseRequest();
      await message.reply(reply);
      appendMessage(member.id, 'out', reply);
    }
  }

  private async _findActiveMemberInIntake(discordUserId: string) {
    // We don't have a cross-trip lookup in the DB; do a simple scan via
    // the client's known guilds. For the demo (single guild), this is fine.
    // A proper multi-guild index can be added if needed.
    const { getDb } = await import('../db/database.js');
    const row = getDb()
      .prepare(`
        SELECT m.* FROM members m
        JOIN trips t ON t.id = m.trip_id
        WHERE m.discord_user_id = ? AND m.withdrawn = 0 AND t.status = 'intake'
        ORDER BY m.joined_at DESC LIMIT 1
      `)
      .get(discordUserId) as any;
    return row ?? null;
  }

  private async _findMemberInVoting(discordUserId: string) {
    const { getDb } = await import('../db/database.js');
    const row = getDb()
      .prepare(`
        SELECT m.* FROM members m
        JOIN trips t ON t.id = m.trip_id
        WHERE m.discord_user_id = ? AND m.withdrawn = 0 AND t.status = 'voting'
        ORDER BY m.joined_at DESC LIMIT 1
      `)
      .get(discordUserId) as any;
    return row ?? null;
  }

  private async _checkAdvanceToOptions(trip: Trip): Promise<void> {
    const { done, total } = countIntakeDone(trip.id);
    const deadlineReached = trip.deadline !== null && Date.now() >= trip.deadline;
    const decision = decideIntakeAdvance(done, total, deadlineReached);
    if (decision.action === 'advance') {
      await this._advanceIntakeToOptions(trip);
    }
  }

  private async _advanceIntakeToOptions(trip: Trip): Promise<void> {
    updateTripStatus(trip.id, 'options');
    this.scheduler.cancel(`intake:${trip.id}`);
    this.scheduler.cancel(`nudge:${trip.id}`);

    const members  = getMembersForTrip(trip.id);
    const destinations = (hotelsData as any).destinations as Record<string, { name: string; hotels: Hotel[] }>;
    const destHotels   = destinations[trip.destination]?.hotels ?? [];
    const flights      = flightsData as unknown as FlightData;

    // Build member budget and wants structures
    const memberBudgets: MemberBudget[] = [];
    const memberWants: Array<{ memberId: number; wants: string[]; avoid: string[] }> = [];
    for (const m of members) {
      const c = getConstraintsByMemberId(m.id);
      memberBudgets.push({
        memberId:               m.id,
        home_city:              c?.home_city ?? null,
        budget_usd:             c?.budget_usd ?? null,
        budget_stretch_usd:     c?.budget_stretch_usd ?? null,
        budget_includes_flight: (c?.budget_includes_flight ?? 1) === 1,
      });
      memberWants.push({
        memberId: m.id,
        wants: c?.wants ? JSON.parse(c.wants) : [],
        avoid: c?.avoid ? JSON.parse(c.avoid) : [],
      });
    }

    // Determine rough nights from trip dates (default 5 for now)
    const nights = 5;

    const scored = scoreHotels(
      destHotels,
      nights,
      members.length,
      memberBudgets,
      memberWants,
      trip.destination,
      flights,
    );

    const topFive = scored.slice(0, 5);

    // Anonymised constraints for propose()
    const anonConstraints = members.map(m => {
      const c = getConstraintsByMemberId(m.id);
      return {
        home_city:              c?.home_city ?? null,
        hard_unavailable:       c?.hard_unavailable ? JSON.parse(c.hard_unavailable) : [],
        soft_unavailable:       c?.soft_unavailable ? JSON.parse(c.soft_unavailable) : [],
        budget_usd:             c?.budget_usd ?? null,
        budget_stretch_usd:     c?.budget_stretch_usd ?? null,
        budget_includes_flight: (c?.budget_includes_flight ?? 1) === 1,
        wants:                  c?.wants ? JSON.parse(c.wants) : [],
        avoid:                  c?.avoid ? JSON.parse(c.avoid) : [],
      };
    });

    const scoredForAI: ScoredHotelOption[] = topFive.map((s, i) => ({
      hotel_id:       s.hotel.id,
      hotel_name:     s.hotel.name,
      area:           s.hotel.area,
      nightly_usd:    s.hotel.nightly_usd,
      unit_count:     s.unitCount,
      nights,
      est_total_usd:  s.estGroupTotalUsd,
      score:          s.score,
      per_person_usd: Object.fromEntries(
        memberBudgets.map(mb => {
          const est = estimatePerPerson(mb, { hotel: s.hotel, nights, destination: trip.destination, unitCount: s.unitCount }, members.length, flights);
          return [String(mb.memberId), est.totalUsd ?? est.lodgingShareUsd];
        }),
      ),
      tags: s.hotel.tags,
    }));

    const proposed = await this.llm.propose({
      destination: trip.destination,
      nights,
      groupSize:   members.length,
      constraints: anonConstraints,
      scoredOptions: scoredForAI,
    });

    // Build options array — use AI trade-off text if available, else fallback
    const finalOptions: OptionInput[] = topFive.slice(0, proposed?.options.length ?? 2).map((s, i) => {
      const rank = i + 1;
      const aiOpt = proposed?.options.find(o => o.hotel_id === s.hotel.id || o.rank === rank);
      return {
        trip_id:        trip.id,
        rank,
        area:           s.hotel.area,
        hotel_id:       s.hotel.id,
        hotel_name:     s.hotel.name,
        nightly_usd:    s.hotel.nightly_usd,
        unit_count:     s.unitCount,
        nights,
        est_total_usd:  s.estGroupTotalUsd,
        tradeoff_text:  aiOpt?.tradeoff_text ?? `Option ${rank}: ${s.hotel.area} area, ~$${s.estGroupTotalUsd} group total.`,
      };
    });

    clearOptions(trip.id);
    insertOptions(finalOptions);

    // Detect "nothing fits everyone" — true when every option has at least one over-budget member.
    // We only check members who actually provided a budget.
    const membersWithBudget = memberBudgets.filter(mb => mb.budget_usd !== null);
    const nothingFits = membersWithBudget.length > 0 && finalOptions.every(opt => {
      const hotel = destHotels.find(h => h.id === opt.hotel_id);
      if (!hotel) return false;
      return membersWithBudget.some(mb => {
        const est = estimatePerPerson(mb, { hotel, nights, destination: trip.destination, unitCount: opt.unit_count }, members.length, flights);
        return (est.overBudgetUsd ?? 0) > 0;
      });
    });

    // Post options to group channel
    await this._postOptionsToChannel(trip, finalOptions, members, nothingFits);

    // DM each member their personal budget line
    for (const m of members) {
      const c = getConstraintsByMemberId(m.id);
      const mb: MemberBudget = memberBudgets.find(b => b.memberId === m.id)!;
      try {
        const user   = await this.client.users.fetch(m.discord_user_id);
        const dmChan = await user.createDM();
        const lines  = finalOptions.map(opt => {
          const hotel = destHotels.find(h => h.id === opt.hotel_id)!;
          const est   = estimatePerPerson(mb, { hotel, nights, destination: trip.destination, unitCount: opt.unit_count }, members.length, flights);
          return budgetLine(est, opt.rank, c?.budget_usd ?? null);
        });
        await dmChan.send(`📊 **Your budget breakdown:**\n${lines.join('\n')}`);
      } catch {}
    }
  }

  private async _postOptionsToChannel(trip: Trip, options: OptionInput[], members: any[], nothingFitsEveryone = false): Promise<void> {
    try {
      const channel = await this.client.channels.fetch(trip.channel_id) as TextBasedChannel | null;
      if (!channel) return;

      const membersPrivate: MemberPrivate[] = members.map(m => {
        const c = getConstraintsByMemberId(m.id);
        return {
          identity: { first_name: m.first_name, username: m.username, display_name: m.display_name, nickname: m.nickname },
          budget_usd:         c?.budget_usd ?? null,
          budget_stretch_usd: c?.budget_stretch_usd ?? null,
        };
      });

      const rows = new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...options.map(opt =>
          new ButtonBuilder()
            .setCustomId(`vote:${trip.id}:${opt.rank}`)
            .setLabel(`Option ${opt.rank}`)
            .setStyle(ButtonStyle.Secondary),
        ),
      );

      const lines = options.map(opt =>
        `**Option ${opt.rank} — ${opt.hotel_name} (${opt.area})**\n${opt.tradeoff_text}\n~$${opt.est_total_usd} group total`,
      );

      const budgetNote = nothingFitsEveryone
        ? '\n\n> 💬 None of these fit everyone\'s stated budget — these are the closest available options. Each person\'s DM has their exact numbers.'
        : '';
      const content = `🗳️ **Options for your trip to ${trip.destination}:**\n\n${lines.join('\n\n')}${budgetNote}\n\nVote below (your choice is private — the channel only shows the tally).`;

      await safeChannelSend(channel, { content, components: [rows] }, membersPrivate);
    } catch (err) {
      console.error('[TripService] Failed to post options to channel:', err);
    }
  }

  private async _checkVoteClose(trip: Trip): Promise<void> {
    const members  = getMembersForTrip(trip.id);
    const votes    = getVotesForTrip(trip.id);
    const eligible = members.filter(m => !m.withdrawn);

    // Close on majority or all voted
    const tally  = getVoteTally(trip.id);
    const majority = Math.ceil(eligible.length / 2);
    const hasWinner = Object.values(tally).some(n => n >= majority);
    const allVoted  = votes.length === eligible.length;

    if (hasWinner || allVoted) {
      await this._closeVote(trip, 'votes');
    }
  }

  private async _closeVote(trip: Trip, reason: 'deadline' | 'votes'): Promise<void> {
    const tally = getVoteTally(trip.id);
    if (Object.keys(tally).length === 0) return;

    const members  = getMembersForTrip(trip.id);
    const eligible = members.filter(m => !m.withdrawn);
    const max      = Math.max(...Object.values(tally));
    const winners  = Object.entries(tally).filter(([, n]) => n === max).map(([r]) => parseInt(r, 10));

    // Ties go to the organiser — pick the option the organiser voted for, else the lowest rank
    let winnerRank = winners[0];
    if (winners.length > 1) {
      const orgMember = members.find(m => m.discord_user_id === trip.organiser_id);
      if (orgMember) {
        const orgVote = getVotesForTrip(trip.id).find(v => v.member_id === orgMember.id);
        if (orgVote && winners.includes(orgVote.option_rank)) {
          winnerRank = orgVote.option_rank;
        }
      }
    }

    updateTripStatus(trip.id, 'decided');
    this.scheduler.cancelAllForTrip(trip.id);

    // Post result to channel
    try {
      const channel = await this.client.channels.fetch(trip.channel_id) as TextBasedChannel | null;
      if (channel) {
        const membersPrivate: MemberPrivate[] = members.map(m => {
          const c = getConstraintsByMemberId(m.id);
          return {
            identity: { first_name: m.first_name, username: m.username, display_name: m.display_name, nickname: m.nickname },
            budget_usd:         c?.budget_usd ?? null,
            budget_stretch_usd: c?.budget_stretch_usd ?? null,
          };
        });

        const tallyStr = Object.entries(tally)
          .sort(([a], [b]) => parseInt(a) - parseInt(b))
          .map(([r, n]) => `Option ${r}: ${n} vote${n !== 1 ? 's' : ''}`)
          .join(' · ');

        const bookRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`book_it:${trip.id}`)
            .setLabel('Book it (demo)')
            .setStyle(ButtonStyle.Success),
        );

        await safeChannelSend(channel, {
          content: `✅ **Option ${winnerRank} wins!**\nTally: ${tallyStr}\nPress **Book it** to get your personalised mock quote by DM.`,
          components: [bookRow],
        }, membersPrivate);
      }
    } catch (err) {
      console.error('[TripService] Failed to post vote result:', err);
    }

    // DM each member with the result
    for (const m of eligible) {
      try {
        const user   = await this.client.users.fetch(m.discord_user_id);
        const dmChan = await user.createDM();
        await dmChan.send(FALLBACK_TEMPLATES.voteClosed(winnerRank));
      } catch {}
    }
  }

  private async _updateTripCard(trip: Trip): Promise<void> {
    // Re-fetch latest counts and the stored card message ID
    const freshTrip     = (await import('../db/queries/trips.js')).getTripById(trip.id);
    if (!freshTrip?.card_message_id) return;

    const { done, total } = countIntakeDone(trip.id);

    try {
      const channel = await this.client.channels.fetch(trip.channel_id) as TextBasedChannel | null;
      if (!channel) return;

      const cardMsg = await (channel as any).messages.fetch(freshTrip.card_message_id) as import('discord.js').Message;
      if (!cardMsg) return;

      const destinations = (hotelsData as any).destinations as Record<string, { name: string }>;
      const destName     = destinations[trip.destination]?.name ?? trip.destination;

      const embed = new EmbedBuilder()
        .setTitle(`✈️ Trip to ${destName}`)
        .setDescription(trip.rough_dates ? `📅 ${trip.rough_dates}` : null)
        .addFields(
          { name: 'Code',   value: `\`${trip.code}\``,            inline: true },
          { name: 'Status', value: `${done} of ${total} answered`, inline: true },
        )
        .setColor(0x3b82d4)
        .setFooter({ text: 'Press "Join trip" to join and answer a few quick questions privately.' });

      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`join_trip:${trip.code}`)
          .setLabel('Join trip')
          .setStyle(ButtonStyle.Primary),
      );

      // The trip card never contains member-specific data, but guard anyway
      // to be safe if destination names or codes somehow collide with member names.
      const members = getMembersForTrip(trip.id);
      const membersPrivate: MemberPrivate[] = members.map(m => {
        const c = getConstraintsByMemberId(m.id);
        return {
          identity: { first_name: m.first_name, username: m.username, display_name: m.display_name, nickname: m.nickname },
          budget_usd:         c?.budget_usd ?? null,
          budget_stretch_usd: c?.budget_stretch_usd ?? null,
        };
      });

      await safeMessageEdit(cardMsg, { embeds: [embed], components: [row] }, membersPrivate);
    } catch (err) {
      console.error('[TripService] Failed to update trip card:', err);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function constraintsRowToPartial(row: any): Partial<UnderstandResult> {
  return {
    home_city:              row.home_city ?? null,
    hard_unavailable:       row.hard_unavailable ? JSON.parse(row.hard_unavailable) : [],
    soft_unavailable:       row.soft_unavailable ? JSON.parse(row.soft_unavailable) : [],
    budget_usd:             row.budget_usd ?? null,
    budget_stretch_usd:     row.budget_stretch_usd ?? null,
    budget_includes_flight: (row.budget_includes_flight ?? 1) === 1,
    budget_preference:      row.budget_preference ?? null,
    wants:                  row.wants ? JSON.parse(row.wants) : [],
    avoid:                  row.avoid ? JSON.parse(row.avoid) : [],
    needs_followup:         row.needs_followup ? JSON.parse(row.needs_followup) : [],
    raw_notes:              row.raw_notes ?? '',
  };
}

function buildFollowUpPrompt(result: UnderstandResult): string | null {
  if (!result.home_city) return FALLBACK_TEMPLATES.intakeCity();
  if (result.needs_followup.includes('budget')) return FALLBACK_TEMPLATES.intakeBudget();
  if (result.needs_followup.includes('dates')) return FALLBACK_TEMPLATES.intakeDates();
  if (result.wants.length === 0) return FALLBACK_TEMPLATES.intakeWants();
  return null;
}
