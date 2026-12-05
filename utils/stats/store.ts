/**
 * Stats store over an injected database. No React and no native imports.
 */
import { type StatsDb } from './schema.ts';
import { dayKey } from './time.ts';
import type { DailyRow, DayCounts, DayExtras, MonthlyRow, StatsRecord } from './types.ts';
import type { Baseline } from './recorder.ts';
import type { StatsPrefs } from './prefs.ts';

const RETENTION_MONTHS = 24;
const CHUNK = 300;

type RecRow = {
  id: string; kind: string; name: string; size: number; category: string | null; source: string | null;
  active_secs: number; session_bytes: number; uploaded: number; bytes_wifi: number; bytes_mobile: number;
  added_at: number; finished_at: number; retries: number;
  via?: string | null; host?: string | null; media?: string | null; format?: string | null; duration_secs?: number | null;
  batch?: string | null; boost_mobile_bytes?: number | null; no_site?: number | null;
};
type DayRow = { day: string; downloaded: number; uploaded: number; mobile: number; wifi: number; finished: number; failed: number; cancelled: number; active_secs?: number };
type MonRow = { month: string; downloaded: number; uploaded: number; wifi: number; mobile: number; finished: number; active_secs: number; retried: number };

const toRecord = (r: RecRow): StatsRecord => ({
  id: String(r.id), kind: r.kind as StatsRecord['kind'], name: String(r.name ?? ''), size: Number(r.size),
  category: r.category ?? null, source: r.source ?? null, activeSecs: Number(r.active_secs), sessionBytes: Number(r.session_bytes),
  uploaded: Number(r.uploaded), bytesWifi: Number(r.bytes_wifi), bytesMobile: Number(r.bytes_mobile),
  addedAt: Number(r.added_at), finishedAt: Number(r.finished_at), retries: Number(r.retries),
  via: r.via ?? null, host: r.host ?? null, media: r.media ?? null, format: r.format ?? null,
  durationSecs: r.duration_secs == null ? null : Number(r.duration_secs), batch: r.batch ?? null,
  boostMobileBytes: Number(r.boost_mobile_bytes ?? 0), noSite: Number(r.no_site ?? 0) === 1 ? 1 : 0,
});

const ROW_SQL = `INSERT OR IGNORE INTO stats (id, kind, name, size, category, source, active_secs, session_bytes, uploaded, bytes_wifi, bytes_mobile, added_at, finished_at, retries,
  via, host, media, format, duration_secs, batch, boost_mobile_bytes, no_site) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const rowParams = (r: StatsRecord) => [
  r.id, r.kind, r.name, r.size, r.category, r.source, r.activeSecs, r.sessionBytes, r.uploaded, r.bytesWifi, r.bytesMobile, r.addedAt, r.finishedAt, r.retries,
  r.via ?? null, r.host ?? null, r.media ?? null, r.format ?? null, r.durationSecs ?? null, r.batch ?? null, r.boostMobileBytes ?? 0, r.noSite ?? 0,
];

/** One day's additions: the day counts plus the extras that only the recorder writes. */
type DayAdd = Partial<DayCounts & DayExtras>;

/** Adds to one day's row inside whatever transaction `db` is. */
async function addDailyIn(db: StatsDb, day: string, d: DayAdd): Promise<void> {
  const v = { downloaded: 0, uploaded: 0, mobile: 0, wifi: 0, finished: 0, failed: 0, cancelled: 0, activeSecs: 0, torrentDownloaded: 0, blocked: 0, ...d };
  await db.run(
    `INSERT INTO stats_daily (day, downloaded, uploaded, mobile, wifi, finished, failed, cancelled, active_secs, torrent_downloaded, blocked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET downloaded = downloaded + excluded.downloaded, uploaded = uploaded + excluded.uploaded,
       mobile = mobile + excluded.mobile, wifi = wifi + excluded.wifi, finished = finished + excluded.finished,
       failed = failed + excluded.failed, cancelled = cancelled + excluded.cancelled, active_secs = active_secs + excluded.active_secs,
       torrent_downloaded = torrent_downloaded + excluded.torrent_downloaded, blocked = blocked + excluded.blocked`,
    [day, v.downloaded, v.uploaded, v.mobile, v.wifi, v.finished, v.failed, v.cancelled, Math.max(0, Math.floor(v.activeSecs)), v.torrentDownloaded, v.blocked],
  );
}

/** Inserts the row once per id; the day's finished +1 is added only when the insert changed a row. Returns true when it did. */
async function insertFinishedIn(db: StatsDb, r: StatsRecord, tz?: number): Promise<boolean> {
  const res = await db.run(ROW_SQL, rowParams(r));
  if (res.changes === 0) return false;
  await addDailyIn(db, dayKey(r.finishedAt * 1000, tz), { finished: 1 });
  return true;
}

/** Everything one finish write puts in the database. `gen` is the recorder's generation when the plan was made. */
export interface CommitPlan {
  gen: number;
  tz?: number;
  finished: readonly StatsRecord[];
  days: readonly { day: string; counts: DayAdd }[];
  baseline: Baseline | null;
}
const toDaily = (r: DayRow): DailyRow => ({
  day: String(r.day), downloaded: Number(r.downloaded), uploaded: Number(r.uploaded), mobile: Number(r.mobile),
  wifi: Number(r.wifi), finished: Number(r.finished), failed: Number(r.failed), cancelled: Number(r.cancelled), activeSecs: Number(r.active_secs ?? 0),
});
const toMonthly = (r: MonRow): MonthlyRow => ({
  month: String(r.month), downloaded: Number(r.downloaded), uploaded: Number(r.uploaded), wifi: Number(r.wifi),
  mobile: Number(r.mobile), finished: Number(r.finished), activeSecs: Number(r.active_secs), retried: Number(r.retried),
});

export interface StatsSection {
  v: 1;
  records: StatsRecord[];
  daily: DailyRow[];
  monthly: MonthlyRow[];
}

export function createStatsStore(db: StatsDb, _prefs: () => StatsPrefs) {
  const listeners = new Set<() => void>();
  let version = 0;
  const notify = () => {
    version++;
    listeners.forEach((l) => l());
  };

  // One queue for every write and every multi-query read. An exclusive transaction fails with "database is locked" instead of
  // waiting, so two of them must never overlap; the queue makes them take turns.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  // Raised by Forget history. A plan made under an older number is dropped instead of written.
  let generation = 0;

  const addDaily = (day: string, d: DayAdd): Promise<void> =>
    serial(async () => {
      await db.tx((t) => addDailyIn(t, day, d));
      notify();
    });

  /** Inserts the record once per id, and its day's +1 in the same transaction. Returns true when it was new. */
  const recordFinished = (r: StatsRecord, tz?: number): Promise<boolean> =>
    serial(async () => {
      const fresh = await db.tx((t) => insertFinishedIn(t, r, tz));
      if (fresh) notify();
      return fresh;
    });

  /**
   * The finish write: rows, their days' +1, the day counts and the baseline in one exclusive transaction. Returns false and
   * writes nothing when the plan's generation is old.
   */
  const commitPlan = (plan: CommitPlan): Promise<boolean> =>
    serial(async () => {
      if (plan.gen !== generation) return false;
      await db.tx(async (t) => {
        for (const r of plan.finished) await insertFinishedIn(t, r, plan.tz);
        for (const w of plan.days) await addDailyIn(t, w.day, w.counts);
        await writeMeta(t, 'baseline', plan.baseline ? JSON.stringify(plan.baseline) : null);
      });
      notify();
      return true;
    });

  async function writeMeta(t: StatsDb, key: string, value: string | null): Promise<void> {
    if (value === null) await t.run('DELETE FROM stats_meta WHERE key = ?', [key]);
    else await t.run('INSERT INTO stats_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  }

  const getMeta = async (key: string): Promise<string | null> => {
    const rows = await db.all<{ value: string }>('SELECT value FROM stats_meta WHERE key = ?', [key]);
    return rows.length ? String(rows[0].value) : null;
  };
  const setMeta = (key: string, value: string | null): Promise<void> => serial(() => db.tx((t) => writeMeta(t, key, value)));

  async function getBaseline(): Promise<Baseline | null> {
    try {
      const raw = await getMeta('baseline');
      const v = raw ? JSON.parse(raw) : null;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Baseline) : null;
    } catch {
      return null;
    }
  }
  const setBaseline = (b: Baseline | null): Promise<void> => setMeta('baseline', b ? JSON.stringify(b) : null);

  const listRecords = async (): Promise<StatsRecord[]> => (await db.all<RecRow>('SELECT * FROM stats ORDER BY finished_at, id')).map(toRecord);
  const listDaily = async (): Promise<DailyRow[]> => (await db.all<DayRow>('SELECT * FROM stats_daily ORDER BY day')).map(toDaily);
  const listMonthly = async (): Promise<MonthlyRow[]> => (await db.all<MonRow>('SELECT * FROM stats_monthly ORDER BY month')).map(toMonthly);

  /** Folds detailed records older than 24 months into stats_monthly. Returns how many were folded. One transaction on the queue. */
  const foldOld = (now: number, tz?: number): Promise<number> =>
    serial(async () => {
      const n = await db.tx(async (t) => {
        const cut = new Date(now);
        cut.setUTCMonth(cut.getUTCMonth() - RETENTION_MONTHS);
        const cutoff = Math.floor(cut.getTime() / 1000);
        const old = (await t.all<RecRow>('SELECT * FROM stats WHERE finished_at < ? ORDER BY finished_at', [cutoff])).map(toRecord);
        if (old.length === 0) return 0;
        const months = new Map<string, MonthlyRow>();
        for (const r of old) {
          const month = dayKey(r.finishedAt * 1000, tz).slice(0, 7);
          const m = months.get(month) ?? { month, downloaded: 0, uploaded: 0, wifi: 0, mobile: 0, finished: 0, activeSecs: 0, retried: 0 };
          m.downloaded += r.sessionBytes;
          m.uploaded += r.uploaded;
          m.wifi += r.bytesWifi;
          m.mobile += r.bytesMobile;
          m.finished += 1;
          m.activeSecs += r.activeSecs;
          if (r.retries > 0) m.retried += 1;
          months.set(month, m);
        }
        for (const m of months.values()) {
          await t.run(
            `INSERT INTO stats_monthly (month, downloaded, uploaded, wifi, mobile, finished, active_secs, retried) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(month) DO UPDATE SET downloaded = downloaded + excluded.downloaded, uploaded = uploaded + excluded.uploaded,
               wifi = wifi + excluded.wifi, mobile = mobile + excluded.mobile, finished = finished + excluded.finished,
               active_secs = active_secs + excluded.active_secs, retried = retried + excluded.retried`,
            [m.month, m.downloaded, m.uploaded, m.wifi, m.mobile, m.finished, m.activeSecs, m.retried],
          );
        }
        for (let i = 0; i < old.length; i += CHUNK) {
          const ids = old.slice(i, i + CHUNK).map((r) => r.id);
          await t.run(`DELETE FROM stats WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
        }
        return old.length;
      });
      if (n > 0) notify();
      return n;
    });

  const reset = (): Promise<void> =>
    serial(async () => {
      await db.tx(async (t) => {
        for (const tbl of ['stats', 'stats_daily', 'stats_monthly', 'stats_monthly_part', 'stats_monthly_best', 'stats_milestones']) await t.run(`DELETE FROM ${tbl}`);
      });
      notify();
    });

  /** The three tables read in one read transaction, so a fold can never land between them. */
  const exportSection = (): Promise<StatsSection> =>
    serial(() =>
      db.tx(async (t) => ({
        v: 1 as const,
        records: (await t.all<RecRow>('SELECT * FROM stats ORDER BY finished_at, id')).map(toRecord),
        daily: (await t.all<DayRow>('SELECT * FROM stats_daily ORDER BY day')).map(toDaily),
        monthly: (await t.all<MonRow>('SELECT * FROM stats_monthly ORDER BY month')).map(toMonthly),
      })),
    );

  /** Adds what this phone does not have. Existing records, days and months are never changed. One transaction on the queue. */
  const importSection = (s: StatsSection): Promise<{ records: number; daily: number; monthly: number }> =>
    serial(async () => {
      const out = await db.tx(async (t) => {
        const o = { records: 0, daily: 0, monthly: 0 };
        for (const r of s.records) o.records += (await t.run(ROW_SQL, rowParams(r))).changes;
        for (const d of s.daily) {
          o.daily += (
            await t.run(
              'INSERT OR IGNORE INTO stats_daily (day, downloaded, uploaded, mobile, wifi, finished, failed, cancelled, active_secs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [d.day, d.downloaded, d.uploaded, d.mobile, d.wifi, d.finished, d.failed, d.cancelled, d.activeSecs ?? 0],
            )
          ).changes;
        }
        for (const m of s.monthly) {
          o.monthly += (
            await t.run(
              'INSERT OR IGNORE INTO stats_monthly (month, downloaded, uploaded, wifi, mobile, finished, active_secs, retried) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
              [m.month, m.downloaded, m.uploaded, m.wifi, m.mobile, m.finished, m.activeSecs, m.retried],
            )
          ).changes;
        }
        return o;
      });
      notify();
      return out;
    });

  return {
    addDaily,
    recordFinished,
    commitPlan,
    getBaseline,
    setBaseline,
    getMeta,
    setMeta,
    serial,
    gen: () => generation,
    bumpGen: () => {
      generation++;
    },
    listRecords,
    listDaily,
    listMonthly,
    foldOld,
    reset,
    exportSection,
    importSection,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    getVersion: () => version,
  };
}

export type StatsStore = ReturnType<typeof createStatsStore>;
