/**
 * trip/privacyGuard.ts — pre-send check for group channel messages
 *
 * Blocks any message that contains a member's identifying information
 * or budget figures. Must be called before every channel.send().
 *
 * Pure function: no I/O, no side effects beyond the return value.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MemberIdentity {
  first_name:   string | null;
  username:     string | null;
  display_name: string | null;
  /** Server-specific nickname (may differ from global display_name). */
  nickname:     string | null;
}

export interface MemberPrivate {
  identity: MemberIdentity;
  budget_usd:         number | null;
  budget_stretch_usd: number | null;
}

export interface GuardResult {
  safe: boolean;
  violations: string[];
}

// ---------------------------------------------------------------------------
// Budget pattern builder
// ---------------------------------------------------------------------------

/**
 * Returns all string representations of a dollar amount that should be
 * treated as a match, e.g. 1500 → ["$1,500", "1500", "1.5k", "$1.5k"]
 */
export function budgetPatterns(amount: number): string[] {
  const patterns: string[] = [
    amount.toString(),
    `$${amount}`,
    amount.toLocaleString('en-US'),          // "1,500"
    `$${amount.toLocaleString('en-US')}`,    // "$1,500"
  ];
  if (amount >= 1000 && amount % 100 === 0) {
    const k = (amount / 1000).toFixed(amount % 1000 === 0 ? 1 : 2).replace(/\.?0+$/, '');
    patterns.push(`${k}k`, `$${k}k`);
  }
  return patterns;
}

/** Escape a literal string for use in a RegExp. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build a word-boundary regex that matches any of the given strings (case-insensitive). */
function wordBoundaryPattern(terms: string[]): RegExp {
  const alts = terms
    .filter(t => t.length > 0)
    .map(escapeRegex)
    .join('|');
  if (!alts) return /(?!)/; // never matches
  return new RegExp(`\\b(${alts})\\b`, 'i');
}

// ---------------------------------------------------------------------------
// Main check
// ---------------------------------------------------------------------------

/**
 * Check whether `messageText` is safe to send to the group channel.
 *
 * Returns `{ safe: true }` if no member's name or budget appears.
 * Returns `{ safe: false, violations: [...] }` with descriptions if blocked.
 */
export function checkGroupMessage(
  messageText: string,
  members: MemberPrivate[],
): GuardResult {
  const violations: string[] = [];

  for (const member of members) {
    // Build name terms: all non-null identity strings (first name, username, global display name, server nickname)
    const nameTerms = [
      member.identity.first_name,
      member.identity.username,
      member.identity.display_name,
      member.identity.nickname,
    ].filter((n): n is string => n != null && typeof n === 'string' && n.trim().length > 0);

    if (nameTerms.length > 0) {
      const nameRe = wordBoundaryPattern(nameTerms);
      if (nameRe.test(messageText)) {
        violations.push(`Message contains a member's name (matched: ${nameTerms.join(', ')})`);
      }
    }

    // Check budget figures
    for (const amount of [member.budget_usd, member.budget_stretch_usd]) {
      if (amount === null) continue;
      const patterns = budgetPatterns(amount);
      const budgetRe = wordBoundaryPattern(patterns);
      if (budgetRe.test(messageText)) {
        violations.push(`Message contains a budget figure ($${amount})`);
      }
    }
  }

  return violations.length === 0
    ? { safe: true, violations: [] }
    : { safe: false, violations };
}
