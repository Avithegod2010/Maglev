/**
 * One range of stats, read in one transaction: the detail rows in the range, plus the parts and best rows of folded months that lie
 * wholly inside it. Every card reads this and never the tables, so a card never cares whether a month is folded. Pure apart from
 * `loadSlice`, which only runs SELECTs on the transaction it is given.
 */
import type { StatsDb } from './schema.ts';
import { dayKey, dayNumber, dayOfDate } from './time.ts';
import type { DailyRow, MilestoneRow, MonthlyRow, StatsRecord } from './types.ts';
import { toBest, toDaily, toMilestone, toMonthly, toPart, toRecord, type DayRow, type MonRow, type RecRow } from './rows.ts';
import { BEST_KINDS, bestOfRows, isTimed, partsOfRows, type BestKind, type BestVal } from './parts.ts';
import { activeSecsOf, largestRemainder, longestStreakIn, rangeHolds, type Bucket, type StatsRange } from './insights.ts';
import { MILESTONE_BYTES, MILESTONE_COUNTS, MILESTONE_KEYS, type MilestoneKey } from './milestones.ts';
import { mergeLive } from './delight.ts';
import type { LiveCounts } from './recorder.ts';

/** A range of days (inclusive day numbers). `all` spans every day there is data for. */
export interface SliceRange {
  kind: 'week' | 'month' | 'year' | 'all';
  start: number;
  end: number;
}
/** The All range up to `today` (a day number). */
export const allRange = (today: number): SliceRange => ({ kind: 'all', start: 0, end: today });
export const asSliceRange = (r: StatsRange): SliceRange => ({ kind: r.kind, start: r.start, end: r.end });

export interface PartVal {
  count: number;
  bytes: number;
  secs: number;
}
/** dim -> key -> sums. Rows and folded parts are already added together. */
export type PartTable = Record<string, Record<string, PartVal>>;

export interface Slice {
  range: SliceRange;
  /** First day with anything in stats_daily (over all days, not just the range). Null with no stats. */
  firstDay: number | null;
  /** Every daily row. Streaks, vs lines and milestones read it. */
  dailyAll: DailyRow[];
  /** Daily rows inside the range. */
  daily: DailyRow[];
  /** Detail rows inside the range. */
  rows: StatsRecord[];
  /** Folded months that lie wholly inside the range. */
  monthly: MonthlyRow[];
  /** Detail rows and folded parts, added. */
  parts: PartTable;
  /** The record holders over detail rows and folded months. */
  best: Partial<Record<BestKind, BestVal>>;
  milestones: MilestoneRow[];
  /** YYYY-MM-DD of the first day the ad blocker was counted. */
  blockedSince: string | null;
}

const monthBounds = (month: string): { first: number; last: number } => {
  const [y, m] = month.split('-').map(Number);
  return { first: dayOfDate(y, m - 1, 1), last: dayOfDate(y, m, 0) };
};

function addPart(t: PartTable, dim: string, key: string, v: PartVal): void {
  const d = (t[dim] ??= {});
  const e = (d[key] ??= { count: 0, bytes: 0, secs: 0 });
  e.count += v.count;
  e.bytes += v.bytes;
  e.secs += v.secs;
}

/** Reads one range in the transaction `t`. `tz` is minutes east of UTC; omitted is the phone's zone. */
export async function loadSlice(t: StatsDb, range: SliceRange, tz?: number): Promise<Slice> {
  const dailyAll = (await t.all<DayRow>('SELECT * FROM stats_daily ORDER BY day')).map(toDaily);
  const lo = range.start * 86_400 - 86_400;
  const hi = (range.end + 1) * 86_400 + 86_400;
  const rows = (await t.all<RecRow>('SELECT * FROM stats WHERE finished_at >= ? AND finished_at < ? ORDER BY finished_at, id', [lo, hi]))
    .map(toRecord)
    .filter((r) => rangeHolds(range as StatsRange, dayNumber(dayKey(r.finishedAt * 1000, tz))));
  const monthlyAll = (await t.all<MonRow>('SELECT * FROM stats_monthly ORDER BY month')).map(toMonthly);
  const monthly = monthlyAll.filter((m) => {
    const b = monthBounds(m.month);
    return b.first >= range.start && b.last <= range.end;
  });
  const inMonths = new Set(monthly.map((m) => m.month));
  const parts: PartTable = {};
  for (const p of partsOfRows(rows, tz)) addPart(parts, p.dim, p.key, p);
  const best = bestOfRows(rows);
  if (inMonths.size > 0) {
    for (const p of (await t.all<{ month: string; dim: string; key: string; count: number; bytes: number; secs: number }>('SELECT * FROM stats_monthly_part')).map(toPart)) {
      if (inMonths.has(p.month)) addPart(parts, p.dim, p.key, p);
    }
    for (const b of (await t.all<{ month: string; what: string; value: number; via: string | null; host: string | null; at: number }>('SELECT * FROM stats_monthly_best')).map(toBest)) {
      if (!inMonths.has(b.month) || !(BEST_KINDS as readonly string[]).includes(b.what)) continue;
      const k = b.what as BestKind;
      if (!best[k] || b.value > best[k]!.value) best[k] = { value: b.value, via: b.via, host: b.host, at: b.at };
    }
  }
  const milestones = (await t.all<{ key: string; at: number; seen: number }>('SELECT * FROM stats_milestones')).map(toMilestone);
  const bs = await t.all<{ value: string }>("SELECT value FROM stats_meta WHERE key = 'blocked_since'");
  let firstDay: number | null = null;
  for (const d of dailyAll) {
    if (!(d.downloaded > 0 || d.uploaded > 0 || d.finished > 0 || d.failed > 0 || d.cancelled > 0)) continue;
    const n = dayNumber(d.day);
    if (firstDay === null || n < firstDay) firstDay = n;
  }
  return {
    range, firstDay, dailyAll, daily: dailyAll.filter((d) => rangeHolds(range as StatsRange, dayNumber(d.day))), rows, monthly,
    parts, best, milestones, blockedSince: bs[0] ? String(bs[0].value) : null,
  };
}

/** `store.slice(range, tz)` as a free function. */
export const slice = (store: { slice(range: SliceRange, tz?: number): Promise<Slice> }, range: SliceRange, tz?: number): Promise<Slice> => store.slice(range, tz);

/* ------------------------------------------------------------------------------------------------------------------ */
/* Card numbers. Each follows the table "Every number on every card" in the design page.                                */
/* ------------------------------------------------------------------------------------------------------------------ */

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const part = (s: Slice, dim: string, key: string): PartVal => s.parts[dim]?.[key] ?? { count: 0, bytes: 0, secs: 0 };
const entries = (s: Slice, dim: string): [string, PartVal][] => Object.entries(s.parts[dim] ?? {});

export const VIAS = ['torrent', 'video', 'link', 'browser', 'debrid', 'share'] as const;
export interface ViaShare {
  /** A via word, or '' for rows from before the update. */
  via: string;
  count: number;
  bytes: number;
  /** Whole percent of the measure over the vias shown; they add to 100. */
  pct: number;
}

/** Where it came from. `unknown` rows only join the list on the All range; otherwise they are left out and `olderLeftOut` is true. */
export function cargoByVia(s: Slice, measure: 'size' | 'count'): { rows: ViaShare[]; olderLeftOut: boolean; empty: boolean } {
  const all = entries(s, 'via').filter(([, v]) => v.count > 0);
  const unknown = all.find(([k]) => k === '')?.[1];
  const withUnknown = s.range.kind === 'all';
  let list = all.filter(([k]) => k !== '' || withUnknown);
  list = list.sort((a, b) => (measure === 'size' ? b[1].bytes - a[1].bytes : b[1].count - a[1].count) || b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1));
  const pcts = largestRemainder(list.map(([, v]) => (measure === 'size' ? v.bytes : v.count)), 100);
  const rows = list.map(([via, v], i) => ({ via, count: v.count, bytes: v.bytes, pct: pcts[i] }));
  return { rows, olderLeftOut: !withUnknown && !!unknown && unknown.count > 0, empty: rows.length === 0 };
}

export interface SiteRow {
  host: string;
  count: number;
  bytes: number;
  /** A debrid service name (no dot), not a web host. */
  debrid: boolean;
}
/** Top sites by count or size, the empty host left out. Debrid service names have no dot; real hosts always do. */
export function topSites(s: Slice, by: 'count' | 'size', limit = 7): SiteRow[] {
  return entries(s, 'host')
    .filter(([k, v]) => k !== '' && v.count > 0)
    .map(([host, v]) => ({ host, count: v.count, bytes: v.bytes, debrid: !host.includes('.') }))
    .sort((a, b) => (by === 'count' ? b.count - a.count || b.bytes - a.bytes : b.bytes - a.bytes || b.count - a.count) || (a.host < b.host ? -1 : 1))
    .slice(0, limit);
}

/** The via with the most finished bytes and its percent of the known vias' bytes. Null when nothing is known. */
export function topPlace(s: Slice): { via: string; pct: number } | null {
  const known = cargoByVia({ ...s, range: { ...s.range, kind: 'week' } }, 'size').rows;
  return known.length > 0 && known[0].bytes > 0 ? { via: known[0].via, pct: known[0].pct } : null;
}

/** The size bucket a video height falls in: 2160, 1440, 1080, 720, or 480 (480p and below). */
export function videoBucket(format: string): 2160 | 1440 | 1080 | 720 | 480 | null {
  const m = /^(\d{3,4})p$/.exec(format);
  if (!m) return null;
  const h = Number(m[1]);
  return h >= 2160 ? 2160 : h >= 1440 ? 1440 : h >= 1080 ? 1080 : h >= 720 ? 720 : 480;
}

export interface FormatMeter {
  key: string;
  count: number;
  pct: number;
}
export interface Quality {
  video: FormatMeter[];
  audio: FormatMeter[];
  photo: FormatMeter[];
  /** The top video bucket key (such as '1080'), or null. */
  mostlyVideo: string | null;
  picked4k: number;
  empty: boolean;
}
/** Quality and format meters: percent of rows that carry a format, per group. */
export function qualityOf(s: Slice): Quality {
  const fm = entries(s, 'format');
  const vids = new Map<string, number>([['2160', 0], ['1440', 0], ['1080', 0], ['720', 0], ['480', 0]]);
  for (const [k, v] of fm) {
    const b = videoBucket(k);
    if (b) vids.set(String(b), (vids.get(String(b)) ?? 0) + v.count);
  }
  const group = (keys: string[], get: (k: string) => number): FormatMeter[] => {
    const total = sum(keys.map(get));
    return keys.map((key) => ({ key, count: get(key), pct: total > 0 ? Math.round((get(key) / total) * 100) : 0 }));
  };
  const video = group([...vids.keys()], (k) => vids.get(k) ?? 0);
  const audio = group(['mp3', 'opus', 'm4a', 'original'], (k) => part(s, 'format', k).count);
  const photo = group(['jpeg', 'png', 'webp', 'gif'], (k) => part(s, 'format', k).count);
  const topV = [...video].sort((a, b) => b.count - a.count)[0];
  return {
    video, audio, photo, mostlyVideo: topV && topV.count > 0 ? topV.key : null, picked4k: vids.get('2160') ?? 0,
    empty: sum(video.map((m) => m.count)) + sum(audio.map((m) => m.count)) === 0,
  };
}

export interface SavedNumbers {
  videoSecs: number;
  songs: number;
  albums: number;
  photos: number;
  files: number;
}
export const savedOf = (s: Slice): SavedNumbers => ({
  videoSecs: part(s, 'media', 'video').secs, songs: part(s, 'media', 'audio').count, albums: part(s, 'albums', '').count,
  photos: part(s, 'media', 'photo').count, files: part(s, 'media', 'file').count,
});

/** Average speed (bytes per second) per via over timed rows; a via needs at least 3 of them. */
export function avgSpeedByVia(s: Slice): { via: string; bps: number; timed: number }[] {
  const out: { via: string; bps: number; timed: number }[] = [];
  for (const [via, t] of entries(s, 'viat')) {
    const secs = part(s, 'via', via).secs;
    if (via === '' || t.count < 3 || !(secs > 0)) continue;
    out.push({ via, bps: t.bytes / secs, timed: t.count });
  }
  return out.sort((a, b) => b.bps - a.bps);
}

/** "Debrid ran N times faster than your torrents": the ratio, or null unless both averages exist. */
export function debridFaster(s: Slice): number | null {
  const a = avgSpeedByVia(s);
  const d = a.find((x) => x.via === 'debrid');
  const t = a.find((x) => x.via === 'torrent');
  return d && t && t.bps > 0 ? d.bps / t.bps : null;
}

/** The Boost card: null while no download has Boost bytes. Wi-Fi is all bytes of those downloads minus the mobile part. */
export function boostOf(s: Slice): { downloads: number; mobileBytes: number; wifiBytes: number; mobilePct: number } | null {
  const b = part(s, 'boost', '');
  if (b.count === 0) return null;
  const wifi = Math.max(0, b.secs - b.bytes);
  return { downloads: b.count, mobileBytes: b.bytes, wifiBytes: wifi, mobilePct: b.secs > 0 ? Math.round((b.bytes / b.secs) * 100) : 0 };
}

const median = (xs: number[]): number => {
  const a = [...xs].sort((x, y) => x - y);
  const h = a.length >> 1;
  return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
};
/**
 * Boosted rows' median speed over the median of the other rows from the same sites. Detail rows only (folded months keep no
 * medians). Null unless both sides have 5 timed rows and the ratio is at least 1.2; rounded to one decimal.
 */
export function boostFaster(s: Slice): number | null {
  const timed = s.rows.filter(isTimed);
  const boosted = timed.filter((r) => (r.boostMobileBytes ?? 0) > 0);
  const hosts = new Set(boosted.map((r) => r.host).filter((h): h is string => !!h));
  const others = timed.filter((r) => !((r.boostMobileBytes ?? 0) > 0) && r.host && hosts.has(r.host));
  if (boosted.length < 5 || others.length < 5) return null;
  const n = median(boosted.map((r) => r.sessionBytes / r.activeSecs)) / median(others.map((r) => r.sessionBytes / r.activeSecs));
  return n >= 1.2 ? Math.round(n * 10) / 10 : null;
}

export interface Heat {
  /** Rows Monday to Sunday, 24 hours each. */
  cells: number[][];
  max: number;
  total: number;
  peakHour: number | null;
  /** Five finishes are enough to say "usually". */
  ready: boolean;
  busiest: { row: number; hour: number; count: number } | null;
  hours: number[];
}
/** Busiest day and hour from the `wkhr` parts (keys are Sunday = 0; the grid is Monday-first). */
export function heatOf(s: Slice): Heat {
  const cells = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const hours = new Array<number>(24).fill(0);
  for (const [k, v] of entries(s, 'wkhr')) {
    const key = Number(k);
    const wd = Math.floor(key / 24);
    const h = key % 24;
    cells[(wd + 6) % 7][h] += v.count;
    hours[h] += v.count;
  }
  let busiest: Heat['busiest'] = null;
  for (let r = 0; r < 7; r++) {
    for (let h = 0; h < 24; h++) {
      const c = cells[r][h];
      if (c > 0 && (busiest === null || c > busiest.count)) busiest = { row: r, hour: h, count: c };
    }
  }
  const total = sum(hours);
  const maxHour = Math.max(...hours);
  return { cells, max: busiest ? busiest.count : 0, total, peakHour: maxHour > 0 ? hours.indexOf(maxHour) : null, ready: total >= 5, busiest, hours };
}
/** Shade 0 (none) to 3 of a heat cell, as in the design: min(3, 1 + floor(v / max * 3)). */
export const heatShade = (v: number, max: number): number => (v <= 0 || max <= 0 ? 0 : Math.min(3, 1 + Math.floor((v / max) * 3)));

export const SPEED_LABELS = ['<1', '1–2', '2–5', '5–10', '10–20', '20–50', '50+'] as const;
export function histogramOf(s: Slice): { counts: number[]; tallest: number | null; total: number } {
  const counts = SPEED_LABELS.map((_, i) => part(s, 'speed', String(i)).count);
  const max = Math.max(...counts);
  return { counts, tallest: max > 0 ? counts.indexOf(max) : null, total: sum(counts) };
}

/** What the ad blocker saved is an estimate: about 24 KB and 0.3 s per blocked request. Cookie notices are left out. */
export const BLOCK_BYTES = 24 * 1024;
export const BLOCK_SECS = 0.3;
export function blockerOf(s: Slice, daily: readonly DailyRow[] = s.daily) {
  const blocked = sum(daily.map((d) => d.blocked ?? 0));
  const trackers = sum(daily.map((d) => d.blockedTrackers ?? 0));
  const cookies = sum(daily.map((d) => d.cookiesHidden ?? 0));
  const since = s.blockedSince;
  const startDay = s.range.kind === 'all' ? s.firstDay : s.range.start;
  return {
    blocked, trackers, cookies, ads: Math.max(0, blocked - trackers),
    dataBytes: blocked * BLOCK_BYTES, secs: blocked * BLOCK_SECS,
    since, startsBeforeSince: !!since && startDay !== null && startDay < dayNumber(since),
  };
}

/** The reliability, network and time rows of the Departure board. */
export function boardOf(s: Slice, daily: readonly DailyRow[] = s.daily, tz?: number) {
  const d = (k: keyof DailyRow) => sum(daily.map((x) => Number(x[k] ?? 0)));
  const finishedFolded = sum(s.monthly.map((m) => m.finished));
  const retried = s.rows.filter((r) => r.retries > 0).length + sum(s.monthly.map((m) => m.retried));
  const wait = part(s, 'wait', '');
  const torrentDown = d('torrentDownloaded');
  const upBytes = d('uploaded');
  return {
    torrentDownloaded: torrentDown, torrentUploaded: upBytes, shareRatio: torrentDown > 0 ? Math.round((upBytes / torrentDown) * 100) / 100 : null,
    wifi: d('wifi'), mobile: d('mobile'), boostMobile: part(s, 'boost', '').bytes, throughDebrid: part(s, 'via', 'debrid').bytes,
    firstTry: s.rows.length + finishedFolded - retried, retried, failed: d('failed'), cancelled: d('cancelled'),
    downloadingSecs: activeSecsOf(daily, s.rows, s.range as StatsRange, s.monthly, tz), avgWaitSecs: wait.count > 0 ? wait.secs / wait.count : null,
    recordsKept: s.rows.length,
  };
}

export interface MilestoneView {
  key: MilestoneKey | 'streak';
  reached: boolean;
  at: number | null;
  /** The New chip: stamped but Records has not drawn it yet. */
  fresh: boolean;
  /** Locked tickets (1 TB, 5,000): progress and its target. */
  progress?: { have: number; target: number };
  days?: number;
  from?: number | null;
  to?: number | null;
}
/** Records: streak numbers and the milestone tickets in display order. Reads all days, whatever the range. */
export function recordsOf(s: Slice, today: number) {
  const first = s.firstDay ?? today;
  const longest = longestStreakIn(s.dailyAll, { kind: 'year', start: first, end: today }, today);
  const idx = new Map(s.dailyAll.map((d) => [dayNumber(d.day), d.finished > 0]));
  let current = 0;
  for (let n = idx.get(today) ? today : today - 1; idx.get(n); n--) current++;
  const strip = Array.from({ length: 28 }, (_, i) => idx.get(today - 27 + i) === true);
  const stamped = new Map(s.milestones.map((m) => [m.key, m]));
  const bytes = sum(s.dailyAll.map((d) => d.downloaded));
  const count = sum(s.dailyAll.map((d) => d.finished));
  const tickets: MilestoneView[] = MILESTONE_KEYS.map((key) => {
    const m = stamped.get(key);
    const v: MilestoneView = { key, reached: !!m, at: m?.at ?? null, fresh: !!m && m.seen === 0 };
    if (!m && key === 'tb1') v.progress = { have: bytes, target: MILESTONE_BYTES.tb1 };
    if (!m && key === 'dl5000') v.progress = { have: count, target: MILESTONE_COUNTS.dl5000 };
    return v;
  });
  const streak: MilestoneView = { key: 'streak', reached: longest.days >= 2, at: null, fresh: false, days: longest.days, from: longest.from, to: longest.to };
  return { current, longest, strip, tickets, streak };
}

/** City buckets for the All range: one per month from the first stats month, or per quarter past 60 months. */
export function allBuckets(s: Slice, today: number): Bucket[] {
  if (s.firstDay === null) return [];
  const fm = s.firstDay;
  const byMonth = new Map<string, DailyRow[]>();
  for (const d of s.dailyAll) (byMonth.get(d.day.slice(0, 7)) ?? byMonth.set(d.day.slice(0, 7), []).get(d.day.slice(0, 7))!).push(d);
  // Months before the first daily row (data from before 0.26) come from the folded totals.
  const out: Bucket[] = [];
  const monthsList: { month: string; downloaded: number; finished: number; failed: number; cancelled: number }[] = [];
  const first = dayKey(fm * 86_400_000, 0).slice(0, 7);
  const nowMonth = dayKey(today * 86_400_000, 0).slice(0, 7);
  for (let m = first; m <= nowMonth; m = nextMonth(m)) {
    const ds = byMonth.get(m) ?? [];
    monthsList.push({ month: m, downloaded: sum(ds.map((d) => d.downloaded)), finished: sum(ds.map((d) => d.finished)), failed: sum(ds.map((d) => d.failed)), cancelled: sum(ds.map((d) => d.cancelled)) });
  }
  const group = monthsList.length > 60 ? 3 : 1;
  for (let i = 0; i < monthsList.length; i += group) {
    const g = monthsList.slice(i, i + group);
    const a = monthBounds(g[0].month).first;
    const b = monthBounds(g[g.length - 1].month).last;
    out.push({
      start: a, end: b, noun: group === 3 ? 'quarter' : 'month', downloaded: sum(g.map((x) => x.downloaded)), finished: sum(g.map((x) => x.finished)),
      failed: sum(g.map((x) => x.failed)), cancelled: sum(g.map((x) => x.cancelled)), future: a > today, current: a <= today && b >= today, weekend: false,
      label: g[0].month,
    });
  }
  return out;
}
const nextMonth = (m: string): string => {
  const [y, mm] = m.split('-').map(Number);
  return mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
};

/** Everything the screen draws from one slice, with the recorder's live counts merged into the days. */
export function cardsOf(s: Slice, opts: { today: number; live?: LiveCounts; tz?: number }) {
  const merged = opts.live ? mergeLive(s.dailyAll, opts.live) : s.dailyAll;
  const daily = merged.filter((d) => rangeHolds(s.range as StatsRange, dayNumber(d.day)));
  const t = (k: keyof DailyRow) => sum(daily.map((d) => Number(d[k] ?? 0)));
  const place = topPlace(s);
  const heat = heatOf(s);
  return {
    downloaded: t('downloaded'), finished: t('finished'), failed: t('failed'), cancelled: t('cancelled'), uploaded: t('uploaded'),
    activeSecs: activeSecsOf(daily, s.rows, s.range as StatsRange, s.monthly, opts.tz),
    topPlace: place, blocker: blockerOf(s, daily), board: boardOf(s, daily, opts.tz), heat, hist: histogramOf(s), quality: qualityOf(s), saved: savedOf(s),
    fastest: s.best.fastest ?? null, records: { biggest: s.best.biggest ?? null, longestVideo: s.best.longestVideo ?? null, longestWait: s.best.longestWait ?? null },
    speedByVia: avgSpeedByVia(s), debridFaster: debridFaster(s), boost: boostOf(s), boostFaster: boostFaster(s),
    cargoSize: cargoByVia(s, 'size'), cargoCount: cargoByVia(s, 'count'), sitesByCount: topSites(s, 'count'), sitesBySize: topSites(s, 'size'),
    empty: t('downloaded') <= 0 && t('finished') <= 0 && s.rows.length === 0 && s.monthly.length === 0,
  };
}
