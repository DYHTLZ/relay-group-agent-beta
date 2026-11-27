import { getDb } from '../database.js';

export interface Vote {
  id: number;
  trip_id: number;
  member_id: number;
  option_rank: number;
  voted_at: number;
}

export function castVote(tripId: number, memberId: number, optionRank: number): Vote {
  const db = getDb();
  db.prepare(`
    INSERT INTO votes (trip_id, member_id, option_rank)
    VALUES (?, ?, ?)
    ON CONFLICT (trip_id, member_id) DO UPDATE SET option_rank = excluded.option_rank, voted_at = unixepoch() * 1000
  `).run(tripId, memberId, optionRank);
  return db.prepare('SELECT * FROM votes WHERE trip_id = ? AND member_id = ?').get(tripId, memberId) as Vote;
}

export function getVotesForTrip(tripId: number): Vote[] {
  return getDb()
    .prepare('SELECT * FROM votes WHERE trip_id = ?')
    .all(tripId) as Vote[];
}

export function deleteVote(tripId: number, memberId: number): void {
  getDb().prepare('DELETE FROM votes WHERE trip_id = ? AND member_id = ?').run(tripId, memberId);
}

/** Returns tallies: { [optionRank]: voteCount } */
export function getVoteTally(tripId: number): Record<number, number> {
  const rows = getDb()
    .prepare('SELECT option_rank, COUNT(*) as n FROM votes WHERE trip_id = ? GROUP BY option_rank')
    .all(tripId) as { option_rank: number; n: number }[];
  return Object.fromEntries(rows.map(r => [r.option_rank, r.n]));
}
