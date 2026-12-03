/** Plain-words helpers for how many people share a result. No React, so tests run them directly. */

/** Zero or one person sharing: how fast it goes, or whether it starts, depends on the people sharing it. */
export function isLowShare(seeders: number | undefined): boolean {
  return seeders !== undefined && seeders <= 1;
}

/** Short badge for a row, or null when the result is healthy or the source gives no counts. */
export function sharingBadge(seeders: number | undefined): string | null {
  if (seeders === undefined) return null;
  if (seeders === 0) return 'Not shared right now';
  if (seeders === 1) return 'Shared by 1 person';
  return null;
}

/**
 * The preview's one line on what a badge means. It says the limit is the torrent's (who shares it), never Maglev's:
 * a torrent downloads only from the people sharing it.
 */
export function sharingHint(seeders: number | undefined): string | null {
  if (seeders === 0) return 'Torrents download from the people sharing them. This one starts when someone shares it again.';
  if (seeders === 1) return 'Torrents download from the people sharing them. Its speed depends on that one person.';
  return null;
}

/** "12 sharing, 3 downloading" for the preview and screen readers. */
export function sharingWords(seeders: number | undefined, leechers: number | undefined): string {
  if (seeders === undefined && leechers === undefined) return 'Sharing count unknown';
  const sharing = seeders === undefined ? 'Sharing count unknown' : seeders === 0 ? '0 sharing' : `${seeders.toLocaleString('en-US')} sharing`;
  return leechers === undefined ? sharing : `${sharing}, ${leechers.toLocaleString('en-US')} downloading`;
}

export interface ResultFilter {
  hideDead: boolean;
  /** Smallest size to show. Undefined or 0 means no minimum. */
  minBytes?: number;
  /** Largest size to show. Undefined means no limit. */
  maxBytes?: number;
}

/** Unknown counts and sizes are never filtered out. */
export function passesResultFilter(r: { seeders?: number; sizeBytes?: number }, f: ResultFilter): boolean {
  if (f.hideDead && r.seeders === 0) return false;
  if (f.minBytes !== undefined && f.minBytes > 0 && r.sizeBytes !== undefined && r.sizeBytes < f.minBytes) return false;
  if (f.maxBytes !== undefined && r.sizeBytes !== undefined && r.sizeBytes > f.maxBytes) return false;
  return true;
}
