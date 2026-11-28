/**
 * scheduler/scheduler.ts — deadline timers, nudge jobs, vote close logic
 *
 * Uses Node's native setInterval/setTimeout.
 * The TripService is injected so the scheduler never touches Discord directly.
 */

export interface SchedulerCallbacks {
  onIntakeDeadline(tripId: number): Promise<void>;
  onVoteDeadline(tripId: number): Promise<void>;
  nudgeIntakeStragglers(tripId: number): Promise<void>;
  nudgeNonVoters(tripId: number): Promise<void>;
}

interface ScheduledJob {
  timerId: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>;
  kind: 'timeout' | 'interval';
}

export class Scheduler {
  private readonly jobs = new Map<string, ScheduledJob>();
  private readonly callbacks: SchedulerCallbacks;

  constructor(callbacks: SchedulerCallbacks) {
    this.callbacks = callbacks;
  }

  // ---------------------------------------------------------------------------
  // Intake deadline
  // ---------------------------------------------------------------------------

  /**
   * Schedule a one-shot callback when the intake deadline fires.
   * Key: `intake:<tripId>`
   */
  scheduleIntakeDeadline(tripId: number, deadlineMs: number): void {
    const key   = `intake:${tripId}`;
    const delay = deadlineMs - Date.now();
    if (delay <= 0) {
      // Already past — fire immediately on the next tick
      void this.callbacks.onIntakeDeadline(tripId);
      return;
    }
    this.cancel(key);
    const timerId = setTimeout(() => {
      this.jobs.delete(key);
      void this.callbacks.onIntakeDeadline(tripId);
    }, delay);
    this.jobs.set(key, { timerId, kind: 'timeout' });
  }

  // ---------------------------------------------------------------------------
  // Nudge interval — DM non-responding members every 12h during intake
  // ---------------------------------------------------------------------------

  scheduleNudges(tripId: number, deadlineMs: number): void {
    const key              = `nudge:${tripId}`;
    const NUDGE_INTERVAL   = 12 * 60 * 60 * 1000; // 12 hours

    this.cancel(key);
    const timerId = setInterval(() => {
      if (Date.now() >= deadlineMs) {
        this.cancel(key);
        return;
      }
      void this.callbacks.nudgeIntakeStragglers(tripId);
    }, NUDGE_INTERVAL);
    this.jobs.set(key, { timerId, kind: 'interval' });
  }

  // ---------------------------------------------------------------------------
  // Vote deadline
  // ---------------------------------------------------------------------------

  scheduleVoteDeadline(tripId: number, deadlineMs: number): void {
    const key   = `vote:${tripId}`;
    const delay = deadlineMs - Date.now();
    if (delay <= 0) {
      void this.callbacks.onVoteDeadline(tripId);
      return;
    }
    this.cancel(key);
    const timerId = setTimeout(() => {
      this.jobs.delete(key);
      void this.callbacks.onVoteDeadline(tripId);
    }, delay);
    this.jobs.set(key, { timerId, kind: 'timeout' });
  }

  // ---------------------------------------------------------------------------
  // Vote reminder — one DM to non-voters, e.g. halfway through the vote
  // ---------------------------------------------------------------------------

  scheduleVoteNudge(tripId: number, atMs: number): void {
    const key   = `votenudge:${tripId}`;
    const delay = atMs - Date.now();
    this.cancel(key);
    if (delay <= 0) return;   // missed (e.g. bot was off): skip rather than nudge late
    const timerId = setTimeout(() => {
      this.jobs.delete(key);
      void this.callbacks.nudgeNonVoters(tripId);
    }, delay);
    this.jobs.set(key, { timerId, kind: 'timeout' });
  }

  // ---------------------------------------------------------------------------
  // Cancel
  // ---------------------------------------------------------------------------

  cancel(key: string): void {
    const job = this.jobs.get(key);
    if (!job) return;
    if (job.kind === 'timeout')  clearTimeout(job.timerId as ReturnType<typeof setTimeout>);
    if (job.kind === 'interval') clearInterval(job.timerId as ReturnType<typeof setInterval>);
    this.jobs.delete(key);
  }

  cancelAllForTrip(tripId: number): void {
    for (const prefix of ['intake', 'nudge', 'vote', 'votenudge']) {
      this.cancel(`${prefix}:${tripId}`);
    }
  }
}
