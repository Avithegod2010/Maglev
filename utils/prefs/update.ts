/**
 * Update prefs: persisted in the kv store, read through a hook.
 * `pending` is the downloaded update (its info and file path), kept so a restart can offer Install.
 */
import { useSyncExternalStore } from 'react';
import { kvGet, kvSet } from './kv.ts';
import type { UpdateInfo } from '../update/check.ts';
import type { UpdateMode } from '../update/machine.ts';

export interface UpdatePrefs {
  updateMode: UpdateMode;
  /** "Check automatically", on by default. */
  updateAutoCheck: boolean;
  /** Epoch ms of the last automatic or manual check that succeeded, or null. */
  lastCheckAt: number | null;
  /** Epoch ms of the last check that failed, or null. An automatic check may try again an hour after it. */
  lastCheckFailedAt: number | null;
  /** Files that failed Maglev's checks, by SHA-256 and time: the automatic path skips them for a day. */
  refused: { sha256: string; at: number }[];
  /**
   * The release the automatic check ignores, as `skipKey` gives it (the base versionCode, or a version name for an
   * older find). The manual check still shows it.
   */
  skippedVersion: string | null;
  pending: { info: UpdateInfo; path: string } | null;
  /** The release the last check found, kept so a restart re-routes it instead of waiting 24 h. */
  available: UpdateInfo | null;
  /** `<kind>:<version>` of the last notice posted, so a restored update doesn't post again. */
  notifiedVersion: string | null;
  /** "Show new features after updates", on by default. UI only. */
  showHighlights: boolean;
  /** "Keep video sites working": a daily background yt-dlp update. On by default. */
  videoSitesAuto: boolean;
  /** "Update on mobile data": lets that update use a metered network. Off by default. */
  videoSitesMobile: boolean;
}

const UPDATE_MODES: readonly UpdateMode[] = ['ask', 'download', 'auto'];
const KEY = 'maglev.update.prefs.v1';

export function defaultUpdatePrefs(): UpdatePrefs {
  return { updateMode: 'download', updateAutoCheck: true, lastCheckAt: null, lastCheckFailedAt: null, refused: [], skippedVersion: null, pending: null, available: null, notifiedVersion: null, showHighlights: true, videoSitesAuto: true, videoSitesMobile: false };
}

function normalizeInfo(raw: unknown): UpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  const version = str(o.version);
  const tag = str(o.tag);
  const apkUrl = str(o.apkUrl);
  const pageUrl = str(o.pageUrl);
  const sha256 = typeof o.sha256 === 'string' && /^[0-9a-f]{64}$/.test(o.sha256) ? o.sha256 : null;
  if (!version || !tag || !apkUrl || !pageUrl || !sha256) return null;
  const info: UpdateInfo = {
    version,
    tag,
    notes: typeof o.notes === 'string' ? o.notes : '',
    pageUrl,
    apkUrl,
    sha256,
    size: typeof o.size === 'number' && o.size > 0 ? o.size : 0,
  };
  if (typeof o.versionCode === 'number' && Number.isInteger(o.versionCode) && o.versionCode > 0) info.versionCode = o.versionCode;
  if (typeof o.minSdk === 'number' && Number.isInteger(o.minSdk) && o.minSdk > 0) info.minSdk = o.minSdk;
  if (o.mode === 'signed' || o.mode === 'backup' || o.mode === 'manual') info.mode = o.mode;
  return info;
}

/** Tolerant parse: unknown or missing fields fall back to defaults. */
export function normalizeUpdatePrefs(raw: unknown): UpdatePrefs {
  const d = defaultUpdatePrefs();
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const p = o.pending && typeof o.pending === 'object' ? (o.pending as Record<string, unknown>) : null;
  const info = p ? normalizeInfo(p.info) : null;
  return {
    updateMode: UPDATE_MODES.includes(o.updateMode as UpdateMode) ? (o.updateMode as UpdateMode) : d.updateMode,
    updateAutoCheck: o.updateAutoCheck !== false,
    lastCheckAt: typeof o.lastCheckAt === 'number' && Number.isFinite(o.lastCheckAt) ? o.lastCheckAt : null,
    lastCheckFailedAt: typeof o.lastCheckFailedAt === 'number' && Number.isFinite(o.lastCheckFailedAt) ? o.lastCheckFailedAt : null,
    refused: Array.isArray(o.refused)
      ? (o.refused as unknown[])
          .filter((r): r is { sha256: string; at: number } => !!r && typeof (r as { sha256?: unknown }).sha256 === 'string' && /^[0-9a-f]{64}$/.test((r as { sha256: string }).sha256) && Number.isFinite((r as { at?: unknown }).at))
          .slice(-8)
      : [],
    skippedVersion: typeof o.skippedVersion === 'string' && o.skippedVersion !== '' ? o.skippedVersion : null,
    pending: info && p && typeof p.path === 'string' && p.path !== '' ? { info, path: p.path } : null,
    available: normalizeInfo(o.available),
    notifiedVersion: typeof o.notifiedVersion === 'string' && o.notifiedVersion !== '' ? o.notifiedVersion : null,
    showHighlights: o.showHighlights !== false,
    videoSitesAuto: o.videoSitesAuto !== false,
    videoSitesMobile: o.videoSitesMobile === true,
  };
}

let cache: UpdatePrefs | null = null;
const listeners = new Set<() => void>();

export function getUpdatePrefs(): UpdatePrefs {
  if (cache) return cache;
  let parsed: unknown = null;
  try {
    const raw = kvGet(KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    // Unreadable: use defaults for this session.
  }
  cache = normalizeUpdatePrefs(parsed);
  return cache;
}

export function updateUpdatePrefs(change: Partial<UpdatePrefs> | ((p: UpdatePrefs) => Partial<UpdatePrefs>)): UpdatePrefs {
  const prev = getUpdatePrefs();
  const patch = typeof change === 'function' ? change(prev) : change;
  cache = normalizeUpdatePrefs({ ...prev, ...patch });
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

/** Reactive prefs plus the updater. */
export function useUpdatePrefs(): [UpdatePrefs, typeof updateUpdatePrefs] {
  const prefs = useSyncExternalStore(subscribe, getUpdatePrefs, getUpdatePrefs);
  return [prefs, updateUpdatePrefs];
}
