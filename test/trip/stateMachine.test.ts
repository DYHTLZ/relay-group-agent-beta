import { describe, it, expect } from 'vitest';
import {
  nextStatus,
  canTransition,
  assertTransition,
  decideIntakeAdvance,
  type TripStatus,
} from '../../src/trip/stateMachine.js';

describe('nextStatus', () => {
  it('intake → options', () => expect(nextStatus('intake')).toBe('options'));
  it('options → voting', () => expect(nextStatus('options')).toBe('voting'));
  it('voting → decided', () => expect(nextStatus('voting')).toBe('decided'));
  it('decided → null (terminal)', () => expect(nextStatus('decided')).toBeNull());
});

describe('canTransition', () => {
  it('allows valid forward transitions', () => {
    expect(canTransition('intake',  'options')).toBe(true);
    expect(canTransition('options', 'voting')).toBe(true);
    expect(canTransition('voting',  'decided')).toBe(true);
  });

  it('rejects skipping a stage', () => {
    expect(canTransition('intake',  'voting')).toBe(false);
    expect(canTransition('intake',  'decided')).toBe(false);
    expect(canTransition('options', 'decided')).toBe(false);
  });

  it('rejects backwards transitions', () => {
    expect(canTransition('options', 'intake')).toBe(false);
    expect(canTransition('decided', 'voting')).toBe(false);
  });

  it('rejects self-transition', () => {
    expect(canTransition('intake', 'intake')).toBe(false);
  });
});

describe('assertTransition', () => {
  it('does not throw on valid transition', () => {
    expect(() => assertTransition('intake', 'options')).not.toThrow();
  });

  it('throws on invalid transition', () => {
    expect(() => assertTransition('intake', 'voting')).toThrow();
    expect(() => assertTransition('decided', 'intake')).toThrow();
  });
});

describe('decideIntakeAdvance', () => {
  it('advances immediately when all members are done', () => {
    expect(decideIntakeAdvance(5, 5, false).action).toBe('advance');
  });

  it('waits when not everyone is done and deadline not reached', () => {
    expect(decideIntakeAdvance(3, 5, false).action).toBe('wait');
  });

  it('advances at deadline when ≥ 2 have answered', () => {
    expect(decideIntakeAdvance(2, 5, true).action).toBe('advance');
    expect(decideIntakeAdvance(3, 5, true).action).toBe('advance');
  });

  it('extends deadline when < 2 have answered at deadline', () => {
    expect(decideIntakeAdvance(0, 5, true).action).toBe('extend');
    expect(decideIntakeAdvance(1, 5, true).action).toBe('extend');
  });

  it('waits when no members exist', () => {
    expect(decideIntakeAdvance(0, 0, false).action).toBe('wait');
  });

  it('advances when 2 of 2 answered at deadline', () => {
    expect(decideIntakeAdvance(2, 2, true).action).toBe('advance');
  });
});
