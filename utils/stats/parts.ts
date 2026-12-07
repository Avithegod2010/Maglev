/**
 * What the cards need from a set of finished rows, as small additive parts. The rollup writes them for a folded month
 * (`stats_monthly_part`), and the slice reader computes the same parts for the detail rows in a range, so a card sums one list
 * whether a month is folded or not. Pure.
 */
import { mediaOf } from './media.ts';
import { localParts } from './time.ts';
import type { StatsRecord } from './types.ts';

export const PART_DIMS = ['via', 'viat', 'host', 'media', 'format', 'wkhr', 'speed', 'albums', 'boost', 'viaboost', 'wait', 'torrent'] as const;
export type PartDim = (typeof PART_DIMS)[number];
export const BEST_KINDS = ['biggest', 'fastest', 'longestVideo', 'longestWait'] as const;
export type BestKind = (typeof BEST_KINDS)[number];

/** A month keeps its top 50 sites by count; the rest are summed under the empty key. */
export const HOST_PARTS_MAX = 50;
/** Items shorter than this are left out of speeds: a 1 second burst says nothing about speed. */
export const MIN_SPEED_SECS = 3;
const MB = 1024 * 1024;
/** Upper edges of the speed histogram buckets 0 to 5 in MB/s. Bucket 6 is everything above the last edge. */
export const SPEED_EDGES_MB = [1, 2, 5, 10, 20, 50] as const;

export const isTimed = (r: Pick<StatsRecord, 'activeSecs' | 'sessionBytes'>): boolean => r.activeSecs >= MIN_SPEED_SECS && r.sessionBytes > 0;

/** The histogram bucket (0 to 6) of a speed in bytes per second. */
export function speedBucket(bps: number): number {
  const mbps = bps / MB;
  let i = 0;
  while (i < SPEED_EDGES_MB.length && mbps >= SPEED_EDGES_MB[i]) i++;
  return i;
}

export interface PartAdd {
  dim: PartDim;
  key: string;
  count: number;
  bytes: number;
  secs: number;
}

export interface BestVal {
  value: number;
  via: string | null;
  host: string | null;
  at: number;
}

export const mediaOfRow = (r: Pick<StatsRecord, 'media' | 'name' | 'format'>): string => r.media ?? mediaOf(r.name, r.format);

/** Every part the rows add. Hosts are not capped here; the rollup caps them with `capHosts`. */
export function partsOfRows(rows: readonly StatsRecord[], tz?: number): PartAdd[] {
  const m = new Map<string, PartAdd>();
  const add = (dim: PartDim, key: string, count: number, bytes: number, secs: number) => {
    const id = `${dim}|${key}`;
    const e = m.get(id) ?? { dim, key, count: 0, bytes: 0, secs: 0 };
    e.count += count;
    e.bytes += bytes;
    e.secs += secs;
    m.set(id, e);
  };
  const batches = new Set<string>();
  for (const r of rows) {
    const via = r.via ?? '';
    const timed = isTimed(r);
    add('via', via, 1, r.sessionBytes, timed ? r.activeSecs : 0);
    if (timed) add('viat', via, 1, r.sessionBytes, 0);
    add('host', r.host ?? '', 1, r.sessionBytes, 0);
    const media = mediaOfRow(r);
    add('media', media, 1, r.sessionBytes, r.durationSecs && r.durationSecs > 0 ? r.durationSecs : 0);
    if (r.format) add('format', r.format, 1, 0, 0);
    const p = localParts(r.finishedAt * 1000, tz);
    add('wkhr', String(p.weekday * 24 + p.hour), 1, 0, 0);
    if (timed) add('speed', String(speedBucket(r.sessionBytes / r.activeSecs)), 1, 0, 0);
    if (media === 'audio' && r.batch) batches.add(r.batch);
    const boost = r.boostMobileBytes ?? 0;
    if (boost > 0) {
      add('boost', '', 1, boost, r.sessionBytes);
      if (timed) add('viaboost', via, 1, r.sessionBytes, r.activeSecs);
    }
    if (r.addedAt > 0) add('wait', '', 1, 0, Math.max(0, r.finishedAt - r.addedAt));
    if (r.kind === 'torrent') add('torrent', '', 1, r.sessionBytes, 0);
  }
  if (batches.size > 0) add('albums', '', batches.size, 0, 0);
  return [...m.values()];
}

/** Keeps the `max` sites with the most finishes (ties: more bytes, then name) and sums the rest under the empty key. */
export function capHosts(parts: readonly PartAdd[], max: number = HOST_PARTS_MAX): PartAdd[] {
  const hosts = parts.filter((p) => p.dim === 'host' && p.key !== '').sort((a, b) => b.count - a.count || b.bytes - a.bytes || (a.key < b.key ? -1 : 1));
  if (hosts.length <= max) return [...parts];
  const drop = new Set(hosts.slice(max).map((h) => h.key));
  const out: PartAdd[] = [];
  const rest: PartAdd = { ...(parts.find((p) => p.dim === 'host' && p.key === '') ?? { dim: 'host' as PartDim, key: '', count: 0, bytes: 0, secs: 0 }) };
  for (const p of parts) {
    if (p.dim === 'host' && p.key === '') continue;
    if (p.dim === 'host' && drop.has(p.key)) {
      rest.count += p.count;
      rest.bytes += p.bytes;
    } else out.push(p);
  }
  out.push(rest);
  return out;
}

/** The record holder of each kind among the rows. The earlier finish wins a tie. A kind with no value above 0 is absent. */
export function bestOfRows(rows: readonly StatsRecord[]): Partial<Record<BestKind, BestVal>> {
  const out: Partial<Record<BestKind, BestVal>> = {};
  const offer = (what: BestKind, value: number, r: StatsRecord) => {
    const v = Math.floor(value);
    if (!(v > 0)) return;
    const cur = out[what];
    if (!cur || v > cur.value) out[what] = { value: v, via: r.via ?? null, host: r.host ?? null, at: r.finishedAt };
  };
  for (const r of [...rows].sort((a, b) => a.finishedAt - b.finishedAt)) {
    offer('biggest', r.size, r);
    if (isTimed(r)) offer('fastest', r.sessionBytes / r.activeSecs, r);
    if (mediaOfRow(r) === 'video' && r.durationSecs) offer('longestVideo', r.durationSecs, r);
    if (r.addedAt > 0) offer('longestWait', r.finishedAt - r.addedAt, r);
  }
  return out;
}
