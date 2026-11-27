import { getDb } from '../database.js';

export interface Member {
  id: number;
  trip_id: number;
  discord_user_id: string;
  first_name: string | null;
  username: string | null;
  display_name: string | null;
  /** Server-specific nickname set by the user in this guild. */
  nickname: string | null;
  joined_at: number;
  intake_done: 0 | 1;
  withdrawn: 0 | 1;
}

export function insertMember(m: Omit<Member, 'id' | 'joined_at'>): Member {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO members (trip_id, discord_user_id, first_name, username, display_name, nickname, intake_done, withdrawn)
    VALUES (@trip_id, @discord_user_id, @first_name, @username, @display_name, @nickname, @intake_done, @withdrawn)
    ON CONFLICT (trip_id, discord_user_id) DO UPDATE SET
      first_name   = excluded.first_name,
      username     = excluded.username,
      display_name = excluded.display_name,
      nickname     = excluded.nickname
  `);
  const info = stmt.run(m);
  return getMemberById(info.lastInsertRowid as number)!;
}

export function getMemberById(id: number): Member | undefined {
  return getDb().prepare('SELECT * FROM members WHERE id = ?').get(id) as Member | undefined;
}

export function getMemberByDiscordId(tripId: number, discordUserId: string): Member | undefined {
  return getDb()
    .prepare('SELECT * FROM members WHERE trip_id = ? AND discord_user_id = ?')
    .get(tripId, discordUserId) as Member | undefined;
}

/** All non-withdrawn members for a trip. */
export function getMembersForTrip(tripId: number): Member[] {
  return getDb()
    .prepare('SELECT * FROM members WHERE trip_id = ? AND withdrawn = 0')
    .all(tripId) as Member[];
}

export function markIntakeDone(id: number): void {
  getDb().prepare('UPDATE members SET intake_done = 1 WHERE id = ?').run(id);
}

export function withdrawMember(id: number): void {
  getDb().prepare('UPDATE members SET withdrawn = 1 WHERE id = ?').run(id);
}

/** Count of active members who have finished intake. */
export function countIntakeDone(tripId: number): { done: number; total: number } {
  const db = getDb();
  const total = (db.prepare('SELECT COUNT(*) as n FROM members WHERE trip_id = ? AND withdrawn = 0').get(tripId) as { n: number }).n;
  const done  = (db.prepare('SELECT COUNT(*) as n FROM members WHERE trip_id = ? AND withdrawn = 0 AND intake_done = 1').get(tripId) as { n: number }).n;
  return { done, total };
}
