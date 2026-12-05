/** expo-sqlite binding for the stats store. */
import * as SQLite from 'expo-sqlite';
import { kvGet, kvSet } from '../prefs/kv.ts';
import { STATS_DB_NAME, migrate, moveBaseline, type StatsDb } from './schema.ts';

const OLD_BASELINE_KEY = 'maglev.stats.baseline.v1';

type Queryable = Pick<SQLite.SQLiteDatabase, 'execAsync' | 'runAsync' | 'getAllAsync'>;

function adapt(db: Queryable, tx: StatsDb['tx']): StatsDb {
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => {
      const r = await db.runAsync(sql, params);
      return { changes: r.changes };
    },
    all: <T,>(sql: string, params: (string | number | null)[] = []) => db.getAllAsync<T>(sql, params) as Promise<T[]>,
    tx,
  };
}

export async function openStatsDb(): Promise<StatsDb> {
  const db = await SQLite.openDatabaseAsync(STATS_DB_NAME);
  // WAL lets the main connection keep reading while a transaction commits; the timeout covers the rest.
  await db.execAsync('PRAGMA journal_mode = WAL');
  await db.execAsync('PRAGMA busy_timeout = 3000');
  const adapter: StatsDb = adapt(db, async <T,>(fn: (d: StatsDb) => Promise<T>): Promise<T> => {
    let out: T;
    let done = false;
    // The task runs on its own connection, so nothing else can join it. Its type returns void, so the result waits in a variable.
    await db.withExclusiveTransactionAsync(async (txn) => {
      const inner: StatsDb = adapt(txn, (f) => f(inner));
      out = await fn(inner);
      done = true;
    });
    if (!done) throw new Error('stats transaction did not run');
    return out!;
  });
  await migrate(adapter);
  await moveBaseline(adapter, { get: () => kvGet(OLD_BASELINE_KEY), clear: () => kvSet(OLD_BASELINE_KEY, '') });
  return adapter;
}
