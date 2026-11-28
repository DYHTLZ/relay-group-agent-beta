import type { UnderstandResult, ProposeResult, SpeakResult } from './schemas.js';
import type { ScoredHotelOption, AnonymisedConstraint, SpeakFacts, UnderstandContext } from './prompts.js';

// ---------------------------------------------------------------------------
// LLM interface — all AI implementations satisfy this contract
// ---------------------------------------------------------------------------

export interface LLMUnderstandInput {
  userMessage: string;
  knownConstraints: Partial<UnderstandResult> | null;
  recentMessages: Array<{ direction: 'in' | 'out'; text: string }>;
  /** Trip dates, today's date and known airports, so dates and cities resolve correctly. */
  context?: UnderstandContext;
}

export interface LLMProposeInput {
  destination: string;
  nights: number;
  groupSize: number;
  constraints: AnonymisedConstraint[];
  scoredOptions: ScoredHotelOption[];
}

export interface LLMSpeakInput {
  purpose: string;
  facts: SpeakFacts;
}

export interface LLM {
  /**
   * Load the model at startup. Never throws; logs warnings on failure.
   */
  warmup(): Promise<void>;

  /**
   * Parse a traveller's DM into structured constraints.
   * Retries once on Zod validation failure; on second failure returns null
   * (caller should use fallback / ask user to rephrase).
   */
  understand(input: LLMUnderstandInput): Promise<UnderstandResult | null>;

  /**
   * Choose 2–3 options from a scored shortlist and write trade-off text.
   */
  propose(input: LLMProposeInput): Promise<ProposeResult | null>;

  /**
   * Write a friendly message from a list of approved facts.
   */
  speak(input: LLMSpeakInput): Promise<string | null>;
}
