import { getDb } from '../database.js';

export interface Constraints {
  id: number;
  member_id: number;
  home_city: string | null;
  /** JSON-encoded Array<[isoStart: string, isoEnd: string]> */
  hard_unavailable: string | null;
  /** JSON-encoded Array<[isoStart: string, isoEnd: string]> */
  soft_unavailable: string | null;
  budget_usd: number | null;
  budget_stretch_usd: number | null;
  budget_includes_flight: 0 | 1;
  budget_preference: string | null;
  /** JSON-encoded string[] */
  wants: string | null;
  /** JSON-encoded string[] */
  avoid: string | null;
  /** JSON-encoded string[] — fields needing follow-up */
  needs_followup: string | null;
  raw_notes: string | null;
  updated_at: number;
}

export type ConstraintsInput = Omit<Constraints, 'id' | 'updated_at'>;

export function upsertConstraints(c: ConstraintsInput): Constraints {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO constraints (
      member_id, home_city, hard_unavailable, soft_unavailable,
      budget_usd, budget_stretch_usd, budget_includes_flight, budget_preference,
      wants, avoid, needs_followup, raw_notes, updated_at
    ) VALUES (
      @member_id, @home_city, @hard_unavailable, @soft_unavailable,
      @budget_usd, @budget_stretch_usd, @budget_includes_flight, @budget_preference,
      @wants, @avoid, @needs_followup, @raw_notes, @updated_at
    )
    ON CONFLICT (member_id) DO UPDATE SET
      home_city              = COALESCE(excluded.home_city, home_city),
      hard_unavailable       = excluded.hard_unavailable,
      soft_unavailable       = excluded.soft_unavailable,
      budget_usd             = COALESCE(excluded.budget_usd, budget_usd),
      budget_stretch_usd     = COALESCE(excluded.budget_stretch_usd, budget_stretch_usd),
      budget_includes_flight = excluded.budget_includes_flight,
      budget_preference      = COALESCE(excluded.budget_preference, budget_preference),
      wants                  = COALESCE(excluded.wants, wants),
      avoid                  = COALESCE(excluded.avoid, avoid),
      needs_followup         = excluded.needs_followup,
      raw_notes              = COALESCE(excluded.raw_notes, raw_notes),
      updated_at             = excluded.updated_at
  `);
  stmt.run({ ...c, updated_at: Date.now() });
  return getConstraintsByMemberId(c.member_id)!;
}

export function getConstraintsByMemberId(memberId: number): Constraints | undefined {
  return getDb()
    .prepare('SELECT * FROM constraints WHERE member_id = ?')
    .get(memberId) as Constraints | undefined;
}

export function deleteConstraints(memberId: number): void {
  getDb().prepare('DELETE FROM constraints WHERE member_id = ?').run(memberId);
}
