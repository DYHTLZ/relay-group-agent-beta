/**
 * trip/stateMachine.ts — valid status transitions for a trip
 *
 * Plain code makes every transition decision. No I/O here.
 */

export type TripStatus = 'intake' | 'options' | 'voting' | 'decided';

/** All valid forward transitions. */
const TRANSITIONS: Record<TripStatus, TripStatus | null> = {
  intake:  'options',
  options: 'voting',
  voting:  'decided',
  decided: null,
};

/** Returns the next status if the transition is valid, or null if already terminal. */
export function nextStatus(current: TripStatus): TripStatus | null {
  return TRANSITIONS[current];
}

/** Returns true if advancing from `current` to `next` is a valid move. */
export function canTransition(current: TripStatus, next: TripStatus): boolean {
  return TRANSITIONS[current] === next;
}

/** Throw if the transition is not valid. */
export function assertTransition(current: TripStatus, next: TripStatus): void {
  if (!canTransition(current, next)) {
    throw new Error(`Invalid trip transition: ${current} → ${next}`);
  }
}

/**
 * Decide whether to advance to `options` given the intake completion state.
 *
 * Rules (from spec):
 * - Advance immediately if all active members have finished intake.
 * - At deadline: advance if ≥ 2 members have answered.
 * - At deadline with < 2 answers: extend the deadline 24h and return 'extend'.
 */
export type AdvanceDecision =
  | { action: 'advance' }
  | { action: 'wait' }
  | { action: 'extend'; reason: string };

export function decideIntakeAdvance(
  doneCount: number,
  totalCount: number,
  deadlineReached: boolean,
): AdvanceDecision {
  if (totalCount === 0) return { action: 'wait' };

  // All answered — advance immediately
  if (doneCount === totalCount) return { action: 'advance' };

  // Deadline reached
  if (deadlineReached) {
    if (doneCount >= 2) return { action: 'advance' };
    return {
      action: 'extend',
      reason: `Only ${doneCount} of ${totalCount} members have answered. Extending the deadline by 24 hours.`,
    };
  }

  return { action: 'wait' };
}
