/** Row shapes as SQLite returns them, and their mapping to the app's types. Shared by the store and the slice reader. */
import type { BestRow, DailyRow, MilestoneRow, MonthlyRow, PartRow, StatsRecord } from './types.ts';

export type RecRow = {
  id: string; kind: string; name: string; size: number; category: string | null; source: string | null;
  active_secs: number; session_bytes: number; uploaded: number; bytes_wifi: number; bytes_mobile: number;
  added_at: number; finished_at: number; retries: number;
  via?: string | null; host?: string | null; media?: string | null; format?: string | null; duration_secs?: number | null;
  batch?: string | null; boost_mobile_bytes?: number | null; no_site?: number | null;
};
export type DayRow = {
  day: string; downloaded: number; uploaded: number; mobile: number; wifi: number; finished: number; failed: number; cancelled: number;
  active_secs?: number; torrent_downloaded?: number; blocked?: number; blocked_trackers?: number; cookies_hidden?: number;
};
export type MonRow = { month: string; downloaded: number; uploaded: number; wifi: number; mobile: number; finished: number; active_secs: number; retried: number };
type PartSqlRow = { month: string; dim: string; key: string; count: number; bytes: number; secs: number };
type BestSqlRow = { month: string; what: string; value: number; via: string | null; host: string | null; at: number };

export const toRecord = (r: RecRow): StatsRecord => ({
  id: String(r.id), kind: r.kind as StatsRecord['kind'], name: String(r.name ?? ''), size: Number(r.size),
  category: r.category ?? null, source: r.source ?? null, activeSecs: Number(r.active_secs), sessionBytes: Number(r.session_bytes),
  uploaded: Number(r.uploaded), bytesWifi: Number(r.bytes_wifi), bytesMobile: Number(r.bytes_mobile),
  addedAt: Number(r.added_at), finishedAt: Number(r.finished_at), retries: Number(r.retries),
  via: r.via ?? null, host: r.host ?? null, media: r.media ?? null, format: r.format ?? null,
  durationSecs: r.duration_secs == null ? null : Number(r.duration_secs), batch: r.batch ?? null,
  boostMobileBytes: Number(r.boost_mobile_bytes ?? 0), noSite: Number(r.no_site ?? 0) === 1 ? 1 : 0,
});

export const toDaily = (r: DayRow): DailyRow => ({
  day: String(r.day), downloaded: Number(r.downloaded), uploaded: Number(r.uploaded), mobile: Number(r.mobile),
  wifi: Number(r.wifi), finished: Number(r.finished), failed: Number(r.failed), cancelled: Number(r.cancelled), activeSecs: Number(r.active_secs ?? 0),
  torrentDownloaded: Number(r.torrent_downloaded ?? 0), blocked: Number(r.blocked ?? 0),
  blockedTrackers: Number(r.blocked_trackers ?? 0), cookiesHidden: Number(r.cookies_hidden ?? 0),
});

export const toMonthly = (r: MonRow): MonthlyRow => ({
  month: String(r.month), downloaded: Number(r.downloaded), uploaded: Number(r.uploaded), wifi: Number(r.wifi),
  mobile: Number(r.mobile), finished: Number(r.finished), activeSecs: Number(r.active_secs), retried: Number(r.retried),
});

export const toPart = (r: PartSqlRow): PartRow => ({
  month: String(r.month), dim: String(r.dim), key: String(r.key ?? ''), count: Number(r.count), bytes: Number(r.bytes), secs: Number(r.secs),
});

export const toBest = (r: BestSqlRow): BestRow => ({
  month: String(r.month), what: String(r.what), value: Number(r.value), via: r.via ?? null, host: r.host ?? null, at: Number(r.at),
});

export const toMilestone = (r: { key: string; at: number; seen: number }): MilestoneRow => ({
  key: String(r.key), at: Number(r.at), seen: Number(r.seen) === 1 ? 1 : 0,
});
