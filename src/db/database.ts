import Database from 'better-sqlite3';
import { readFileSync, existsSync } from 'node:fs';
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

  // schema.sql sits next to this file (src/db when run with tsx; dist/db after
  // `npm run build`, which copies it). Fall back to src/db just in case.
  const schemaPath = [join(__dirname, 'schema.sql'), join(process.cwd(), 'src', 'db', 'schema.sql')]
    .find(p => existsSync(p));
  if (!schemaPath) throw new Error('schema.sql not found. Run `npm run build` again.');
  db.exec(readFileSync(schemaPath, 'utf8'));
  migrate(db);

  _db = db;
  return db;
}

/** Add columns introduced after the first release to existing databases. */
function migrate(db: Database.Database): void {
  const tripCols = (db.prepare('PRAGMA table_info(trips)').all() as Array<{ name: string }>).map(c => c.name);
  if (!tripCols.includes('plan_start')) db.exec('ALTER TABLE trips ADD COLUMN plan_start TEXT');
  if (!tripCols.includes('plan_end'))   db.exec('ALTER TABLE trips ADD COLUMN plan_end TEXT');
}

/** For tests: reset the singleton so a fresh :memory: DB can be injected. */
export function _resetDb(): void {
  _db = null;
}
