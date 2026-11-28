-- Relay Group Agent — SQLite schema
-- Run once at startup via database.ts

CREATE TABLE IF NOT EXISTS trips (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  code             TEXT    NOT NULL UNIQUE,          -- 4-letter join code
  guild_id         TEXT    NOT NULL,
  channel_id       TEXT    NOT NULL,
  organiser_id     TEXT    NOT NULL,
  destination      TEXT    NOT NULL,                 -- e.g. "TYO" or "LAX"
  rough_dates      TEXT,                             -- free-text from /newtrip
  deadline         INTEGER,                          -- Unix ms; NULL = no deadline set
  card_message_id  TEXT,                             -- Discord message ID of the trip card (for edits)
  plan_start       TEXT,                             -- chosen trip dates (ISO), set when options are posted
  plan_end         TEXT,
  status           TEXT    NOT NULL DEFAULT 'intake' CHECK (status IN ('intake','options','voting','decided')),
  created_at       INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS members (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id         INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  discord_user_id TEXT    NOT NULL,
  first_name      TEXT,
  username        TEXT,                         -- Discord username (no discriminator)
  display_name    TEXT,                         -- global display name
  nickname        TEXT,                         -- server-specific nickname (may differ from display_name)
  joined_at       INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  intake_done     INTEGER NOT NULL DEFAULT 0,   -- 0 | 1
  withdrawn       INTEGER NOT NULL DEFAULT 0,   -- 1 after /forgetme
  UNIQUE (trip_id, discord_user_id)
);

CREATE TABLE IF NOT EXISTS constraints (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id            INTEGER NOT NULL UNIQUE REFERENCES members(id) ON DELETE CASCADE,
  home_city            TEXT,                    -- IATA code, e.g. "SEA"
  hard_unavailable     TEXT,                    -- JSON: Array<[isoStart, isoEnd]>
  soft_unavailable     TEXT,                    -- JSON: Array<[isoStart, isoEnd]>
  budget_usd           INTEGER,                 -- NULL = not given
  budget_stretch_usd   INTEGER,                 -- NULL = not given
  budget_includes_flight INTEGER NOT NULL DEFAULT 1,  -- 0 | 1
  budget_preference    TEXT,                    -- e.g. "lowest"
  wants                TEXT,                    -- JSON: string[]
  avoid                TEXT,                    -- JSON: string[]
  needs_followup       TEXT,                    -- JSON: string[]
  raw_notes            TEXT,
  updated_at           INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS options (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id         INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  rank            INTEGER NOT NULL,             -- 1, 2, 3
  area            TEXT    NOT NULL,
  hotel_id        TEXT    NOT NULL,
  hotel_name      TEXT    NOT NULL,
  nightly_usd     INTEGER NOT NULL,
  unit_count      INTEGER NOT NULL,             -- number of rooms/beds/apartments booked
  nights          INTEGER NOT NULL,
  est_total_usd   INTEGER NOT NULL,             -- group total
  tradeoff_text   TEXT    NOT NULL,
  UNIQUE (trip_id, rank)
);

CREATE TABLE IF NOT EXISTS votes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id     INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  member_id   INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  option_rank INTEGER NOT NULL,
  voted_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  UNIQUE (trip_id, member_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id   INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  direction   TEXT    NOT NULL CHECK (direction IN ('in','out')),
  text        TEXT    NOT NULL,
  at          INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE INDEX IF NOT EXISTS idx_members_trip    ON members(trip_id);
CREATE INDEX IF NOT EXISTS idx_constraints_member ON constraints(member_id);
CREATE INDEX IF NOT EXISTS idx_options_trip    ON options(trip_id);
CREATE INDEX IF NOT EXISTS idx_votes_trip      ON votes(trip_id);
CREATE INDEX IF NOT EXISTS idx_messages_member ON messages(member_id);
