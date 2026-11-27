/**
 * test/fixtures/members.ts — fake member and constraint objects for tests
 */

import type { MemberBudget } from '../../src/scoring/budget.js';
import type { MemberWants }   from '../../src/scoring/hotels.js';
import type { MemberDateConstraints } from '../../src/scoring/dates.js';
import type { MemberPrivate } from '../../src/trip/privacyGuard.js';

export const MEMBER_BUDGETS: MemberBudget[] = [
  { memberId: 1, home_city: 'SEA', budget_usd: 1500, budget_stretch_usd: null, budget_includes_flight: true },
  { memberId: 2, home_city: 'SFO', budget_usd: 1200, budget_stretch_usd: 1400, budget_includes_flight: true },
  { memberId: 3, home_city: 'ORD', budget_usd: null,  budget_stretch_usd: null, budget_includes_flight: true },
  { memberId: 4, home_city: 'JFK', budget_usd: 2000, budget_stretch_usd: null, budget_includes_flight: true },
  { memberId: 5, home_city: 'AUS', budget_usd: 1300, budget_stretch_usd: null, budget_includes_flight: false },
];

export const MEMBER_WANTS: MemberWants[] = [
  { memberId: 1, wants: ['food'],          avoid: [] },
  { memberId: 2, wants: ['nightlife'],     avoid: [] },
  { memberId: 3, wants: [],                avoid: [] },
  { memberId: 4, wants: ['food', 'nightlife'], avoid: ['museums'] },
  { memberId: 5, wants: ['kitchen'],       avoid: ['hostel'] },
];

export const MEMBER_DATE_CONSTRAINTS: MemberDateConstraints[] = [
  { memberId: 1, hard_unavailable: [['2026-12-18', '2026-12-18']], soft_unavailable: [] },
  { memberId: 2, hard_unavailable: [],                              soft_unavailable: [['2026-12-20', '2026-12-20']] },
  { memberId: 3, hard_unavailable: [['2026-12-24', '2026-12-25']], soft_unavailable: [] },
  { memberId: 4, hard_unavailable: [],                              soft_unavailable: [] },
  { memberId: 5, hard_unavailable: [['2026-12-28', '2026-12-31']], soft_unavailable: [] },
];

export const MEMBERS_PRIVATE: MemberPrivate[] = [
  { identity: { first_name: 'Alice',  username: 'alice99',    display_name: 'Alice',  nickname: null       }, budget_usd: 1500, budget_stretch_usd: null },
  { identity: { first_name: 'Bob',    username: 'bobsmith',   display_name: 'Bob S.', nickname: 'Bobby'    }, budget_usd: 1200, budget_stretch_usd: 1400 },
  { identity: { first_name: 'Jordan', username: 'jordan42',   display_name: 'Jordan', nickname: null       }, budget_usd: null, budget_stretch_usd: null },
  { identity: { first_name: 'Sam',    username: 'sammy',      display_name: 'Sammy',  nickname: null       }, budget_usd: 2000, budget_stretch_usd: null },
  { identity: { first_name: 'Casey',  username: 'casey_atl',  display_name: 'Casey',  nickname: 'CaseyATL' }, budget_usd: 1300, budget_stretch_usd: null },
];
