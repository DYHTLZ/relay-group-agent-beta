import { getDb } from '../database.js';

export interface Message {
  id: number;
  member_id: number;
  direction: 'in' | 'out';
  text: string;
  at: number;
}

const MAX_MESSAGES_PER_MEMBER = 20;

export function appendMessage(memberId: number, direction: 'in' | 'out', text: string): void {
  const db = getDb();
  db.prepare('INSERT INTO messages (member_id, direction, text) VALUES (?, ?, ?)').run(memberId, direction, text);

  // Prune to the last MAX_MESSAGES_PER_MEMBER rows for this member
  db.prepare(`
    DELETE FROM messages WHERE id IN (
      SELECT id FROM messages WHERE member_id = ?
      ORDER BY at DESC, id DESC
      LIMIT -1 OFFSET ?
    )
  `).run(memberId, MAX_MESSAGES_PER_MEMBER);
}

/** Returns up to `limit` most-recent messages for a member, oldest-first. */
export function getRecentMessages(memberId: number, limit = 10): Message[] {
  return getDb()
    .prepare(`
      SELECT * FROM (
        SELECT * FROM messages WHERE member_id = ?
        ORDER BY at DESC, id DESC LIMIT ?
      ) ORDER BY at ASC, id ASC
    `)
    .all(memberId, limit) as Message[];
}

export function deleteMessages(memberId: number): void {
  getDb().prepare('DELETE FROM messages WHERE member_id = ?').run(memberId);
}
