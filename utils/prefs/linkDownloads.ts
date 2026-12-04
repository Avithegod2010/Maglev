/**
 * Link download prefs: how many parts (connections) a plain-file link download uses, and how many chunks of a
 * video stream are fetched at once.
 * The engine accepts 1 to 32 parts and falls back to 1 when a server does not support ranges.
 * Persisted in the kv store and read through a hook, like utils/prefs/lists.ts.
 */
import { useSyncExternalStore } from 'react';
import { kvGet, kvSet } from './kv.ts';

export const PART_CHOICES = [1, 2, 4, 8, 16, 32] as const;
export type DownloadParts = (typeof PART_CHOICES)[number];

/**
 * Eight for anyone who never picked a count. Only an explicit choice is stored, so an absent value reads as this
 * default and a stored 4 stays 4.
 */
export const DEFAULT_DOWNLOAD_PARTS: DownloadParts = 8;

/** More chunks at once can be faster on a fast connection; each one is held in memory until it is written. */
export const STREAM_CHUNK_CHOICES = [3, 6, 9, 12] as const;
export type StreamChunks = (typeof STREAM_CHUNK_CHOICES)[number];

/** Six is what streams always used, so anyone who never picked keeps today's behaviour. */
export const DEFAULT_STREAM_CHUNKS: StreamChunks = 6;

export interface LinkDownloadPrefs {
  /** Parts per download (links, video sites, the browser, playlists): 1, 2, 4, 8, 16 or 32. */
  downloadParts: DownloadParts;
  /** Chunks of a video stream (HLS, DASH, or a joined video and sound pair) fetched at once: 3, 6, 9 or 12. */
  streamChunks: StreamChunks;
}

const KEY = 'maglev.linkDownloads.prefs.v1';

/** Anything that is not one of the allowed counts becomes the default. */
export function normalizeDownloadParts(raw: unknown): DownloadParts {
  return (PART_CHOICES as readonly unknown[]).includes(raw) ? (raw as DownloadParts) : DEFAULT_DOWNLOAD_PARTS;
}

/** Anything that is not one of the allowed chunk counts becomes the default. */
export function normalizeStreamChunks(raw: unknown): StreamChunks {
  return (STREAM_CHUNK_CHOICES as readonly unknown[]).includes(raw) ? (raw as StreamChunks) : DEFAULT_STREAM_CHUNKS;
}

/** Tolerant parse: unknown or missing fields fall back to defaults. */
function normalizeLinkDownloadPrefs(raw: unknown): LinkDownloadPrefs {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { downloadParts: normalizeDownloadParts(o.downloadParts), streamChunks: normalizeStreamChunks(o.streamChunks) };
}

let cache: LinkDownloadPrefs | null = null;

/** The `segments` option every plain-file add carries, read at the moment of the add. */
export function partsSegments(): { segments: DownloadParts } {
  return { segments: getLinkDownloadPrefs().downloadParts };
}
const listeners = new Set<() => void>();

export function getLinkDownloadPrefs(): LinkDownloadPrefs {
  if (cache) return cache;
  let parsed: unknown = null;
  try {
    const raw = kvGet(KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    // Unreadable: use defaults for this session.
  }
  cache = normalizeLinkDownloadPrefs(parsed);
  return cache;
}

export function updateLinkDownloadPrefs(
  change: Partial<LinkDownloadPrefs> | ((p: LinkDownloadPrefs) => Partial<LinkDownloadPrefs>),
): LinkDownloadPrefs {
  const prev = getLinkDownloadPrefs();
  const patch = typeof change === 'function' ? change(prev) : change;
  cache = normalizeLinkDownloadPrefs({ ...prev, ...patch });
  try {
    kvSet(KEY, JSON.stringify(cache));
  } catch {
    // Kept in memory only.
  }
  listeners.forEach((l) => l());
  return cache;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Calls `l` after every change to the prefs. Returns the unsubscribe. */
export const subscribeLinkDownloadPrefs = subscribe;

/** Reactive prefs plus the updater. */
export function useLinkDownloadPrefs(): [LinkDownloadPrefs, typeof updateLinkDownloadPrefs] {
  const prefs = useSyncExternalStore(subscribe, getLinkDownloadPrefs, getLinkDownloadPrefs);
  return [prefs, updateLinkDownloadPrefs];
}
