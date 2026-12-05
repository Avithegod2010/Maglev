/**
 * Local stats schema. Pure: the database is injected.
 * Its own file (`maglev-stats.db`): the browser history wipe deletes `maglev-history.db`, and a wipe must never take stats with it.
 */

export interface StatsDb {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: (string | number | null)[]): Promise<{ changes: number }>;
  all<T = Record<string, unknown>>(sql: string, params?: (string | number | null)[]): Promise<T[]>;
  /**
   * Runs `fn` as one exclusive transaction: all of it commits, or none of it does. Other queries cannot join it, so a rollback
   * only ever takes back what `fn` itself wrote. Returns what `fn` returns.
   */
  tx<T>(fn: (db: StatsDb) => Promise<T>): Promise<T>;
}

import { mediaOf, photoFormatOf } from './media.ts';

export const STATS_DB_NAME = 'maglev-stats.db';

/** One entry per schema version, oldest first. Never edit a shipped entry: add a new one. */
/** A step is SQL, or a function for a change SQL cannot make safely twice (ALTER TABLE ADD COLUMN). */
export type Step = string | ((db: StatsDb) => Promise<void>);

async function addColumn(db: StatsDb, table: string, column: string, ddl: string): Promise<void> {
  const cols = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

/** Old rows get the same media (and photo format) the recorder gives a new row, so the cards treat them alike. */
async function backfillMedia(db: StatsDb): Promise<void> {
  const rows = await db.all<{ id: string; name: string }>('SELECT id, name FROM stats WHERE media IS NULL');
  for (const r of rows) {
    const media = mediaOf(String(r.name ?? ''), null);
    await db.run(
      'UPDATE stats SET media = ?, format = CASE WHEN ? = ? THEN ? ELSE format END WHERE id = ? AND media IS NULL',
      [media, media, 'photo', photoFormatOf(String(r.name ?? '')), r.id],
    );
  }
}

export const MIGRATIONS: readonly (readonly Step[])[] = [
  [
    `CREATE TABLE IF NOT EXISTS stats (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      category TEXT,
      source TEXT,
      active_secs INTEGER NOT NULL DEFAULT 0,
      session_bytes INTEGER NOT NULL DEFAULT 0,
      uploaded INTEGER NOT NULL DEFAULT 0,
      bytes_wifi INTEGER NOT NULL DEFAULT 0,
      bytes_mobile INTEGER NOT NULL DEFAULT 0,
      added_at INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER NOT NULL,
      retries INTEGER NOT NULL DEFAULT 0
    )`,
    'CREATE INDEX IF NOT EXISTS stats_finished ON stats(finished_at)',
    `CREATE TABLE IF NOT EXISTS stats_daily (
      day TEXT PRIMARY KEY,
      downloaded INTEGER NOT NULL DEFAULT 0,
      uploaded INTEGER NOT NULL DEFAULT 0,
      mobile INTEGER NOT NULL DEFAULT 0,
      wifi INTEGER NOT NULL DEFAULT 0,
      finished INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      cancelled INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS stats_monthly (
      month TEXT PRIMARY KEY,
      downloaded INTEGER NOT NULL DEFAULT 0,
      uploaded INTEGER NOT NULL DEFAULT 0,
      wifi INTEGER NOT NULL DEFAULT 0,
      mobile INTEGER NOT NULL DEFAULT 0,
      finished INTEGER NOT NULL DEFAULT 0,
      active_secs INTEGER NOT NULL DEFAULT 0,
      retried INTEGER NOT NULL DEFAULT 0
    )`,
  ],
  // 0.27: live time. Old rows read 0; a crash between the ALTER and the version bump is harmless because the column is checked first.
  [(db) => addColumn(db, 'stats_daily', 'active_secs', 'INTEGER NOT NULL DEFAULT 0')],
  // v3 (stats revamp): where a download came from, what it is, and the tables the rollup and the cards need. Every new column is
  // nullable or has a default, so old rows read back unchanged.
  [
    (db) => addColumn(db, 'stats', 'via', 'TEXT'),
    (db) => addColumn(db, 'stats', 'host', 'TEXT'),
    (db) => addColumn(db, 'stats', 'media', 'TEXT'),
    (db) => addColumn(db, 'stats', 'format', 'TEXT'),
    (db) => addColumn(db, 'stats', 'duration_secs', 'INTEGER'),
    (db) => addColumn(db, 'stats', 'batch', 'TEXT'),
    (db) => addColumn(db, 'stats', 'boost_mobile_bytes', 'INTEGER NOT NULL DEFAULT 0'),
    (db) => addColumn(db, 'stats', 'no_site', 'INTEGER NOT NULL DEFAULT 0'),
    (db) => addColumn(db, 'stats_daily', 'torrent_downloaded', 'INTEGER NOT NULL DEFAULT 0'),
    (db) => addColumn(db, 'stats_daily', 'blocked', 'INTEGER NOT NULL DEFAULT 0'),
    (db) => addColumn(db, 'stats_daily', 'blocked_trackers', 'INTEGER NOT NULL DEFAULT 0'),
    (db) => addColumn(db, 'stats_daily', 'cookies_hidden', 'INTEGER NOT NULL DEFAULT 0'),
    `CREATE TABLE IF NOT EXISTS stats_monthly_part (
      month TEXT NOT NULL,
      dim TEXT NOT NULL,
      key TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      bytes INTEGER NOT NULL DEFAULT 0,
      secs INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (month, dim, key)
    )`,
    `CREATE TABLE IF NOT EXISTS stats_monthly_best (
      month TEXT NOT NULL,
      what TEXT NOT NULL,
      value INTEGER NOT NULL,
      via TEXT,
      host TEXT,
      at INTEGER NOT NULL,
      PRIMARY KEY (month, what)
    )`,
    'CREATE TABLE IF NOT EXISTS stats_milestones (key TEXT PRIMARY KEY, at INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS stats_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    backfillMedia,
  ],
];

export const STATS_VERSION = MIGRATIONS.length;

/** Runs every migration the database has not seen. Each version's steps and its version bump are one transaction. Safe to call on every start. */
export async function migrate(db: StatsDb): Promise<void> {
  const rows = await db.all<{ user_version: number }>('PRAGMA user_version');
  let current = Number(rows[0]?.user_version ?? 0);
  while (current < STATS_VERSION) {
    const next = current + 1;
    await db.tx(async (t) => {
      for (const step of MIGRATIONS[current]) await (typeof step === 'string' ? t.exec(step) : step(t));
      await t.exec(`PRAGMA user_version = ${next}`);
    });
    current = next;
  }
}

/**
 * Moves the recorder's baseline from the old key-value slot into `stats_meta`, so it commits with the writes it describes.
 * Copy first, clear second: a crash between them leaves both, and the next start only clears the old slot.
 */
export async function moveBaseline(db: StatsDb, kv: { get: () => string | null; clear: () => void }): Promise<void> {
  const raw = kv.get();
  if (!raw) return;
  const have = await db.all('SELECT 1 AS x FROM stats_meta WHERE key = ?', ['baseline']);
  if (have.length === 0) {
    let ok = false;
    try {
      const v = JSON.parse(raw);
      ok = v !== null && typeof v === 'object' && !Array.isArray(v);
    } catch {
      ok = false;
    }
    if (ok) await db.tx((t) => t.run('INSERT OR IGNORE INTO stats_meta (key, value) VALUES (?, ?)', ['baseline', raw]));
  }
  kv.clear();
}
