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
  type StringSelectMenuInteraction,
  type Message as DiscordMessage,
  type Client,
  type TextBasedChannel,
  MessageFlags,
} from 'discord.js';

import { assertTransition, decideIntakeAdvance, type TripStatus } from './stateMachine.js';
import { checkGroupMessage, type MemberPrivate } from './privacyGuard.js';

import { insertTrip, getTripById, getTripByCode, getTripByChannelId, getActiveTripByChannelId, updateTripStatus, updateTripDeadline, updateCardMessageId, updatePlanDates, deleteTrip, type Trip } from '../db/queries/trips.js';
import { insertMember, getMemberById, getMemberByDiscordId, getMembersForTrip, markIntakeDone, withdrawMember, countIntakeDone } from '../db/queries/members.js';
import { upsertConstraints, getConstraintsByMemberId, deleteConstraints, type Constraints, type ConstraintsInput } from '../db/queries/constraints.js';
import { insertOptions, getOptionsForTrip, clearOptions, type OptionInput } from '../db/queries/options.js';
import { castVote as dbCastVote, getVotesForTrip, getVoteTally, deleteVote } from '../db/queries/votes.js';
import { appendMessage, getRecentMessages, deleteMessages } from '../db/queries/messages.js';

import type { LLM } from '../ai/llm.js';
import { FALLBACK_TEMPLATES } from '../ai/prompts.js';
import type { UnderstandResult } from '../ai/schemas.js';

import { scoreHotels, type Hotel } from '../scoring/hotels.js';
import { estimatePerPerson, budgetLine, type MemberBudget, type FlightData } from '../scoring/budget.js';
import { commonDateWindows, pickTripDates, formatDay, type TripDatesPick } from '../scoring/dates.js';
import { parseTripWindow, addDays } from '../ai/dateRules.js';
import type { ScoredHotelOption } from '../ai/prompts.js';

import type { Scheduler } from '../scheduler/scheduler.js';
import { mergeConstraints, nextIntakeStep, OPTIONAL_QUESTION } from './intake.js';
import { quickRead } from '../ai/quickRead.js';
import { findImpossibleDates, reviewDateRanges, checkTripWindow, cheapestTripCost, judgeBudget, formatIso, reconcileIssues, blocksWholeTrip, priceHints, type CodeFlag } from './validate.js';
import { resolveDestination, destinationName as placeName, knownAirports, airportName, airportList } from '../data/places.js';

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
  applyFallbackChoice(params: FallbackChoiceParams): Promise<void>;
  createDemoTrip(params: CreateTripParams): Promise<void>;
  endTrip(params: EndTripParams): Promise<void>;
  // Called by the scheduler
  onIntakeDeadline(tripId: number): Promise<void>;
  onVoteDeadline(tripId: number): Promise<void>;
  nudgeIntakeStragglers(tripId: number): Promise<void>;
  nudgeNonVoters(tripId: number): Promise<void>;
}

// ---------------------------------------------------------------------------
// Param types
// ---------------------------------------------------------------------------

export interface CreateTripParams {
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

export interface EndTripParams {
  channelId:   string;
  requesterId: string;
  interaction: ChatInputCommandInteraction;
}

export interface FallbackChoiceParams {
  memberId:      number;
  field:         'city' | 'budget';
  value:         string;
  discordUserId: string;
  /** Already acknowledged with deferUpdate() by the handler. */
  interaction:   StringSelectMenuInteraction;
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
    const { guildId, channelId, organiserId, roughDates, deadlineStr, interaction } = params;

    // Validate destination: accepts a code ("TYO") or a name ("Tokyo", "los angeles")
    const destinations = (hotelsData as any).destinations as Record<string, { name: string }>;
    const resolved = resolveDestination(params.destination);
    if (!resolved) {
      await interaction.editReply(`Unknown destination "${params.destination}". Start typing a city and pick one of the suggestions (${Object.keys(destinations).length} available).`);
      return;
    }
    const destination = resolved;

    // Dates that can't be real ("Dec 18–34", in the past, ending before they start)
    const today = new Date().toISOString().slice(0, 10);
    const dateProblem = checkTripWindow(roughDates, parseTripWindow(roughDates, today), today);
    if (dateProblem) {
      await interaction.editReply(`Those trip dates don't work: ${dateProblem} Try something like "Dec 18–31".`);
      return;
    }

    // One active trip per channel, so /status, /advance and /forgetme are never ambiguous
    const active = getActiveTripByChannelId(channelId);
    if (active) {
      await interaction.editReply(`There's already an active trip in this channel (code \`${active.code}\`). The organiser can end it with /endtrip.`);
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

    // Show "Relay is typing..." while the model works (no-op if unsupported)
    try { await (message.channel as any)?.sendTyping?.(); } catch {}

    // Try AI understand(); fall back to asking the member to rephrase
    const aiResult = await this.llm.understand({
      userMessage:      text,
      knownConstraints,
      recentMessages:   history,
      context: {
        today:           new Date().toISOString().slice(0, 10),
        tripDestination: placeName(trip.destination),
        tripDates:       trip.rough_dates,
        airports:        airportList(),
        prices:          priceHints(trip.destination, getMembersForTrip(trip.id).filter(m => !m.withdrawn).length),
      },
    });

    // If the AI is unavailable, plain code still reads a clear city, budget or wishes
    let result = aiResult ?? quickRead(text);

    // A day that doesn't exist ("Dec 34", "Feb 30"): keep the rest of the
    // message, but ignore its dates (the AI may have guessed a "nearby" day)
    const today = new Date().toISOString().slice(0, 10);
    // Code's own checks (the double check on the AI); each flag has a type
    const flags: CodeFlag[] = [];
    const impossible = findImpossibleDates(text, today);
    if (impossible.length) {
      flags.push({ type: 'impossible_date', message: `⚠️ ${impossible.join(' and ')} isn't a real date, so I didn't save any dates from that message. Which day did you mean?` });
      if (result) result = { ...result, hard_unavailable: [], soft_unavailable: [] };
    }
    // The AI flagged a day that doesn't exist which code didn't recognise: don't trust any dates from it
    if (result && !impossible.length && result.issues?.some(i => i.type === 'impossible_date')) {
      result = { ...result, hard_unavailable: [], soft_unavailable: [] };
    }
    if (!result && impossible.length) {
      await message.reply(flags[0].message);
      appendMessage(member.id, 'out', flags[0].message);
      return;
    }
    if (!aiResult && result) console.warn(`[TripService] AI unavailable; read member ${member.id}'s message with the plain-code reader`);

    if (!result) {
      // Second failure (understand() already retried once internally).
      // Switch this member to structured button/select-menu intake.
      console.error(`[TripService] LLM understand() failed twice for member ${member.id} — switching to structured fallback`);

      // City and budget already collected (by AI or menus): this message is the
      // dates answer. Finish intake without the AI so the member is never stuck.
      if (existing?.home_city && budgetCollected(existing)) {
        await this._finishIntakeWithoutAI(member, trip, existing, text, (p) => message.reply(p as any));
        return;
      }
      await this._sendStructuredIntakeFallback(member, (p) => message.reply(p as any), true);
      return;
    }

    // Handle pure questions — never reveal other members' data
    if (result.intent === 'question') {
      const reply = "Great question! I can't share other members' plans — everyone's input is private. I'll share options once everyone has answered.";
      await message.reply(reply);
      appendMessage(member.id, 'out', reply);
      return;
    }

    // Merge with what we already knew (plain code, so nothing earlier is lost)
    const merged = mergeConstraints(knownConstraints, result);

    // Dates already past or outside the trip can't affect it: drop them and say so
    const window = parseTripWindow(trip.rough_dates, today);
    for (const key of ['hard_unavailable', 'soft_unavailable'] as const) {
      const { keep, past, outside } = reviewDateRanges(merged[key], today, window);
      merged[key] = keep;
      const fmt = (r: [string, string]) => r[0] === r[1] ? formatIso(r[0]) : `${formatIso(r[0])}–${formatIso(r[1])}`;
      if (past.length) flags.push({ type: 'past_date', message: `${past.map(fmt).join(', ')} ${past.length === 1 ? 'is' : 'are'} already in the past, so I left ${past.length === 1 ? 'it' : 'them'} out.` });
      if (outside.length && window) flags.push({ type: 'outside_trip', message: `${outside.map(fmt).join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside the trip dates (${formatIso(window.start)}–${formatIso(window.end)}), so ${outside.length === 1 ? 'it' : 'they'} won't matter.` });
    }

    // Every day of the trip blocked: nothing can be planned
    if (blocksWholeTrip(merged.hard_unavailable, window) && window) {
      flags.push({ type: 'contradiction', message: `⚠️ That blocks every day of the trip (${formatIso(window.start)}–${formatIso(window.end)}). Which days can you actually do?` });
    }

    // Budget sanity: nonsense amounts are not saved; too-low ones are saved with a private warning
    const groupSize = getMembersForTrip(trip.id).filter(m => !m.withdrawn).length;
    const floor = cheapestTripCost(trip.destination, merged.home_city, groupSize, merged.budget_includes_flight);
    if (result.budget_usd != null || result.budget_stretch_usd != null) {
      const verdict = judgeBudget(merged.budget_usd, merged.budget_stretch_usd, floor, placeName(trip.destination));
      if (verdict.kind === 'nonsense') {
        merged.budget_usd = knownConstraints?.budget_usd ?? null;
        merged.budget_stretch_usd = knownConstraints?.budget_stretch_usd ?? null;
        flags.push({ type: 'unrealistic_budget', message: verdict.message });
      } else if (verdict.kind === 'too_low') {
        flags.push({ type: 'unrealistic_budget', message: verdict.message });
      }
    }

    // Double check: combine the AI's flags with code's; code has the last word
    const best = merged.budget_usd == null ? null : Math.max(merged.budget_usd, merged.budget_stretch_usd ?? 0);
    const { notes, audit } = reconcileIssues(flags, aiResult?.issues ?? [], { best, floor });
    for (const a of audit) {
      if (a.ai !== a.code) console.info(`[Check] ${a.type}: AI ${a.ai ? 'flagged' : 'missed'}, code ${a.code ? 'flagged' : 'did not'} -> showed ${a.shown}`);
    }

    // A city we have no flight prices for: ask them to pick the nearest airport
    let unknownCity: string | null = null;
    if (merged.home_city && !knownAirports().includes(merged.home_city)) {
      unknownCity = merged.home_city;
      merged.home_city = null;
    }

    upsertConstraints({
      member_id:              member.id,
      home_city:              merged.home_city,
      hard_unavailable:       JSON.stringify(merged.hard_unavailable),
      soft_unavailable:       JSON.stringify(merged.soft_unavailable),
      budget_usd:             merged.budget_usd,
      budget_stretch_usd:     merged.budget_stretch_usd,
      budget_includes_flight: merged.budget_includes_flight ? 1 : 0,
      budget_preference:      merged.budget_preference,
      wants:                  JSON.stringify(merged.wants),
      avoid:                  JSON.stringify(merged.avoid),
      needs_followup:         JSON.stringify([]),
      raw_notes:              merged.raw_notes,
    });

    const notePrefix = notes.length ? notes.join('\n') + '\n\n' : '';
    const reply = (msg: string | Record<string, unknown>) => message.reply(
      (typeof msg === 'string' ? notePrefix + msg : { ...msg, content: notePrefix + String((msg as any).content ?? '') }) as any);

    if (unknownCity) {
      const msg = `I don't have flight prices from **${unknownCity}** in our demo data yet. Pick the closest airport:`;
      await reply({ content: msg, components: [citySelectRow(member.id)] });
      appendMessage(member.id, 'out', msg);
      await this._updateTripCard(trip);
      return;
    }

    const askedOptional = history.some(m => m.direction === 'out' && m.text === OPTIONAL_QUESTION);
    const step = nextIntakeStep(merged, askedOptional);

    if (step === 'done') {
      markIntakeDone(member.id);
      const doneMsg = FALLBACK_TEMPLATES.intakeDone();
      await reply(doneMsg);
      appendMessage(member.id, 'out', doneMsg);
      await this._checkAdvanceToOptions(trip);
    } else {
      const ask = step === 'home_city' ? FALLBACK_TEMPLATES.intakeCity()
                : step === 'budget'    ? FALLBACK_TEMPLATES.intakeBudget()
                : OPTIONAL_QUESTION;
      await reply(ask);
      appendMessage(member.id, 'out', ask);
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

    await this._updateTripCard(trip);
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

    await this._updateTripCard(trip);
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
      // Voting never opened, usually because posting the options failed:
      // post them again, then open the vote.
      const options = getOptionsForTrip(trip.id) as unknown as OptionInput[];
      const posted  = options.length > 0
        && await this._postOptionsToChannel(trip, options, getMembersForTrip(trip.id));
      if (posted) {
        this._openVoting(trip);
        await this._updateTripCard(trip);
        await interaction.editReply('Options posted and voting is now open.');
      } else {
        await interaction.editReply("I couldn't post the options in this channel. Check that I can send messages here, then try /advance again.");
      }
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

    // Someone leaving can mean everyone remaining has now answered or voted
    if (trip.status === 'intake') await this._checkAdvanceToOptions(trip);
    if (trip.status === 'voting') await this._checkVoteClose(trip);
  }

  // ---- sendMockBooking (M4) ------------------------------------------------

  async sendMockBooking(params: MockBookingParams): Promise<void> {
    const { tripId, discordUserId } = params;

    const trip = (await import('../db/queries/trips.js')).getTripById(tripId);
    if (!trip || trip.status !== 'decided') return;

    const options    = getOptionsForTrip(tripId);
    const winnerRank = computeWinnerRank(trip);
    const winner     = options.find(o => o.rank === winnerRank) ?? options[0];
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

    const datesStr = trip.plan_start && trip.plan_end
      ? `${formatDay(trip.plan_start)} – ${formatDay(trip.plan_end)} (${winner.nights} nights)`
      : `${winner.nights} nights`;
    const mockQuote = [
      `📋 **Mock Booking Quote — ${winner.hotel_name}, ${winner.area}, ${destinationName(trip.destination)}**`,
      `📅 Dates: ${datesStr}`,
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
      if (isDemoId(m.discord_user_id)) continue;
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
   * Structured, AI-free intake used when understand() fails. Asks one thing at
   * a time: home city (select menu), then budget (select menu), then dates
   * (plain text: "none" or a short note). Each menu choice is handled by
   * applyFallbackChoice(), which calls this again for the next step.
   */
  private async _sendStructuredIntakeFallback(
    member: import('../db/queries/members.js').Member,
    send: (payload: string | Record<string, unknown>) => Promise<unknown>,
    firstTime: boolean,
  ): Promise<void> {
    const existing = getConstraintsByMemberId(member.id);
    const intro = firstTime ? "I had trouble reading that. Let's go step by step. " : '';

    // --- Step 1: home city ---
    if (!existing?.home_city) {
      const citySelect = new StringSelectMenuBuilder()
        .setCustomId(`fallback_city:${member.id}`)
        .setPlaceholder('Pick your departure city')
        .addOptions(
          knownIataCodes().map(iata =>
            new StringSelectMenuOptionBuilder().setLabel(cityLabel(iata)).setValue(iata),
          ),
        );
      const reply = `${intro}**Which city will you fly from?**`;
      await send({ content: reply, components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(citySelect)] });
      appendMessage(member.id, 'out', reply);
      return;
    }

    // --- Step 2: budget ---
    if (!budgetCollected(existing)) {
      const budgetSelect = new StringSelectMenuBuilder()
        .setCustomId(`fallback_budget:${member.id}`)
        .setPlaceholder('Pick a rough budget (flights + hotel)')
        .addOptions(
          BUDGET_BUCKETS.map(b => new StringSelectMenuOptionBuilder().setLabel(b.label).setValue(b.value)),
        );
      const reply = `${intro}**What's your rough total budget, including flights?** Only you see this.`;
      await send({ content: reply, components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(budgetSelect)] });
      appendMessage(member.id, 'out', reply);
      return;
    }

    // --- Step 3: dates (free text, finished without AI if needed) ---
    const reply = `${intro}Last one: **any dates you can't travel?** Reply **none**, or something like "can't do Dec 24–25".`;
    await send(reply);
    appendMessage(member.id, 'out', reply);
  }

  /**
   * Finish intake for a member whose city and budget are known, using their
   * dates answer as-is. "none"/"anytime" means no blocked dates; anything else
   * is saved to raw_notes (not parsed) so nothing they said is lost.
   */
  private async _finishIntakeWithoutAI(
    member: import('../db/queries/members.js').Member,
    trip: Trip,
    existing: Constraints,
    text: string,
    send: (payload: string | Record<string, unknown>) => Promise<unknown>,
  ): Promise<void> {
    const input = constraintsInputFromRow(member.id, existing);
    input.needs_followup = JSON.stringify([]);
    let reply: string;
    if (NO_DATES_RE.test(text)) {
      reply = FALLBACK_TEMPLATES.intakeDone();
    } else {
      input.raw_notes = [existing.raw_notes, `dates (unparsed): ${text}`].filter(Boolean).join('\n');
      reply = `Noted. I couldn't read exact dates from that, so I saved your note as written. ${FALLBACK_TEMPLATES.intakeDone()}`;
    }
    upsertConstraints(input);
    markIntakeDone(member.id);
    await send(reply);
    appendMessage(member.id, 'out', reply);
    await this._checkAdvanceToOptions(trip);
    await this._updateTripCard(trip);
  }

  // ---- applyFallbackChoice ---------------------------------------------------

  async applyFallbackChoice(params: FallbackChoiceParams): Promise<void> {
    const { memberId, field, value, discordUserId, interaction } = params;

    const member = getMemberById(memberId);
    if (!member || member.discord_user_id !== discordUserId || member.withdrawn) {
      await interaction.followUp({ content: "This menu isn't for you, or you've left the trip." }).catch(() => {});
      return;
    }
    const trip = getTripById(member.trip_id);
    if (!trip || trip.status !== 'intake') {
      await interaction.editReply({ content: FALLBACK_TEMPLATES.constraintsLocked(), components: [] });
      return;
    }

    const existing = getConstraintsByMemberId(member.id);
    const input = constraintsInputFromRow(member.id, existing);
    let confirm: string;

    if (field === 'city') {
      if (!knownIataCodes().includes(value)) {
        await interaction.followUp({ content: "I don't know that city. Please pick one from the list." });
        return;
      }
      input.home_city = value;
      confirm = `✅ Flying from **${cityLabel(value)}**.`;
    } else {
      if (value === 'skip') {
        input.budget_usd = null;
        input.budget_preference = BUDGET_NOT_SHARED;
        confirm = "✅ No problem, we'll plan without a budget for you.";
      } else {
        const amount = Number(value);
        if (!Number.isFinite(amount) || amount <= 0) {
          await interaction.followUp({ content: 'Please pick a budget from the list.' });
          return;
        }
        input.budget_usd = amount;
        input.budget_includes_flight = 1;
        if (input.budget_preference === BUDGET_NOT_SHARED) input.budget_preference = null;
        const label = BUDGET_BUCKETS.find(b => b.value === value)?.label ?? `$${amount}`;
        confirm = `✅ Budget: **${label}**, including flights.`;
      }
    }

    upsertConstraints(input);
    appendMessage(member.id, 'in', `[menu] ${field}: ${value}`);

    // Replace the menu with a confirmation so it can't be used twice
    await interaction.editReply({ content: confirm, components: [] });

    // Ask the next question in the same DM
    const dm = await interaction.user.createDM();
    await this._sendStructuredIntakeFallback(member, (p) => dm.send(p as any), false);
    await this._updateTripCard(trip);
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

    // Plan for members who finished intake (others are left out of scoring, per spec)
    const allMembers = getMembersForTrip(trip.id);
    const active     = allMembers.filter(m => !m.withdrawn);
    const finished   = active.filter(m => m.intake_done);
    const members    = finished.length > 0 ? finished : active;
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

    // Dates that work for everyone, from the trip's date range and each
    // member's blocked days. Nights come from the chosen dates.
    const { datePlan, tripWindow } = this._planDates(trip, members);
    const nights = datePlan?.nights ?? 5;
    updatePlanDates(trip.id, datePlan?.range[0] ?? null, datePlan?.range[1] ?? null);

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
    if (!proposed) console.error(`[TripService] propose() failed for trip ${trip.id}; using plain trade-off text`);
    const optionCount = Math.min(3, topFive.length, Math.max(2, proposed?.options.length ?? 3));
    const shown = topFive.slice(0, optionCount);
    const cheapestTotal = Math.min(...shown.map(o => o.estGroupTotalUsd));
    const finalOptions: OptionInput[] = shown.map((s, i) => {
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
        tradeoff_text:  aiOpt?.tradeoff_text ?? plainTradeoff(s.hotel, s.estGroupTotalUsd, cheapestTotal),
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

    // Post options to group channel, then open the vote. If the post failed,
    // stay in 'options' so the organiser can retry with /advance.
    const dateLine = tripWindow === null ? ''
      : datePlan
        ? `📅 **Dates that work for everyone:** ${formatDay(datePlan.range[0])} – ${formatDay(datePlan.range[1])} (${datePlan.nights} night${datePlan.nights === 1 ? '' : 's'})`
          + (datePlan.softConflictDays > 0 ? `\n_Some of these days aren't ideal for one or more people, but nobody is blocked._` : '')
        : `📅 **No dates in ${formatDay(tripWindow.start)} – ${formatDay(tripWindow.end)} work for everyone.** Prices below assume ${nights} nights; the organiser may want to widen the dates.`;
    const posted = await this._postOptionsToChannel(trip, finalOptions, allMembers, nothingFits, dateLine);
    if (posted) {
      this._openVoting(trip);
      await this._updateTripCard(trip);
    }

    // DM each member their personal budget line
    for (const m of members) {
      if (isDemoId(m.discord_user_id)) continue;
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

  /** Switch a trip to 'voting' and start the vote deadline (stored, so it survives restarts). */
  private _openVoting(trip: Trip): void {
    updateTripStatus(trip.id, 'voting');
    const voteDeadline = Date.now() + VOTE_WINDOW_MS;
    updateTripDeadline(trip.id, voteDeadline);
    this.scheduler.scheduleVoteDeadline(trip.id, voteDeadline);
    this.scheduler.scheduleVoteNudge(trip.id, voteDeadline - VOTE_WINDOW_MS / 2);
    this._castDemoVotes(trip.id);
  }

  // ---- createDemoTrip (/demo) ---------------------------------------------

  /**
   * A normal trip plus four sample travellers who have already answered, so
   * one person can run the whole flow: join as the fifth traveller, get
   * options, vote. Sample travellers vote 1, 2, 1, 2 once voting opens, so the
   * real person's vote decides it.
   */
  async createDemoTrip(params: CreateTripParams): Promise<void> {
    await this.createTrip(params);
    const trip = getActiveTripByChannelId(params.channelId);
    if (!trip || trip.organiser_id !== params.organiserId || getMembersForTrip(trip.id).length > 0) return;

    const window = parseTripWindow(trip.rough_dates, new Date().toISOString().slice(0, 10));
    const day = (offset: number) => window ? addDays(window.start, offset) : null;
    const end = (offset: number) => window ? addDays(window.end, -offset) : null;
    const range = (a: string | null, b: string | null) => (a && b ? [[a, b]] : []);

    const samples = [
      { name: 'Maya',  home: 'SEA', budget: 1800, hard: range(day(0), day(1)), soft: [], wants: ['food'],      avoid: [] },
      { name: 'Leo',   home: 'ORD', budget: 2200, hard: range(end(3), end(0)), soft: [], wants: ['nightlife'], avoid: [] },
      { name: 'Priya', home: 'JFK', budget: 2500, hard: [], soft: range(day(6), day(7)), wants: ['museums'],  avoid: ['hostel'] },
      { name: 'Sam',   home: 'AUS', budget: 1600, hard: [], soft: [], wants: ['kitchen'],   avoid: [] },
    ];
    for (const sm of samples) {
      const m = insertMember({
        trip_id: trip.id, discord_user_id: `${DEMO_PREFIX}${sm.name.toLowerCase()}`,
        first_name: sm.name, username: `demo_${sm.name.toLowerCase()}`, display_name: sm.name, nickname: null,
        intake_done: 0, withdrawn: 0,
      } as any);
      upsertConstraints({
        member_id: m.id, home_city: sm.home,
        hard_unavailable: JSON.stringify(sm.hard), soft_unavailable: JSON.stringify(sm.soft),
        budget_usd: sm.budget, budget_stretch_usd: null, budget_includes_flight: 1, budget_preference: null,
        wants: JSON.stringify(sm.wants), avoid: JSON.stringify(sm.avoid), needs_followup: JSON.stringify([]),
        raw_notes: 'sample traveller (demo)',
      });
      markIntakeDone(m.id);
    }
    await this._updateTripCard(trip);
    await params.interaction.followUp({
      content: '🧪 **Demo trip ready.** Four sample travellers have already answered. Press **Join trip** to be the fifth, answer in DMs, and the options will post when you finish. The sample travellers split their votes, so yours decides. End it any time with /endtrip.',
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
  }

  /** Sample travellers vote one by one, a couple of seconds apart. */
  private _castDemoVotes(tripId: number): void {
    const demo = getMembersForTrip(tripId).filter(m => isDemoId(m.discord_user_id) && !m.withdrawn);
    const optionCount = getOptionsForTrip(tripId).length;
    if (demo.length === 0 || optionCount === 0) return;
    demo.forEach((m, i) => {
      setTimeout(async () => {
        const trip = getTripById(tripId);
        if (!trip || trip.status !== 'voting') return;
        dbCastVote(tripId, m.id, (i % Math.min(2, optionCount)) + 1);
        await this._updateTripCard(trip);
        await this._checkVoteClose(trip);
      }, DEMO_VOTE_DELAY_MS * (i + 1));
    });
  }

  // ---- endTrip (/endtrip) -----------------------------------------------------

  async endTrip(params: EndTripParams): Promise<void> {
    const { channelId, requesterId, interaction } = params;
    const trip = getActiveTripByChannelId(channelId) ?? getTripByChannelId(channelId);
    if (!trip) {
      await interaction.editReply('There is no trip in this channel.');
      return;
    }
    if (trip.organiser_id !== requesterId) {
      await interaction.editReply('Only the trip organiser can end the trip.');
      return;
    }
    this.scheduler.cancelAllForTrip(trip.id);

    // Turn the card into a closed notice, then delete the trip and everyone's answers
    try {
      if (trip.card_message_id) {
        const channel = await this.client.channels.fetch(trip.channel_id) as TextBasedChannel | null;
        const card = await (channel as any)?.messages.fetch(trip.card_message_id);
        await card?.edit({
          embeds: [new EmbedBuilder().setTitle(`✈️ Trip to ${destinationName(trip.destination)} (ended)`)
            .setDescription('The organiser ended this trip. Everyone\'s answers have been deleted.').setColor(0x6b7280)],
          components: [],
        });
      }
    } catch {}
    deleteTrip(trip.id);
    await interaction.editReply(`Trip \`${trip.code}\` ended and all its answers deleted. You can start a new one with /newtrip or /demo.`);
  }

  /** Choose trip dates nobody is blocked on, within the organiser's date range. */
  private _planDates(trip: Trip, members: Array<{ id: number }>): { datePlan: TripDatesPick | null; tripWindow: { start: string; end: string } | null } {
    const tripWindow = parseTripWindow(trip.rough_dates, new Date().toISOString().slice(0, 10));
    if (!tripWindow) return { datePlan: null, tripWindow: null };
    const constraints = members.map(m => {
      const c = getConstraintsByMemberId(m.id);
      return {
        memberId:         m.id,
        hard_unavailable: c?.hard_unavailable ? JSON.parse(c.hard_unavailable) : [],
        soft_unavailable: c?.soft_unavailable ? JSON.parse(c.soft_unavailable) : [],
      };
    });
    const { available, softConflicts } = commonDateWindows(constraints, [tripWindow.start, tripWindow.end]);
    return { datePlan: pickTripDates(available, softConflicts, 7), tripWindow };
  }

  // ---- nudgeNonVoters (scheduler, halfway through the vote) -----------------

  async nudgeNonVoters(tripId: number): Promise<void> {
    const trip = getTripById(tripId);
    if (!trip || trip.status !== 'voting') return;
    const voted = new Set(getVotesForTrip(tripId).map(v => v.member_id));
    const hoursLeft = trip.deadline ? Math.max(1, Math.round((trip.deadline - Date.now()) / 3_600_000)) : null;
    const msg = `⏰ Reminder: the vote for the trip to **${destinationName(trip.destination)}** is still open`
      + (hoursLeft ? ` (about ${hoursLeft} hour${hoursLeft === 1 ? '' : 's'} left)` : '')
      + `. Use the buttons in the trip channel, or reply **1**, **2** or **3** here.`;
    for (const m of getMembersForTrip(tripId)) {
      if (isDemoId(m.discord_user_id)) continue;
      if (m.withdrawn || voted.has(m.id)) continue;
      try {
        const user = await this.client.users.fetch(m.discord_user_id);
        await (await user.createDM()).send(msg);
      } catch {}
    }
  }

  private async _postOptionsToChannel(trip: Trip, options: OptionInput[], members: any[], nothingFitsEveryone = false, dateLine = ''): Promise<boolean> {
    try {
      const channel = await this.client.channels.fetch(trip.channel_id) as TextBasedChannel | null;
      if (!channel) return false;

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
      const content = `🗳️ **Options for your trip to ${destinationName(trip.destination)}:**\n${dateLine ? `${dateLine}\n` : ''}\n${lines.join('\n\n')}${budgetNote}\n\nVote below (your choice is private — the channel only shows the tally).`;

      const sent = await safeChannelSend(channel, { content, components: [rows] }, membersPrivate);
      return sent !== null;
    } catch (err) {
      console.error('[TripService] Failed to post options to channel:', err);
      return false;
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
    const winnerRank = computeWinnerRank(trip)!;

    updateTripStatus(trip.id, 'decided');
    this.scheduler.cancelAllForTrip(trip.id);
    await this._updateTripCard(trip);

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
      if (isDemoId(m.discord_user_id)) continue;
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
    const stage = freshTrip.status;
    let statusText: string;
    if (stage === 'intake') {
      statusText = `${done} of ${total} answered`;
    } else if (stage === 'options') {
      statusText = 'Preparing options…';
    } else if (stage === 'voting') {
      const eligible = getMembersForTrip(trip.id).filter(m => !m.withdrawn).length;
      statusText = `🗳️ ${getVotesForTrip(trip.id).length} of ${eligible} voted`;
    } else {
      statusText = '✅ Decided';
    }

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
          { name: 'Status', value: statusText, inline: true },
        )
        .setColor(0x3b82d4)
        .setFooter({ text: stage === 'intake'
          ? 'Press "Join trip" to join and answer a few quick questions privately.'
          : 'Votes are private; this card only shows the count.' });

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

      // Joining only makes sense during intake
      await safeMessageEdit(cardMsg, { embeds: [embed], components: stage === 'intake' ? [row] : [] }, membersPrivate);
    } catch (err) {
      console.error('[TripService] Failed to update trip card:', err);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Sample travellers created by /demo have IDs like "demo:maya"; they get no DMs. */
const DEMO_PREFIX = 'demo:';
const isDemoId = (id: string) => id.startsWith(DEMO_PREFIX);
const DEMO_VOTE_DELAY_MS = Number(process.env.DEMO_VOTE_DELAY_MS ?? 2000);

/** Most votes wins; a tie goes to the organiser's vote, else the lowest option number. */
function computeWinnerRank(trip: Trip): number | null {
  const tally = getVoteTally(trip.id);
  const entries = Object.entries(tally);
  if (entries.length === 0) return null;
  const max = Math.max(...Object.values(tally));
  const winners = entries.filter(([, n]) => n === max).map(([r]) => parseInt(r, 10)).sort((a, b) => a - b);
  if (winners.length > 1) {
    const org = getMembersForTrip(trip.id).find(m => m.discord_user_id === trip.organiser_id);
    const orgVote = org ? getVotesForTrip(trip.id).find(v => v.member_id === org.id) : undefined;
    if (orgVote && winners.includes(orgVote.option_rank)) return orgVote.option_rank;
  }
  return winners[0];
}

/** How long a vote stays open after options are posted. */
export const VOTE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** "LAX" -> "Los Angeles" (falls back to the code). */
function destinationName(code: string): string {
  return placeName(code);
}

/** Trade-off line used when the AI can't write one. Never repeats the total. */
function plainTradeoff(hotel: Hotel, total: number, cheapest: number): string {
  const price = total === cheapest
    ? 'The cheapest of these options'
    : `About $${Math.round(total - cheapest)} more than the cheapest option`;
  const tags = (hotel.tags ?? []).slice(0, 3).join(', ');
  return tags ? `${price}; good for ${tags}.` : `${price}.`;
}

// ---------------------------------------------------------------------------
// Structured-fallback helpers
// ---------------------------------------------------------------------------

const BUDGET_NOT_SHARED = 'not_shared';

const BUDGET_BUCKETS = [
  { label: 'Under $1,000',       value: '900'  },
  { label: '$1,000 – $1,500',    value: '1250' },
  { label: '$1,500 – $2,000',    value: '1750' },
  { label: '$2,000 – $3,000',    value: '2500' },
  { label: 'Over $3,000',        value: '3500' },
  { label: "I'd rather not say", value: 'skip' },
] as const;

/** "none", "no", "anytime", "flexible"... = no blocked dates. */
const NO_DATES_RE = /^\s*(none|no|nope|nothing|n\/a|na|any ?time|any ?date|all good|i'?m flexible|flexible|whenever)\b/i;

function budgetCollected(row: Constraints | undefined): boolean {
  return !!row && (row.budget_usd != null || row.budget_preference != null);
}

const knownIataCodes = knownAirports;
const cityLabel      = airportName;

/** The "pick your departure city" menu for one member. */
function citySelectRow(memberId: number): ActionRowBuilder<StringSelectMenuBuilder> {
  const select = new StringSelectMenuBuilder()
    .setCustomId(`fallback_city:${memberId}`)
    .setPlaceholder('Pick your departure city')
    .addOptions(knownAirports().map(code =>
      new StringSelectMenuOptionBuilder().setLabel(airportName(code)).setValue(code)));
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select);
}

/** Full ConstraintsInput from an existing row (or empty defaults). */
function constraintsInputFromRow(memberId: number, row: Constraints | undefined): ConstraintsInput {
  return {
    member_id:              memberId,
    home_city:              row?.home_city ?? null,
    hard_unavailable:       row?.hard_unavailable ?? JSON.stringify([]),
    soft_unavailable:       row?.soft_unavailable ?? JSON.stringify([]),
    budget_usd:             row?.budget_usd ?? null,
    budget_stretch_usd:     row?.budget_stretch_usd ?? null,
    budget_includes_flight: row?.budget_includes_flight ?? 1,
    budget_preference:      row?.budget_preference ?? null,
    wants:                  row?.wants ?? JSON.stringify([]),
    avoid:                  row?.avoid ?? JSON.stringify([]),
    needs_followup:         row?.needs_followup ?? JSON.stringify([]),
    raw_notes:              row?.raw_notes ?? null,
  };
}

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

