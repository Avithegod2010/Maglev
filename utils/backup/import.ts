/**
 * Restore: turns a parsed backup into changes. Pure: the engine, the stores and the file system are injected.
 * Settings and prefs replace what is there; torrents, downloads and video-site queues are only added, always paused.
 */
import { backupCopy } from '../../constants/copy.ts';
import type { MaglevSettings } from '../../modules/maglev-engine/src/MaglevSettings.types.ts';
import type { StatsSection } from '../stats/store.ts';
import type { AddTorrentOptions, DownloadOptions, EngineResult, VideoQueueQuality, VideoQueueRequest } from '../../modules/maglev-engine/src/MaglevEngine.types.ts';
import {
  DEFAULT_SORT_FOLDERS,
  type SortCategoryId,
} from '../../modules/maglev-engine/src/MaglevSettings.types.ts';
import {
  PART_PREFS,
  mergeDeviceBound,
  scrubUrl,
  type Backup,
  type BackupDownload,
  type BackupPart,
  type RestorePart,
  type BackupTorrent,
  type PrefKey,
} from './format.ts';

export interface ImportEngine {
  addTorrent(source: string, options: AddTorrentOptions): Promise<EngineResult<{ id: string; infoHash: string }>>;
  addDownload(url: string, options: DownloadOptions): Promise<EngineResult<{ id: string }>>;
  recheck(id: string): Promise<EngineResult>;
  resume(id: string): Promise<EngineResult>;
  resumeDownload(id: string): Promise<EngineResult>;
  /** The durable video-site path: reads each page again, picks the quality and adds the download. */
  videoQueueStart?(queue: VideoQueueRequest): Promise<EngineResult<{ id: string }>>;
  /** Releases a restored queue: it stops holding its adds and the downloads it already added start. */
  videoQueueStartAll?(id: string): Promise<EngineResult<{ started: number }>>;
}

export interface ImportDeps {
  engine: ImportEngine;
  /** True when the folder exists and the app can use it on this phone. */
  folderExists: (path: string) => boolean | Promise<boolean>;
  /** Info hashes (lowercase) of torrents already in the engine. */
  existingHashes: ReadonlySet<string>;
  /** Link downloads already in the engine, as shown by the engine (`urlDisplay`). */
  existingUrls: readonly string[];
  /** Page links of the video-site downloads already in the engine (`pageUrl`). */
  existingPageUrls?: readonly string[];
  /** The Video quality setting on this phone, as a playlist quality. Used for a video whose own quality was not kept. */
  defaultVideoQuality?: () => VideoQueueQuality;
  /** Debrid services connected on this phone now, by id. */
  connectedDebrid?: () => Promise<readonly string[]>;
  currentSettings: MaglevSettings;
  applySettings: (settings: MaglevSettings) => void;
  /** Hands a pref to the store that owns it (it normalises and notifies). */
  applyPref: (key: PrefKey, value: unknown) => void;
  /** Pushes schedule and feed rules to the engine. */
  syncNative?: () => Promise<void>;
  /** Adds the stats rows this phone does not have (part `stats`). */
  applyStats?: (section: StatsSection) => Promise<unknown>;
}

/** Same address, ignoring a trailing slash, the case of the host and any query or fragment. */
export function urlKey(url: string): string {
  const m = /^(https?):\/\/([^/?#]*)([^?#]*)/i.exec(url.trim());
  if (!m) return url.trim();
  const host = m[2].includes('@') ? m[2].slice(m[2].lastIndexOf('@') + 1) : m[2];
  const path = m[3].replace(/\/+$/, '');
  return `${m[1].toLowerCase()}://${host.toLowerCase()}${path}`;
}

/** A page address as a key: the query stays (it picks the video), the host's case and a trailing slash do not matter. */
export function pageKey(url: string): string {
  const m = /^(https?):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?/i.exec(scrubUrl(url).trim());
  if (!m) return url.trim();
  const host = m[2].includes('@') ? m[2].slice(m[2].lastIndexOf('@') + 1) : m[2];
  return `${m[1].toLowerCase()}://${host.toLowerCase()}${m[3].replace(/\/+$/, '')}${m[4] ?? ''}`;
}

export interface TorrentPlanItem {
  entry: BackupTorrent;
  /** The folder to use, or null for the default folder. */
  folder: string | null;
  usesDefaultFolder: boolean;
}

export interface Plan<T> {
  toAdd: T[];
  duplicates: number;
  /** Items whose saved folder is not on this phone. */
  defaultFolder: number;
}

async function resolveFolder(folder: string | null, exists: ImportDeps['folderExists']): Promise<{ folder: string | null; fellBack: boolean }> {
  if (!folder) return { folder: null, fellBack: false };
  let ok = false;
  try {
    ok = await exists(folder);
  } catch {
    ok = false;
  }
  return ok ? { folder, fellBack: false } : { folder: null, fellBack: true };
}

async function planTorrents(
  torrents: readonly BackupTorrent[],
  existingHashes: ReadonlySet<string>,
  folderExists: ImportDeps['folderExists'],
): Promise<Plan<TorrentPlanItem>> {
  const plan: Plan<TorrentPlanItem> = { toAdd: [], duplicates: 0, defaultFolder: 0 };
  for (const entry of torrents) {
    if (existingHashes.has(entry.infoHash.toLowerCase())) {
      plan.duplicates++;
      continue;
    }
    const r = await resolveFolder(entry.folder, folderExists);
    if (r.fellBack) plan.defaultFolder++;
    plan.toAdd.push({ entry, folder: r.folder, usesDefaultFolder: r.folder === null });
  }
  return plan;
}

type DownloadPlanItem = { entry: BackupDownload; folder: string | null };

async function planDownloads(
  downloads: readonly BackupDownload[],
  existingUrls: readonly string[],
  existingPageUrls: readonly string[],
  folderExists: ImportDeps['folderExists'],
): Promise<Plan<DownloadPlanItem> & { videos: DownloadPlanItem[]; expired: number }> {
  const have = new Set(existingUrls.map(urlKey));
  const havePages = new Set(existingPageUrls.map(pageKey));
  const fileVideos = new Set<string>();
  const plan: Plan<DownloadPlanItem> & { videos: DownloadPlanItem[]; expired: number } = { toAdd: [], videos: [], duplicates: 0, defaultFolder: 0, expired: 0 };
  for (const entry of downloads) {
    if (entry.video) {
      if (!entry.video.page) {
        plan.expired++;
        continue;
      }
      const key = pageKey(entry.video.page);
      // A download already on this phone is matched by its page alone (its saved choice isn't known); inside the file,
      // a video and its sound from one page are two downloads.
      const choice = `${key}\n${entry.video.kind}\n${entry.video.audio?.format ?? ''}\n${entry.video.audio?.mp3Bitrate ?? ''}`;
      if (havePages.has(key) || fileVideos.has(choice)) {
        plan.duplicates++;
        continue;
      }
      fileVideos.add(choice);
      const r = await resolveFolder(entry.folder, folderExists);
      if (r.fellBack) plan.defaultFolder++;
      plan.videos.push({ entry, folder: r.folder });
      continue;
    }
    const key = urlKey(entry.url);
    if (have.has(key)) {
      plan.duplicates++;
      continue;
    }
    have.add(key);
    const r = await resolveFolder(entry.folder, folderExists);
    if (r.fellBack) plan.defaultFolder++;
    plan.toAdd.push({ entry, folder: r.folder });
  }
  return plan;
}

/**
 * The Video quality setting as a queue height. Restored videos keep the phone's own limit: a 360p setting must not
 * become 480p, and a 1440p or 2160p setting must not fall back to "best" (which stops at 1080p).
 */
export function restoreVideoQuality(setting: string | undefined): VideoQueueQuality {
  if (setting === 'best') return 'best';
  if (setting === '2160' || setting === '1440' || setting === '1080' || setting === '720' || setting === '480' || setting === '360') return `${setting}p`;
  // "Ask for quality" has nobody to ask in a background queue; 720p is what the Choose videos screen uses for it too.
  return '720p';
}

const MP3_RATES = new Set([320, 256, 192, 128, 96]);
/** The most entries one queue takes. */
const QUEUE_LIMIT = 500;

/** The site a page link belongs to: a queue stops reading the rest of its entries when one site rate-limits, so sites never share one. */
function siteOf(page: string): string {
  try {
    return new URL(page).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Groups video downloads that share one site, quality, sound choice and folder: a queue holds one of each. */
function videoGroups(items: readonly DownloadPlanItem[], defaultQuality: VideoQueueQuality): Pick<VideoQueueRequest, 'quality' | 'audio' | 'folder' | 'entries'>[] {
  const groups = new Map<string, Pick<VideoQueueRequest, 'quality' | 'audio' | 'folder' | 'entries'>>();
  items.forEach(({ entry, folder }, i) => {
    const v = entry.video as NonNullable<BackupDownload['video']>;
    const audio = v.kind === 'audio' && v.audio ? v.audio : null;
    // A photo's page link carries its place in the post (`img_index`), so the queue saves that photo, not the first video.
    const quality: VideoQueueQuality = v.kind === 'photo' ? 'photo' : audio ? 'audio' : defaultQuality;
    // Only what the user chose goes in: the audio quality (not kept) stays the phone's own setting.
    const sound: Record<string, string> | null = audio
      ? { audioFormat: audio.format, ...(audio.format === 'mp3' ? { mp3Bitrate: audio.mp3Bitrate && MP3_RATES.has(audio.mp3Bitrate) ? String(audio.mp3Bitrate) : 'variable' } : {}) }
      : null;
    const key = JSON.stringify([siteOf(v.page as string), quality, sound, folder]);
    let g = groups.get(key);
    if (!g) {
      g = { quality, ...(sound ? { audio: sound as unknown as VideoQueueRequest['audio'] } : {}), ...(folder ? { folder } : {}), entries: [] };
      groups.set(key, g);
    }
    g.entries.push({ id: `restore-${i}`, title: entry.name, url: v.page as string });
  });
  const out: ReturnType<typeof videoGroups> = [];
  for (const g of groups.values()) {
    for (let i = 0; i < g.entries.length; i += QUEUE_LIMIT) out.push({ ...g, entries: g.entries.slice(i, i + QUEUE_LIMIT) });
  }
  return out;
}

export interface RestoreResult {
  settingsApplied: boolean;
  prefsApplied: PrefKey[];
  torrentsAdded: number;
  torrentsSkipped: number;
  torrentsFailed: number;
  downloadsAdded: number;
  downloadsSkipped: number;
  downloadsFailed: number;
  /** Video-site downloads handed to the queue: their pages are read and added afterwards, so each can still fail there. */
  downloadsQueued: number;
  /** Video-site downloads an old backup kept no page link for: their file links have expired, so they are skipped. */
  downloadsExpired: number;
  /** Debrid services that were connected on the old phone and are not here: the screen says "Sign in again to <service>". */
  debridSignIn: string[];
  /** Items that went to the default folder because the saved one is not on this phone. */
  defaultFolderCount: number;
  /** Engine ids added by this restore: what "Start all" resumes. */
  addedTorrentIds: string[];
  addedDownloadIds: string[];
  /** Restored video queues: they hold their downloads paused until "Start all" releases them. */
  addedQueueIds: string[];
  /** Type folders whose custom names weren't valid and reverted to default during restore. */
  resetSortFolders: SortCategoryId[];
}

/** Applies the chosen parts. Never throws: a failed item is counted, not raised. */
export async function restoreBackup(backup: Backup, parts: ReadonlySet<RestorePart>, deps: ImportDeps): Promise<RestoreResult> {
  const result: RestoreResult = {
    settingsApplied: false,
    prefsApplied: [],
    torrentsAdded: 0,
    torrentsSkipped: 0,
    torrentsFailed: 0,
    downloadsAdded: 0,
    downloadsSkipped: 0,
    downloadsFailed: 0,
    downloadsQueued: 0,
    downloadsExpired: 0,
    debridSignIn: [],
    defaultFolderCount: 0,
    addedTorrentIds: [],
    addedDownloadIds: [],
    addedQueueIds: [],
    resetSortFolders: [],
  };

  if (parts.has('settings') && backup.settings) {
    try {
      deps.applySettings(mergeDeviceBound(backup.settings, deps.currentSettings));
      result.settingsApplied = true;
      result.resetSortFolders = backup.resetSortFolders ? [...backup.resetSortFolders] : [];
    } catch {
      // settings stay as they were
    }
  }
  for (const part of ['settings', 'search', 'feeds', 'schedule', 'assistant'] as const) {
    if (!parts.has(part)) continue;
    for (const key of PART_PREFS[part]) {
      const value = backup.prefs[key];
      if (value === undefined) continue;
      try {
        deps.applyPref(key, value);
        result.prefsApplied.push(key);
      } catch {
        // that pref stays as it was
      }
    }
  }
  if (deps.syncNative && (parts.has('schedule') || parts.has('feeds'))) {
    try {
      await deps.syncNative();
    } catch {
      // the next change or app start pushes it
    }
  }

  if (parts.has('stats') && backup.stats && deps.applyStats) {
    try {
      await deps.applyStats(backup.stats);
    } catch {
      // stats stay as they were
    }
  }

  if (parts.has('torrents')) {
    const plan = await planTorrents(backup.torrents, deps.existingHashes, deps.folderExists);
    result.torrentsSkipped = plan.duplicates;
    result.defaultFolderCount += plan.defaultFolder;
    for (const { entry, folder } of plan.toAdd) {
      const options: AddTorrentOptions = { paused: true, outputFolder: folder, onlyFiles: entry.onlyFiles };
      let res: EngineResult<{ id: string; infoHash: string }>;
      try {
        res = await deps.engine.addTorrent(entry.magnet, options);
      } catch {
        result.torrentsFailed++;
        continue;
      }
      if (res.ok) {
        result.torrentsAdded++;
        result.addedTorrentIds.push(res.id);
        // Files may already be at the saved folder: let the engine check them. Best effort.
        try {
          await deps.engine.recheck(res.id);
        } catch {
          // fine: it stays paused either way
        }
      } else if (res.code === 'DUPLICATE') {
        result.torrentsSkipped++;
      } else {
        result.torrentsFailed++;
      }
    }
  }

  if (parts.has('downloads')) {
    const plan = await planDownloads(backup.downloads, deps.existingUrls, deps.existingPageUrls ?? [], deps.folderExists);
    result.downloadsSkipped = plan.duplicates;
    result.downloadsExpired = plan.expired;
    result.defaultFolderCount += plan.defaultFolder;
    for (const { entry, folder } of plan.toAdd) {
      const options: DownloadOptions = { name: entry.name || null, folder, paused: true };
      try {
        const res = await deps.engine.addDownload(entry.url, options);
        if (res.ok) {
          result.downloadsAdded++;
          result.addedDownloadIds.push(res.id);
        } else if (res.code === 'DUPLICATE') {
          result.downloadsSkipped++;
        } else {
          result.downloadsFailed++;
        }
      } catch {
        result.downloadsFailed++;
      }
    }
    // Video-site downloads go through the same queue the Choose videos screen uses, so each page is read again.
    if (plan.videos.length > 0) {
      const start = deps.engine.videoQueueStart?.bind(deps.engine);
      const groups = videoGroups(plan.videos, deps.defaultVideoQuality?.() ?? 'best');
      for (const g of groups) {
        let ok = false;
        try {
          const res = start ? await start({ title: backupCopy.restoredQueueTitle, pageUrl: g.entries[0].url, signIn: 'auto', paused: true, ...g }) : null;
          ok = !!res && res.ok;
          if (res && res.ok) result.addedQueueIds.push(res.id);
        } catch {
          ok = false;
        }
        if (ok) result.downloadsQueued += g.entries.length;
        else result.downloadsFailed += g.entries.length;
      }
    }
  }

  if (parts.has('settings') && backup.debridServices?.length && deps.connectedDebrid) {
    let here: readonly string[] = [];
    try {
      here = await deps.connectedDebrid();
    } catch {
      here = [];
    }
    result.debridSignIn = backup.debridServices.filter((s) => !here.includes(s));
  }
  return result;
}

/** Resumes exactly what a restore added. Returns how many started. */
export async function startAdded(
  result: Pick<RestoreResult, 'addedTorrentIds' | 'addedDownloadIds' | 'addedQueueIds'>,
  engine: Pick<ImportEngine, 'resume' | 'resumeDownload' | 'videoQueueStartAll'>,
): Promise<number> {
  let started = 0;
  for (const id of result.addedTorrentIds) {
    try {
      const r = await engine.resume(id);
      if (r.ok) started++;
    } catch {
      // skip
    }
  }
  for (const id of result.addedDownloadIds) {
    try {
      const r = await engine.resumeDownload(id);
      if (r.ok) started++;
    } catch {
      // skip
    }
  }
  // A held queue is released even when it hasn't added anything yet: it adds the rest unpaused from then on.
  for (const id of result.addedQueueIds) {
    try {
      const r = await engine.videoQueueStartAll?.(id);
      if (r?.ok) started += r.started;
    } catch {
      // skip
    }
  }
  return started;
}
