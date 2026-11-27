import { getDb } from '../database.js';

export type TripStatus = 'intake' | 'options' | 'voting' | 'decided';

export interface Trip {
  id: number;
  code: string;
  guild_id: string;
  channel_id: string;
  organiser_id: string;
  destination: string;
  rough_dates: string | null;
  deadline: number | null;
  card_message_id: string | null;
  status: TripStatus;
  created_at: number;
}

export function insertTrip(t: Omit<Trip, 'id' | 'created_at' | 'card_message_id'>): Trip {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO trips (code, guild_id, channel_id, organiser_id, destination, rough_dates, deadline, status)
    VALUES (@code, @guild_id, @channel_id, @organiser_id, @destination, @rough_dates, @deadline, @status)
  `);
  const info = stmt.run(t);
  return getTripById(info.lastInsertRowid as number)!;
}

export function getTripById(id: number): Trip | undefined {
  return getDb().prepare('SELECT * FROM trips WHERE id = ?').get(id) as Trip | undefined;
}

export function getTripByCode(code: string): Trip | undefined {
  return getDb().prepare('SELECT * FROM trips WHERE code = ?').get(code) as Trip | undefined;
}

export function getTripByChannelId(channelId: string): Trip | undefined {
  return getDb().prepare('SELECT * FROM trips WHERE channel_id = ?').get(channelId) as Trip | undefined;
}

export function updateTripStatus(id: number, status: TripStatus): void {
  getDb().prepare('UPDATE trips SET status = ? WHERE id = ?').run(status, id);
}

export function updateTripDeadline(id: number, deadline: number): void {
  getDb().prepare('UPDATE trips SET deadline = ? WHERE id = ?').run(deadline, id);
}

export function updateCardMessageId(id: number, messageId: string): void {
  getDb().prepare('UPDATE trips SET card_message_id = ? WHERE id = ?').run(messageId, id);
}

/**
 * Returns all trips that have a future deadline and are still in a stage
 * where timers matter (intake or voting), so the scheduler can re-arm them
 * on startup.
 */
export function getTripsNeedingSchedule(): Trip[] {
  return getDb()
    .prepare(`SELECT * FROM trips WHERE deadline IS NOT NULL AND status IN ('intake', 'voting')`)
    .all() as Trip[];
}
