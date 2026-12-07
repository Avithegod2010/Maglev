/**
 * Turns engine snapshots into stats writes. Pure logic plus a small coordinator whose
 * store, prefs and baseline storage are injected.
 *
 * The baseline is the counters seen at the last write, kept per item and saved between launches, so bytes moved while the app
 * was closed (the foreground service keeps going) are counted when it next looks. A counter that goes down (engine restart,
 * FILE_CHANGED restart) counts as a fresh start: the delta is the new value, never negative.
 */
import type { DownloadSnapshot, Snapshot } from '../../modules/maglev-engine/src/MaglevEngine.types.ts';
import { dayKey } from './time.ts';
import type { DayCounts, DayExtras, StatsKind, StatsRecord } from './types.ts';
import { zeroDay } from './types.ts';
import type { Origin } from './source.ts';
import type { StatsPrefs } from './prefs.ts';
import type { StatsStore } from './store.ts';
import { deriveStats } from './derive.ts';
import { mediaOf, photoFormatOf } from './media.ts';
import { takeBlocked } from './blocker.ts';

export { dayKey } from './time.ts';

/** The 0.26 engine fields. Read as optional so this compiles and runs with or without them. */
type TimingFields = { activeSecs?: number; finishedAt?: number; sessionBytes?: number; bytesWifi?: number; bytesMobile?: number };

export const FLUSH_MS = 60_000;
/** The engine's snapshot cadence (telemetry is about once a second). A gap longer than twice this counts as 2 ticks, never more. */
const TICK_MS = 1000;

/**
 * Seconds to add for one snapshot tick: the wall-clock time since the previous tick while any
 * item is Downloading, capped at 2 x the tick interval so a sleeping phone never adds the gap. 0 without an earlier tick.
 */
export function activeTickSecs(lastAt: number, now: number, downloading: number, tickMs: number = TICK_MS): number {
  if (!(lastAt > 0) || !(now > lastAt) || downloading <= 0) return 0;
  // Wall-clock time while anything downloads (not per download): two downloads at once still count one second per second.
  return Math.min(now - lastAt, 2 * tickMs) / 1000;
}

export interface StatsItem {
  id: string;
  kind: StatsKind;
  name: string;
  /** The file the cards classify: a torrent's main file when known, else the name. */
  fileName: string;
  size: number;
  /** For link origin lookups. Empty for a torrent. */
  urlDisplay: string;
  errored: boolean;
  activeSecs: number;
  finishedAt: number;
  sessionBytes: number;
  uploaded: number;
  bytesWifi: number;
  bytesMobile: number;
  addedAt: number;
  /** Downloading right now (not paused, queued, checking, resolving, seeding or failed). */
  downloading: boolean;
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function toItems(torrents: readonly Snapshot[], downloads: readonly DownloadSnapshot[]): StatsItem[] {
  const out: StatsItem[] = [];
  for (const t of torrents) {
    const x = t as Snapshot & TimingFields;
    out.push({
      id: t.id, kind: 'torrent', name: t.name, fileName: t.mainFile || t.name, size: n(t.includedBytes) || n(t.totalBytes), urlDisplay: '',
      errored: t.state === 'ERROR' || t.error != null,
      activeSecs: n(x.activeSecs), finishedAt: n(x.finishedAt), sessionBytes: n(x.sessionBytes), uploaded: n(t.uploadedBytes),
      bytesWifi: n(x.bytesWifi), bytesMobile: n(x.bytesMobile), addedAt: n(t.addedAt),
      downloading: t.state === 'DOWNLOADING' && t.error == null,
    });
  }
  for (const d of downloads) {
    const x = d as DownloadSnapshot & TimingFields;
    out.push({
      id: d.id, kind: d.stream ? 'stream' : 'link', name: d.name, fileName: d.name, size: n(d.size) || n(d.downloaded), urlDisplay: d.urlDisplay,
      errored: d.state === 'error' || d.error != null,
      activeSecs: n(x.activeSecs), finishedAt: n(x.finishedAt), sessionBytes: n(x.sessionBytes), uploaded: 0,
      bytesWifi: n(x.bytesWifi), bytesMobile: n(x.bytesMobile), addedAt: n(d.addedAt),
      downloading: d.state === 'downloading' && d.error == null,
    });
  }
  return out;
}

/**
 * What was seen for one item at the last write. d/u/w/m: downloaded, uploaded, wifi, mobile. fin: finished_at. err: 0/1. r: retries.
 * cd/cw/cm: how many of its downloaded, Wi-Fi and mobile bytes are already in stats_daily. Bytes an item already had when stats
 * first looked are not counted then; they are counted on the day it finishes, so a finished item's bytes are always in the
 * day totals (the Stats page's totals then agree with its records). An entry without them (older app) is fully counted.
 */
export interface BaselineEntry {
  d: number;
  u: number;
  w: number;
  m: number;
  fin: number;
  err: 0 | 1;
  r: number;
  cd?: number;
  cw?: number;
  cm?: number;
}
export type Baseline = Record<string, BaselineEntry>;

export interface PlanContext {
  now: number;
  /** Minutes east of UTC. Omitted: the phone's zone. */
  tz?: number;
  origin: (kind: StatsKind, id: string, urlDisplay: string) => Origin;
  /** Ids the user removed since the last write. Only these count as cancelled; any other missing item is kept as it was. */
  removed?: ReadonlySet<string>;
}

export interface WritePlan {
  baseline: Baseline;
  finished: StatsRecord[];
  /** Counter movement since the baseline, for the day of `now`. */
  delta: DayCounts;
  /** The part of `delta.downloaded` that torrents moved. */
  torrentDownloaded: number;
  /** True when something happened that should be written now: a finish, a failure or a cancel. */
  hasEvents: boolean;
}

const step = (prev: number, next: number): number => (next >= prev ? next - prev : next);

/**
 * Compares the baseline with the current items. `baseline` null means this is the first look (or stats were off):
 * counters are noted and nothing is written, so old items and old bytes are never counted as new.
 */
export function planWrites(baseline: Baseline | null, items: readonly StatsItem[], ctx: PlanContext): WritePlan {
  const next: Baseline = {};
  const delta = zeroDay();
  const finished: StatsRecord[] = [];
  let torrentDownloaded = 0;
  const entryOf = (i: StatsItem, r: number, c: { d: number; w: number; m: number }): BaselineEntry => ({
    d: i.sessionBytes, u: i.uploaded, w: i.bytesWifi, m: i.bytesMobile, fin: i.finishedAt, err: i.errored ? 1 : 0, r, cd: c.d, cw: c.w, cm: c.m,
  });

  if (baseline === null) {
    // Nothing is counted at the first look. An unfinished item's bytes so far wait for its finish; a finished one never counts.
    for (const i of items) next[i.id] = entryOf(i, 0, i.finishedAt > 0 ? { d: i.sessionBytes, w: i.bytesWifi, m: i.bytesMobile } : { d: 0, w: 0, m: 0 });
    return { baseline: next, finished, delta, torrentDownloaded: 0, hasEvents: false };
  }

  for (const i of items) {
    const prev = baseline[i.id];
    const p: BaselineEntry = prev ?? { d: 0, u: 0, w: 0, m: 0, fin: 0, err: 0, r: 0, cd: 0, cw: 0, cm: 0 };
    const sd = step(p.d, i.sessionBytes);
    const sw = step(p.w, i.bytesWifi);
    const sm = step(p.m, i.bytesMobile);
    const c = { d: (p.cd ?? p.d) + sd, w: (p.cw ?? p.w) + sw, m: (p.cm ?? p.m) + sm };
    delta.downloaded += sd;
    delta.uploaded += step(p.u, i.uploaded);
    delta.wifi += sw;
    delta.mobile += sm;
    if (i.kind === 'torrent') torrentDownloaded += sd;
    if (p.fin === 0 && i.finishedAt > 0) {
      // Finished: count whatever of its bytes is not in the day totals yet.
      const xd = Math.max(0, i.sessionBytes - c.d);
      const xw = Math.max(0, i.bytesWifi - c.w);
      const xm = Math.max(0, i.bytesMobile - c.m);
      delta.downloaded += xd;
      if (i.kind === 'torrent') torrentDownloaded += xd;
      delta.wifi += xw;
      delta.mobile += xm;
      c.d += xd;
      c.w += xw;
      c.m += xm;
    }
    let retries = p.r;
    if (!p.err && i.errored) delta.failed += 1;
    if (p.err && !i.errored && i.finishedAt === 0) retries += 1;
    if (p.fin === 0 && i.finishedAt > 0) {
      const o = ctx.origin(i.kind, i.id, i.urlDisplay);
      const x = deriveStats(i, o);
      const file = i.fileName || i.name;
      const media = mediaOf(file, x.format);
      finished.push({
        id: i.id, kind: i.kind, name: i.name, size: i.size, category: o.category, source: o.source,
        activeSecs: i.activeSecs, sessionBytes: i.sessionBytes, uploaded: i.uploaded, bytesWifi: i.bytesWifi, bytesMobile: i.bytesMobile,
        addedAt: i.addedAt, finishedAt: i.finishedAt, retries,
        via: x.via, host: x.host, media, format: x.format ?? (media === 'photo' ? photoFormatOf(file) : null), durationSecs: x.durationSecs, batch: x.batch,
        boostMobileBytes: x.boostMobileBytes, noSite: x.noSite,
      });
    }
    next[i.id] = entryOf(i, retries, c);
  }
  const present = new Set(items.map((i) => i.id));
  for (const id of Object.keys(baseline)) {
    if (present.has(id) || baseline[id].fin !== 0) continue;
    if (ctx.removed?.has(id)) delta.cancelled += 1;
    // Missing from this list without a removal (a partial list, a restart): keep it, so it is neither cancelled nor new.
    else next[id] = baseline[id];
  }
  const hasEvents = finished.length > 0 || delta.failed > 0 || delta.cancelled > 0;
  return { baseline: next, finished, delta, torrentDownloaded, hasEvents };
}

/** One write a minute, but a finish, a failure or a cancel is written at once. */
export function shouldFlush(lastFlushAt: number, now: number, hasEvents: boolean): boolean {
  return hasEvents || lastFlushAt === 0 || now - lastFlushAt >= FLUSH_MS;
}

export interface RecorderDeps {
  store: Pick<StatsStore, 'commitPlan' | 'getBaseline' | 'setBaseline' | 'gen'> & Partial<Pick<StatsStore, 'bumpGen' | 'forget'>>;
  prefs: () => StatsPrefs;
  origin: PlanContext['origin'];
  now: () => number;
  tz?: () => number | undefined;
  /** Ids the user removed; read at each plan and cleared once a write has counted them. */
  removed?: Set<string>;
  /** Snapshot interval in ms, for the 2x cap on one tick's seconds. Default 1000. */
  tickMs?: number;
}

/** What is counted but not yet written, by local day, for the Stats screen to show now. `running`: something downloaded on the last tick. */
export interface LiveCounts {
  days: Record<string, Partial<DayCounts>>;
  running: boolean;
}

/** One day's additions in a commit. */
export interface DayWrite {
  day: string;
  counts: Partial<DayCounts & DayExtras>;
}

const isZero = (d: DayCounts) => Object.values(d).every((v) => v === 0);

/**
 * Feed it every telemetry snapshot with the engine's full lists. With keepStats off it writes nothing and forgets the
 * baseline, so turning stats on later starts clean. Never throws: stats must not break the transfer list.
 *
 * Time (0.27): every tick adds the seconds since the previous tick for each Downloading item to the local day of the tick,
 * capped at 2 x the tick interval. Those seconds, and the bytes since the last write, wait in memory (`getLive`) and are written
 * with the next flush, so the Stats screen can show today moving while the store is written at most once a minute.
 */
export function createRecorder(deps: RecorderDeps) {
  const tickMs = deps.tickMs ?? TICK_MS;
  let baseline: Baseline | null | undefined;
  let lastFlushAt = 0;
  let lastTickAt = 0;
  let downloadingNow = 0;
  let busy: Promise<void> = Promise.resolve();
  /** Item-seconds counted but not written, by local day. Whole seconds are written; the fraction stays. */
  const pending = new Map<string, number>();
  let latest: { plan: WritePlan; now: number; tz: number | undefined; gen: number } | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());

  /**
   * One finish write: the rows, the day counts, the blocker count and the baseline go to the store as a single transaction
   * (store.commitPlan). Memory (`pending`, `baseline`) only moves after it commits, so a failed write is simply tried again.
   */
  async function commit(plan: WritePlan, now: number, tz: number | undefined, gen: number): Promise<void> {
    const today = dayKey(now, tz);
    const blocked = takeBlocked();
    const days = new Set<string>([...pending.keys()]);
    if (!isZero(plan.delta) || plan.torrentDownloaded > 0 || blocked > 0) days.add(today);
    const writes: DayWrite[] = [];
    for (const day of days) {
      const whole = Math.floor(pending.get(day) ?? 0);
      const counts: DayWrite['counts'] =
        day === today ? { ...plan.delta, activeSecs: whole, torrentDownloaded: plan.torrentDownloaded, blocked } : { activeSecs: whole };
      if (Object.values(counts).every((v) => v === 0)) continue;
      writes.push({ day, counts });
    }
    const written = await deps.store.commitPlan({ gen, tz, now, finished: plan.finished, days: writes, baseline: plan.baseline });
    latest = null;
    if (!written) return; // Forget history ran after this plan was made: its writes must not bring old history back.
    for (const { day } of writes) {
      const rest = (pending.get(day) ?? 0) - Math.floor(pending.get(day) ?? 0);
      if (rest > 0) pending.set(day, rest);
      else pending.delete(day);
    }
    baseline = plan.baseline;
    lastFlushAt = now;
    deps.removed?.clear();
  }

  async function run(torrents: readonly Snapshot[], downloads: readonly DownloadSnapshot[]): Promise<void> {
    if (!deps.prefs().keepStats) {
      pending.clear();
      lastTickAt = 0;
      latest = null;
      if (baseline !== null) {
        baseline = null;
        await deps.store.setBaseline(null);
      }
      emit();
      return;
    }
    if (baseline === undefined) baseline = await deps.store.getBaseline();
    const now = deps.now();
    const tz = deps.tz?.();
    const items = toItems(torrents, downloads);
    downloadingNow = items.reduce((c, i) => c + (i.downloading ? 1 : 0), 0);
    const secs = activeTickSecs(lastTickAt, now, downloadingNow, tickMs);
    lastTickAt = now;
    if (secs > 0) pending.set(dayKey(now, tz), (pending.get(dayKey(now, tz)) ?? 0) + secs);
    const plan = planWrites(baseline, items, { now, tz, origin: deps.origin, removed: deps.removed });
    if (baseline === null) {
      // First look: only a baseline is saved, nothing is counted.
      await deps.store.setBaseline(plan.baseline);
      baseline = plan.baseline;
      lastFlushAt = now;
      return;
    }
    const gen = deps.store.gen();
    latest = { plan, now, tz, gen };
    if (shouldFlush(lastFlushAt, now, plan.hasEvents)) await commit(plan, now, tz, gen);
    emit();
  }

  return {
    /** Calls are queued so two snapshots never write at the same time. */
    onSnapshot(torrents: readonly Snapshot[], downloads: readonly DownloadSnapshot[]): Promise<void> {
      busy = busy.then(() => run(torrents, downloads)).catch(() => {});
      return busy;
    },
    /**
     * Forget history. Runs on the recorder's own queue, so it can't land between a plan and its commit: it raises the generation
     * (a plan made before it is dropped), clears what is waiting in memory, and has the store delete everything. The baseline is
     * rewritten to "everything listed now is already seen", so a running download is not counted again from zero.
     */
    forget(torrents: readonly Snapshot[] | null, downloads: readonly DownloadSnapshot[] | null): Promise<void> {
      const p = busy.then(async () => {
        deps.store.bumpGen?.();
        latest = null;
        pending.clear();
        takeBlocked();
        lastFlushAt = 0;
        const seen = downloads !== null ? toItems(torrents ?? [], downloads) : null;
        await deps.store.forget?.(seen);
        // Read the baseline back from the store on the next snapshot.
        baseline = undefined;
      });
      busy = p.catch(() => {});
      return p;
    },
    /** Writes whatever is waiting (for example when the app goes to the background). */
    flush(): Promise<void> {
      busy = busy
        .then(async () => {
          if (latest) await commit(latest.plan, latest.now, latest.tz, latest.gen);
          else if (pending.size > 0 && baseline) {
            const now = deps.now();
            await commit({ baseline, finished: [], delta: zeroDay(), torrentDownloaded: 0, hasEvents: false }, now, deps.tz?.(), deps.store.gen());
          }
          emit();
        })
        .catch(() => {});
      return busy;
    },
    /** Counted but not written yet, by local day. Seconds are whole. */
    getLive(): LiveCounts {
      const days: Record<string, Partial<DayCounts>> = {};
      if (latest && !isZero(latest.plan.delta)) days[dayKey(latest.now, latest.tz)] = { ...latest.plan.delta, activeSecs: 0 };
      for (const [day, v] of pending) days[day] = { ...(days[day] ?? {}), activeSecs: Math.floor(v) };
      const fresh = lastTickAt > 0 && deps.now() - lastTickAt <= 5 * tickMs;
      return { days, running: downloadingNow > 0 && fresh };
    },
    subscribeLive(l: () => void): () => void {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
  };
}
