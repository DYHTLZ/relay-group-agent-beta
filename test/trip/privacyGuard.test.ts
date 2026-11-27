import { describe, it, expect } from 'vitest';
import {
  checkGroupMessage,
  budgetPatterns,
  type MemberPrivate,
} from '../../src/trip/privacyGuard.js';
import { MEMBERS_PRIVATE } from '../fixtures/members.js';

// ---------------------------------------------------------------------------
// budgetPatterns
// ---------------------------------------------------------------------------
describe('budgetPatterns', () => {
  it('generates all expected representations for 1500', () => {
    const patterns = budgetPatterns(1500);
    expect(patterns).toContain('1500');
    expect(patterns).toContain('$1500');
    expect(patterns).toContain('1,500');
    expect(patterns).toContain('$1,500');
    expect(patterns).toContain('1.5k');
    expect(patterns).toContain('$1.5k');
  });

  it('generates representations for 2000', () => {
    const patterns = budgetPatterns(2000);
    expect(patterns).toContain('2k');
    expect(patterns).toContain('$2k');
  });

  it('does not generate k-notation for amounts under 1000', () => {
    const patterns = budgetPatterns(500);
    expect(patterns.some(p => p.includes('k'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// checkGroupMessage — safe messages
// ---------------------------------------------------------------------------
describe('checkGroupMessage — safe messages', () => {
  it('passes a generic message with no PII', () => {
    const result = checkGroupMessage(
      'Option 1 works best for the group due to timing constraints.',
      MEMBERS_PRIVATE,
    );
    expect(result.safe).toBe(true);
  });

  it('passes a message mentioning an option number that happens to look like a budget', () => {
    // "Option 2" — "2" should not false-positive against budget 2000
    const result = checkGroupMessage('Option 2 fits well.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(true);
  });

  it('passes a message with a phrase like "one person"', () => {
    const result = checkGroupMessage(
      'Leaving the 20th would save about $110 each but fits one person worse.',
      MEMBERS_PRIVATE,
    );
    expect(result.safe).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// checkGroupMessage — blocked messages
// ---------------------------------------------------------------------------
describe('checkGroupMessage — blocked messages', () => {
  it('blocks a message containing a member\'s first name', () => {
    const result = checkGroupMessage("Jordan can't do the 20th.", MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
    expect(result.violations.length).toBeGreaterThan(0);
  });

  it('blocks a message containing a member\'s username', () => {
    const result = checkGroupMessage('alice99 prefers the beach option.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });

  it('blocks a message containing a member\'s display name', () => {
    const result = checkGroupMessage('Bob S. has a tighter budget.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });

  it('blocks a message containing a budget figure ($1,500)', () => {
    const result = checkGroupMessage('One member has a budget of $1,500.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
    expect(result.violations.some(v => v.includes('budget'))).toBe(true);
  });

  it('blocks a budget in k-notation ($1.5k)', () => {
    const result = checkGroupMessage('Budget is around $1.5k total.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });

  it('blocks a bare number budget (1500)', () => {
    const result = checkGroupMessage('Budget: 1500 USD is the max.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });

  it('is case-insensitive on names', () => {
    const result = checkGroupMessage('ALICE is flexible.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });

  it('reports all violations when both name and budget appear', () => {
    const result = checkGroupMessage("Alice's budget is $1,500.", MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
    expect(result.violations.length).toBeGreaterThanOrEqual(2);
  });

  it('blocks a message containing a member\'s server nickname', () => {
    // Bob has nickname "Bobby" in MEMBERS_PRIVATE
    const result = checkGroupMessage('Bobby prefers the beach option.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });

  it('blocks a message containing a member\'s nickname in a different case', () => {
    const result = checkGroupMessage('BOBBY said the cheapest one.', MEMBERS_PRIVATE);
    expect(result.safe).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------
describe('checkGroupMessage — edge cases', () => {
  it('passes when members list is empty', () => {
    const result = checkGroupMessage('No members yet.', []);
    expect(result.safe).toBe(true);
  });

  it('passes when all identities are null', () => {
    const noNames: MemberPrivate[] = [
      { identity: { first_name: null, username: null, display_name: null, nickname: null }, budget_usd: null, budget_stretch_usd: null },
    ];
    const result = checkGroupMessage('Some message.', noNames);
    expect(result.safe).toBe(true);
  });
});
