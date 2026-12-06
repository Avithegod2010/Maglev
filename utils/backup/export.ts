/**
 * Builds the backup object from what the app already has. Pure: the engine and the stores are injected.
 */
import { SETTINGS_SCHEMA_VERSION, type MaglevSettings } from '../../modules/maglev-engine/src/MaglevSettings.types.ts';
import type { StatsSection } from '../stats/store.ts';
import { isPhotoName } from '../videoSiteRefresh.ts';
import type { DownloadSnapshot, Snapshot } from '../../modules/maglev-engine/src/MaglevEngine.types.ts';
import {
  BACKUP_EXTENSION,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  PREF_KEY_LIST,
  PREF_KEYS,
  buildMagnet,
  isPlainObject,
  scrubSecrets,
  scrubUrl,
  stripDeviceBound,
  type Backup,
  type BackupDownload,
  type BackupTorrent,
  type BackupVideo,
  type PrefKey,
} from './format.ts';

export interface TorrentRestoreData {
  trackers: string[];
  files: { index: number; included: boolean }[];
}

export interface ExportDeps {
  appVersion: string;
  now: () => number;
  settings: MaglevSettings;
  /** The parsed kv value for a key, or undefined when nothing is stored. */
  readPref: (key: PrefKey) => unknown;
  torrents: Snapshot[];
  downloads: DownloadSnapshot[];
  /** Trackers and file selection for one torrent (from getDetail). Null when the engine can't say. */
  torrentData: (id: string) => Promise<TorrentRestoreData | null>;
  /** Stats rows, only when the user ticked "Include stats". Left out of the file otherwise. */
  stats?: StatsSection | null;
  /** Debrid services that have a key on this phone, by id. Never the key. */
  debridServices?: readonly string[];
}

/** The assistant prefs without anything that points at a key. The key itself lives in secure store and is never read. */
function assistantForExport(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const { keyRef: _keyRef, tokensUsed: _tokensUsed, ...rest } = raw as Record<string, unknown>;
  return rest;
}

/** Search prefs without per-site check state, recents and cookies' bookkeeping. */
function searchForExport(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const { clearances: _c, needsCheck: _n, recents: _r, fixHintDismissedAt: _f, ...rest } = raw as Record<string, unknown>;
  return rest;
}

const pickKeys = (raw: unknown, keys: readonly string[]): unknown => {
  if (!isPlainObject(raw)) return raw;
  const out: Record<string, unknown> = {};
  for (const k of keys) if (raw[k] !== undefined) out[k] = raw[k];
  return out;
};

/** Update prefs without the update file, the check history and the refused list: those belong to this phone. */
function updateForExport(raw: unknown): unknown {
  return pickKeys(raw, ['updateMode', 'updateAutoCheck', 'showHighlights', 'videoSitesAuto', 'videoSitesMobile']);
}

/** Watches without what they have already seen: a restored watch checks afresh and does not announce old results. */
function watchForExport(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.filter(isPlainObject).map((w) => ({ ...w, seen: [], lastCheckedAt: 0, lastNewAt: 0, lastNewName: '' }));
}

/** The stored string of the clipboard switch and the Transfers name lines is a bare "0" / "1" / number: wrap it so it is an object. */
function clipboardForExport(raw: unknown): unknown {
  return { on: raw !== 0 && raw !== false && raw !== '0' };
}
function nameLinesForExport(raw: unknown): unknown {
  return typeof raw === 'number' ? { lines: raw } : raw;
}

/** One pref the way it goes into the file. Keys not named here travel as stored. */
export function prefForExport(key: PrefKey, value: unknown): unknown {
  switch (key) {
    case PREF_KEYS.assistant:
      return assistantForExport(value);
    case PREF_KEYS.search:
      return searchForExport(value);
    case PREF_KEYS.update:
      return updateForExport(value);
    case PREF_KEYS.lists:
      return pickKeys(value, ['listsAutoCheck']);
    case PREF_KEYS.openSubtitles:
      return pickKeys(value, ['useForAuto']);
    case PREF_KEYS.watch:
      return watchForExport(value);
    case PREF_KEYS.clipboard:
      return clipboardForExport(value);
    case PREF_KEYS.transfersNameLines:
      return nameLinesForExport(value);
    default:
      return value;
  }
}

function torrentToBackup(s: Snapshot, data: TorrentRestoreData | null): BackupTorrent {
  const files = data?.files ?? [];
  const included = files.filter((f) => f.included).map((f) => f.index);
  const onlyFiles = files.length > 0 && included.length < files.length ? included.sort((a, b) => a - b) : null;
  return {
    magnet: buildMagnet(s.id, s.name, data?.trackers ?? []),
    infoHash: s.id.toLowerCase(),
    name: s.name,
    folder: s.outputFolder || null,
    onlyFiles,
    paused: s.pausedBy === 'user' || (s.state === 'PAUSED' && !s.pausedBy),
    state: s.state,
    addedAt: s.addedAt,
  };
}

/** A download read from a video site, or a saved stream: its file address is signed and dies, so only the page link can bring it back. */
function isVideoDownload(d: DownloadSnapshot): boolean {
  return d.fromRead === true || !!d.stream;
}

/** The format and bitrate the user picked for a sound-only download, or null for a video. */
function audioChoice(d: DownloadSnapshot): BackupVideo['audio'] | null {
  if (d.audioConvert) {
    const { format, kbps } = d.audioConvert;
    return format === 'mp3' ? { format, mp3Bitrate: kbps > 0 ? kbps : 0 } : { format };
  }
  if (d.extractAudio) return { format: 'm4a' };
  // A sound-only file that needed no conversion or extraction (plain AAC) carries no flag: its extension is the only trace.
  const ext = /\.([a-z0-9]{2,5})$/i.exec(d.name)?.[1]?.toLowerCase();
  if (ext === 'm4a' || ext === 'aac') return { format: 'm4a' };
  if (ext === 'mp3') return { format: 'mp3', mp3Bitrate: 0 };
  if (ext === 'opus' || ext === 'ogg') return { format: 'opus' };
  return null;
}

/** A link download that can be asked for again. Null for one that needs a new link, or has no http(s) address. */
export function downloadToBackup(d: DownloadSnapshot): BackupDownload | null {
  // A debrid link is private to the account and expires; the backup could only hold its host.
  if (d.secretLink || d.debridJobId) return null;
  const common = {
    name: d.name,
    folder: d.folder || null,
    // Same rule as a torrent: a pause a rule made (storage full, Wi-Fi only...) is not the user's choice.
    paused: d.pausedBy === 'user' || (d.state === 'paused' && !d.pausedBy),
    state: d.state,
    addedAt: d.addedAt,
  };
  if (isVideoDownload(d)) {
    // A stream saved from a browser page is one of possibly several on it; reading the page again would pick the first video, not this one.
    const page = d.fromRead === true && d.pageUrl && /^https?:\/\//i.test(d.pageUrl) ? scrubUrl(d.pageUrl) : null;
    // A photo is saved as a picture file, never a stream; without its kind restore would send the post to the video queue.
    const photo = !d.stream && isPhotoName(d.name);
    const audio = photo ? null : audioChoice(d);
    const video: BackupVideo = { page, kind: photo ? 'photo' : audio ? 'audio' : 'video', ...(audio ? { audio } : {}) };
    // Without a page link the entry is kept so restore can say how many could not come back.
    const shown = page ?? (/^https?:\/\//i.test(d.urlDisplay) ? scrubUrl(d.urlDisplay) : null);
    if (!shown) return null;
    return { url: shown, video, ...common };
  }
  // A plain link that stopped working has no page to read again.
  if (d.state === 'needs_link') return null;
  if (!/^https?:\/\//i.test(d.urlDisplay)) return null;
  return { url: scrubUrl(d.urlDisplay), ...common };
}

export async function buildBackup(deps: ExportDeps): Promise<Backup> {
  const prefs: Backup['prefs'] = {};
  for (const key of PREF_KEY_LIST) {
    let value = deps.readPref(key);
    if (value === undefined || value === null) continue;
    prefs[key] = scrubSecrets(prefForExport(key, value));
  }
  const torrents: BackupTorrent[] = [];
  for (const s of deps.torrents) {
    let data: TorrentRestoreData | null = null;
    try {
      data = await deps.torrentData(s.id);
    } catch {
      data = null;
    }
    torrents.push(torrentToBackup(s, data));
  }
  const downloads = deps.downloads.flatMap((d) => downloadToBackup(d) ?? []);
  return {
    format: BACKUP_FORMAT,
    v: BACKUP_VERSION,
    app: deps.appVersion,
    created: deps.now(),
    settings: scrubSecrets(stripDeviceBound(deps.settings)),
    prefs,
    torrents,
    downloads,
    ...(deps.debridServices && deps.debridServices.length ? { debridServices: [...deps.debridServices] } : {}),
    ...(deps.stats ? { stats: deps.stats } : {}),
  };
}

/** The file as it is written: settings in the store's own `{ version, settings }` envelope. */
export function serializeBackup(b: Backup): string {
  return JSON.stringify({ ...b, settings: b.settings ? { version: SETTINGS_SCHEMA_VERSION, settings: b.settings } : null }, null, 2);
}

export function backupFileName(now: number): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  return `maglev-${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}${BACKUP_EXTENSION}`;
}
