import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;
  throw new Error('Database not initialised. Call initDb() first.');
}

/**
 * Initialise the SQLite database.
 * @param dbPath  Path to the .db file, or ':memory:' for tests.
 */
export function initDb(dbPath = 'relay.db'): Database.Database {
  if (_db) return _db;

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);

  _db = db;
  return db;
}

/** For tests: reset the singleton so a fresh :memory: DB can be injected. */
export function _resetDb(): void {
  _db = null;
}
