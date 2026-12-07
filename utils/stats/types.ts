/** Row shapes of the local stats tables. Times are unix seconds, sizes are bytes. */

export type StatsKind = 'torrent' | 'link' | 'stream';

/** One finished item. Written once per id. */
export interface StatsRecord {
  id: string;
  kind: StatsKind;
  name: string;
  size: number;
  category: string | null;
  /** Search provider id, or 'link' | 'share' | 'feed' | 'watch'. Null when the add did not say. */
  source: string | null;
  activeSecs: number;
  sessionBytes: number;
  uploaded: number;
  bytesWifi: number;
  bytesMobile: number;
  addedAt: number;
  finishedAt: number;
  retries: number;
  /** Added in schema 3. Absent or null on rows from before it. */
  via?: string | null;
  host?: string | null;
  media?: string | null;
  format?: string | null;
  durationSecs?: number | null;
  batch?: string | null;
  boostMobileBytes?: number;
  noSite?: 0 | 1;
}

/** What `addDaily` and `commitPlan` add to one day beyond the day counts. */
export interface DayExtras {
  torrentDownloaded: number;
  blocked: number;
}

export interface DayCounts {
  downloaded: number;
  uploaded: number;
  mobile: number;
  wifi: number;
  finished: number;
  failed: number;
  cancelled: number;
  /** Seconds that day while anything was Downloading, wall-clock. Days before 0.27 read 0. */
  activeSecs: number;
}

/** `day` is the local calendar day, YYYY-MM-DD. The last four are schema 3 columns; rows from before it read 0 (or absent). */
export interface DailyRow extends DayCounts {
  day: string;
  torrentDownloaded?: number;
  blocked?: number;
  blockedTrackers?: number;
  cookiesHidden?: number;
}

/** One row of `stats_monthly_part`: what the cards need from a folded month. */
export interface PartRow {
  month: string;
  dim: string;
  key: string;
  count: number;
  bytes: number;
  secs: number;
}

/** One row of `stats_monthly_best`: the record holder of a folded month. */
export interface BestRow {
  month: string;
  what: string;
  value: number;
  via: string | null;
  host: string | null;
  at: number;
}

/** One row of `stats_milestones`: when a milestone was first reached (unix seconds), and whether Records has shown it. */
export interface MilestoneRow {
  key: string;
  at: number;
  seen: 0 | 1;
}

/** Detailed records older than 24 months, folded. `month` is YYYY-MM. */
export interface MonthlyRow {
  month: string;
  downloaded: number;
  uploaded: number;
  wifi: number;
  mobile: number;
  finished: number;
  activeSecs: number;
  retried: number;
}

export const zeroDay = (): DayCounts => ({ downloaded: 0, uploaded: 0, mobile: 0, wifi: 0, finished: 0, failed: 0, cancelled: 0, activeSecs: 0 });
