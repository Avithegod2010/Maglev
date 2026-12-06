/**
 * Reads a backup file: validates the shape and version, then runs every part through the same
 * normalisers the app uses for its own stored data. Pure TypeScript.
 */
import { migrateSettings } from '../../modules/maglev-engine/src/MaglevSettingsStore.ts';
import { sanitizeSortByType } from '../../modules/maglev-engine/src/sortFolders.ts';
import { parseStatsSection } from '../stats/backup.ts';
import { normalizeInfoHash } from '../../modules/maglev-engine/src/magnet.ts';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  PREF_KEY_LIST,
  buildMagnet,
  isPlainObject,
  scrubSecrets,
  stripDeviceBound,
  type Backup,
  type BackupDownload,
  type BackupTorrent,
  type BackupVideo,
} from './format.ts';

const MESSAGES = {
  notBackup: "That isn't a Maglev backup.",
  tooNew: 'This backup is from a newer Maglev. Update the app and try again.',
} as const;

export type ParseResult = { ok: true; backup: Backup } | { ok: false; reason: 'not_backup' | 'too_new'; message: string };

const fail = (reason: 'not_backup' | 'too_new'): ParseResult => ({
  ok: false,
  reason,
  message: reason === 'too_new' ? MESSAGES.tooNew : MESSAGES.notBackup,
});

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

function folderOf(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

function indicesOf(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.filter((i): i is number => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
  return out.length ? out : null;
}

function normalizeTorrent(raw: unknown): BackupTorrent | null {
  if (!isPlainObject(raw)) return null;
  const hash = normalizeInfoHash(str(raw.infoHash));
  if (!hash) return null;
  const name = str(raw.name);
  const trackers: string[] = [];
  // Trackers are read from the stored magnet, so the two can never disagree.
  const magnetIn = str(raw.magnet);
  if (magnetIn) {
    for (const pair of magnetIn.slice(magnetIn.indexOf('?') + 1).split('&')) {
      if (pair.toLowerCase().startsWith('tr=')) {
        try {
          trackers.push(decodeURIComponent(pair.slice(3).replace(/\+/g, ' ')));
        } catch {
          // skip a broken tracker
        }
      }
    }
  }
  return {
    magnet: buildMagnet(hash, name, trackers),
    infoHash: hash,
    name,
    folder: folderOf(raw.folder),
    onlyFiles: indicesOf(raw.onlyFiles),
    paused: raw.paused === true,
    state: str(raw.state),
    addedAt: num(raw.addedAt),
  };
}

const WEB = /^https?:\/\/[^\s/]+/i;

/** The video-site part of a download, or undefined for a plain link (and for any version 1 file). */
function normalizeVideo(raw: unknown): BackupVideo | undefined {
  if (!isPlainObject(raw)) return undefined;
  const page = typeof raw.page === 'string' && WEB.test(raw.page.trim()) ? raw.page.trim() : null;
  const a = isPlainObject(raw.audio) ? raw.audio : null;
  const format = a && (a.format === 'm4a' || a.format === 'mp3' || a.format === 'opus') ? a.format : null;
  const wantsAudio = raw.kind === 'audio' && format !== null;
  const rate = a ? num(a.mp3Bitrate) : 0;
  return {
    page,
    kind: raw.kind === 'photo' ? 'photo' : wantsAudio ? 'audio' : 'video',
    ...(wantsAudio ? { audio: { format, ...(format === 'mp3' ? { mp3Bitrate: rate } : {}) } } : {}),
  };
}

function normalizeDownload(raw: unknown): BackupDownload | null {
  if (!isPlainObject(raw)) return null;
  const url = str(raw.url).trim();
  if (!WEB.test(url)) return null;
  const video = normalizeVideo(raw.video);
  return {
    url,
    ...(video ? { video } : {}),
    name: str(raw.name),
    folder: folderOf(raw.folder),
    paused: raw.paused === true,
    state: str(raw.state),
    addedAt: num(raw.addedAt),
  };
}

/** Parses the text of a backup file. Never throws. */
export function parseBackup(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('not_backup');
  }
  return migrateBackup(raw);
}

/** Upgrades a parsed backup of any supported version to the current shape. */
function migrateBackup(raw: unknown): ParseResult {
  if (!isPlainObject(raw) || raw.format !== BACKUP_FORMAT) return fail('not_backup');
  const v = raw.v;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return fail('not_backup');
  if (v > BACKUP_VERSION) return fail('too_new');

  // v1 files lack the video-site, debrid and extra pref fields; all are optional, so they read as empty. Later
  // versions add a step here, oldest first.
  const prefsIn = isPlainObject(raw.prefs) ? raw.prefs : {};
  const prefs: Backup['prefs'] = {};
  for (const key of PREF_KEY_LIST) {
    const value = prefsIn[key];
    if (value === undefined || value === null || typeof value !== 'object') continue;
    prefs[key] = scrubSecrets(value);
  }
  const settings = isPlainObject(raw.settings) ? stripDeviceBound(migrateSettings(scrubSecrets(raw.settings))) : null;
  let resetSortFolders: Backup['resetSortFolders'];
  if (
    isPlainObject(raw.settings) &&
    isPlainObject(raw.settings.storage) &&
    raw.settings.storage.sortByType !== undefined
  ) {
    const res = sanitizeSortByType(raw.settings.storage.sortByType);
    if (res.resetCategories.length > 0) resetSortFolders = res.resetCategories;
  }

  const seenHashes = new Set<string>();
  const torrents: BackupTorrent[] = [];
  for (const t of Array.isArray(raw.torrents) ? raw.torrents : []) {
    const n = normalizeTorrent(t);
    if (n && !seenHashes.has(n.infoHash)) {
      seenHashes.add(n.infoHash);
      torrents.push(n);
    }
  }
  const seenUrls = new Set<string>();
  const downloads: BackupDownload[] = [];
  for (const d of Array.isArray(raw.downloads) ? raw.downloads : []) {
    const n = normalizeDownload(d);
    // A video and its sound saved from one page share a url: the saved choice tells them apart.
    const key = n ? `${n.url}\n${n.video?.kind ?? ''}\n${n.video?.audio?.format ?? ''}\n${n.video?.audio?.mp3Bitrate ?? ''}` : '';
    if (n && !seenUrls.has(key)) {
      seenUrls.add(key);
      downloads.push(n);
    }
  }

  const debridServices = Array.isArray(raw.debridServices)
    ? [...new Set(raw.debridServices.filter((x): x is string => typeof x === 'string' && /^[a-z]{3,20}$/.test(x)))]
    : [];

  const stats = parseStatsSection(raw.stats);
  return {
    ok: true,
    backup: {
      format: BACKUP_FORMAT,
      v: BACKUP_VERSION,
      app: str(raw.app),
      created: num(raw.created),
      settings,
      prefs,
      torrents,
      downloads,
      ...(debridServices.length ? { debridServices } : {}),
      ...(stats ? { stats } : {}),
      ...(resetSortFolders ? { resetSortFolders } : {}),
    },
  };
}
