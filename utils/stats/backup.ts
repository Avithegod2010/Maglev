/**
 * Stats in a backup file: an optional section, only when the user ticks it.
 * Pure. Reading is strict: anything that is not a well-formed row is dropped, and a section far past anything real is refused whole.
 */
import { isPlainObject } from '../backup/format.ts';
import type { BestRow, DailyRow, MilestoneRow, MonthlyRow, PartRow, StatsRecord } from './types.ts';
import type { StatsSection } from './store.ts';
import { BEST_KINDS, PART_DIMS } from './parts.ts';
import { isMilestoneKey } from './milestones.ts';

export type { StatsSection } from './store.ts';

/** A section with more rows than this in any table is a damaged or hostile file: it is refused, not cut. */
export const MAX_SECTION_ROWS = 200_000;
const VIAS = new Set(['torrent', 'video', 'link', 'browser', 'debrid', 'share']);
const MEDIA = new Set(['video', 'audio', 'photo', 'file']);

export function buildStatsSection(rows: Partial<StatsSection> & { records: readonly StatsRecord[]; daily: readonly DailyRow[]; monthly: readonly MonthlyRow[] }): StatsSection {
  return {
    v: 2,
    records: rows.records.map((r) => ({ ...r })),
    daily: rows.daily.map((d) => ({ ...d })),
    monthly: rows.monthly.map((m) => ({ ...m })),
    parts: (rows.parts ?? []).map((p) => ({ ...p })),
    best: (rows.best ?? []).map((b) => ({ ...b })),
    milestones: (rows.milestones ?? []).map((m) => ({ ...m })),
    meta: { blocked_since: rows.meta?.blocked_since ?? null },
  };
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const short = (v: unknown, max: number): string | null => {
  const t = text(v);
  return t !== null && t.length <= max ? t : null;
};
const KINDS = new Set(['torrent', 'link', 'stream']);
const MONTH = /^\d{4}-\d{2}$/;

function record(raw: unknown): StatsRecord | null {
  if (!isPlainObject(raw)) return null;
  const id = text(raw.id);
  const finishedAt = count(raw.finishedAt);
  if (!id || finishedAt === null || finishedAt === 0 || !KINDS.has(raw.kind as string)) return null;
  const dur = count(raw.durationSecs);
  const via = text(raw.via);
  const media = text(raw.media);
  return {
    id, kind: raw.kind as StatsRecord['kind'], name: typeof raw.name === 'string' ? raw.name.slice(0, 255) : '', size: count(raw.size) ?? 0,
    category: text(raw.category), source: text(raw.source), activeSecs: count(raw.activeSecs) ?? 0, sessionBytes: count(raw.sessionBytes) ?? 0,
    uploaded: count(raw.uploaded) ?? 0, bytesWifi: count(raw.bytesWifi) ?? 0, bytesMobile: count(raw.bytesMobile) ?? 0,
    addedAt: count(raw.addedAt) ?? 0, finishedAt, retries: count(raw.retries) ?? 0,
    via: via && VIAS.has(via) ? via : null, host: short(raw.host, 253), media: media && MEDIA.has(media) ? media : null, format: short(raw.format, 16),
    durationSecs: dur !== null && dur >= 1 && dur <= 172_800 ? dur : null, batch: short(raw.batch, 24),
    boostMobileBytes: count(raw.boostMobileBytes) ?? 0, noSite: raw.noSite === 1 ? 1 : 0,
  };
}

function daily(raw: unknown): DailyRow | null {
  if (!isPlainObject(raw)) return null;
  const day = text(raw.day);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return {
    day, downloaded: count(raw.downloaded) ?? 0, uploaded: count(raw.uploaded) ?? 0, mobile: count(raw.mobile) ?? 0, wifi: count(raw.wifi) ?? 0,
    finished: count(raw.finished) ?? 0, failed: count(raw.failed) ?? 0, cancelled: count(raw.cancelled) ?? 0, activeSecs: count(raw.activeSecs) ?? 0,
    torrentDownloaded: count(raw.torrentDownloaded) ?? 0, blocked: count(raw.blocked) ?? 0, blockedTrackers: count(raw.blockedTrackers) ?? 0,
    cookiesHidden: count(raw.cookiesHidden) ?? 0,
  };
}

function monthly(raw: unknown): MonthlyRow | null {
  if (!isPlainObject(raw)) return null;
  const month = text(raw.month);
  if (!month || !MONTH.test(month)) return null;
  return {
    month, downloaded: count(raw.downloaded) ?? 0, uploaded: count(raw.uploaded) ?? 0, wifi: count(raw.wifi) ?? 0, mobile: count(raw.mobile) ?? 0,
    finished: count(raw.finished) ?? 0, activeSecs: count(raw.activeSecs) ?? 0, retried: count(raw.retried) ?? 0,
  };
}

function part(raw: unknown): PartRow | null {
  if (!isPlainObject(raw)) return null;
  const month = text(raw.month);
  const dim = text(raw.dim);
  if (!month || !MONTH.test(month) || !dim || !(PART_DIMS as readonly string[]).includes(dim) || typeof raw.key !== 'string' || raw.key.length > 253) return null;
  return { month, dim, key: raw.key, count: count(raw.count) ?? 0, bytes: count(raw.bytes) ?? 0, secs: count(raw.secs) ?? 0 };
}

function best(raw: unknown): BestRow | null {
  if (!isPlainObject(raw)) return null;
  const month = text(raw.month);
  const what = text(raw.what);
  const value = count(raw.value);
  if (!month || !MONTH.test(month) || !what || !(BEST_KINDS as readonly string[]).includes(what) || value === null || value === 0) return null;
  const via = text(raw.via);
  return { month, what, value, via: via && VIAS.has(via) ? via : null, host: short(raw.host, 253), at: count(raw.at) ?? 0 };
}

function milestone(raw: unknown): MilestoneRow | null {
  if (!isPlainObject(raw)) return null;
  const key = text(raw.key);
  const at = count(raw.at);
  if (!key || !isMilestoneKey(key) || at === null) return null;
  return { key, at, seen: raw.seen === 1 ? 1 : 0 };
}

/** Null when the value is not a stats section this app can read: missing, newer than version 2, or past the sanity cap. A version 1 section reads with the new lists empty. */
export function parseStatsSection(raw: unknown): StatsSection | null {
  if (!isPlainObject(raw) || (raw.v !== 1 && raw.v !== 2)) return null;
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const lists = [raw.records, raw.daily, raw.monthly, raw.parts, raw.best, raw.milestones].map(list);
  if (lists.some((l) => l.length > MAX_SECTION_ROWS)) return null;
  const meta = isPlainObject(raw.meta) ? raw.meta : {};
  const since = text(meta.blocked_since);
  return {
    v: 2,
    records: lists[0].flatMap((r) => record(r) ?? []),
    daily: lists[1].flatMap((d) => daily(d) ?? []),
    monthly: lists[2].flatMap((m) => monthly(m) ?? []),
    parts: lists[3].flatMap((p) => part(p) ?? []),
    best: lists[4].flatMap((b) => best(b) ?? []),
    milestones: lists[5].flatMap((m) => milestone(m) ?? []),
    meta: { blocked_since: since && /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : null },
  };
}
