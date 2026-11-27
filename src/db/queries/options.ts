import { getDb } from '../database.js';

export interface Option {
  id: number;
  trip_id: number;
  rank: number;
  area: string;
  hotel_id: string;
  hotel_name: string;
  nightly_usd: number;
  unit_count: number;
  nights: number;
  est_total_usd: number;
  tradeoff_text: string;
}

export type OptionInput = Omit<Option, 'id'>;

export function insertOptions(opts: OptionInput[]): void {
  const db = getDb();
  const stmt = db.prepare(`
    INSERT INTO options (trip_id, rank, area, hotel_id, hotel_name, nightly_usd, unit_count, nights, est_total_usd, tradeoff_text)
    VALUES (@trip_id, @rank, @area, @hotel_id, @hotel_name, @nightly_usd, @unit_count, @nights, @est_total_usd, @tradeoff_text)
  `);
  const insertMany = db.transaction((rows: OptionInput[]) => rows.forEach(r => stmt.run(r)));
  insertMany(opts);
}

export function getOptionsForTrip(tripId: number): Option[] {
  return getDb()
    .prepare('SELECT * FROM options WHERE trip_id = ? ORDER BY rank')
    .all(tripId) as Option[];
}

export function clearOptions(tripId: number): void {
  getDb().prepare('DELETE FROM options WHERE trip_id = ?').run(tripId);
}
