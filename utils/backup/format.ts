/**
 * Backup file format: one JSON file with a `format` tag and a version. Pure TypeScript, no React or expo imports,
 * so node tests run it directly.
 */
import type { MaglevSettings } from '../../modules/maglev-engine/src/MaglevSettings.types.ts';
import type { StatsSection } from '../stats/store.ts';

export const BACKUP_FORMAT = 'maglev-backup';
/**
 * 2 adds video-site downloads (page link plus choices), the debrid services that were connected, and the update,
 * ad list, link download, stats, clipboard, Transfers, OpenSubtitles and Watch prefs. A version 1 file still restores:
 * every new field is optional.
 */
export const BACKUP_VERSION = 2;
export const BACKUP_EXTENSION = '.maglev-backup.json';

/** The kv keys a backup carries, and which restore part each belongs to. */
export const PREF_KEYS = {
  search: 'maglev.search.prefs.v2',
  feeds: 'maglev.feeds.list.v1',
  feedAutomation: 'maglev.feeds.automation.v1',
  schedule: 'maglev.schedule.v1',
  tabs: 'maglev.tabs.prefs.v1',
  browser: 'maglev.browser.prefs.v1',
  // Bookmarks are the user's own choices, so they travel. Browsing history is never in a backup.
  bookmarks: 'maglev.browser.bookmarks.v1',
  assistant: 'maglev.assistant.prefs.v1',
  // Only the choices inside these travel (export.ts picks them); progress, caches and update files stay on the phone.
  update: 'maglev.update.prefs.v1',
  lists: 'maglev.lists.prefs.v1',
  linkDownloads: 'maglev.linkDownloads.prefs.v1',
  statsPrefs: 'maglev.stats.prefs.v1',
  openSubtitles: 'opensubtitles.prefs',
  clipboard: 'maglev.clipboard.catch.v1',
  transfersSort: 'maglev.transfers.sort',
  transfersNameLines: 'maglev.transfers.nameLines.v1',
  // The Watch for a title list. The check record is left out so a restored watch checks afresh without re-alerting.
  watch: 'maglev.watch.v1',
} as const;
export type PrefKey = (typeof PREF_KEYS)[keyof typeof PREF_KEYS];
export const PREF_KEY_LIST: readonly PrefKey[] = Object.values(PREF_KEYS);

export type BackupPart = 'settings' | 'search' | 'feeds' | 'schedule' | 'assistant' | 'torrents' | 'downloads';
/** A part restore understands. `stats` is optional and not in BACKUP_PARTS: the Backup screen adds its own tick. */
export type RestorePart = BackupPart | 'stats';
export const BACKUP_PARTS: readonly BackupPart[] = ['settings', 'search', 'feeds', 'schedule', 'assistant', 'torrents', 'downloads'];

/** Which prefs belong to which part. `settings` also covers tab prefs, browser prefs and bookmarks. */
export const PART_PREFS: Record<Exclude<BackupPart, 'torrents' | 'downloads'>, readonly PrefKey[]> = {
  settings: [
    PREF_KEYS.tabs,
    PREF_KEYS.browser,
    PREF_KEYS.bookmarks,
    PREF_KEYS.update,
    PREF_KEYS.lists,
    PREF_KEYS.linkDownloads,
    PREF_KEYS.statsPrefs,
    PREF_KEYS.openSubtitles,
    PREF_KEYS.clipboard,
    PREF_KEYS.transfersSort,
    PREF_KEYS.transfersNameLines,
  ],
  search: [PREF_KEYS.search],
  feeds: [PREF_KEYS.feeds, PREF_KEYS.feedAutomation, PREF_KEYS.watch],
  schedule: [PREF_KEYS.schedule],
  assistant: [PREF_KEYS.assistant],
};

export interface BackupTorrent {
  magnet: string;
  /** 40-char lowercase hex. */
  infoHash: string;
  name: string;
  /** Absolute path the files were saved to on the phone that made the backup, or null. */
  folder: string | null;
  /** Included file indices, or null when every file is included. */
  onlyFiles: number[] | null;
  paused: boolean;
  state: string;
  addedAt: number;
}

/** What a video-site download needs to be read again. The signed file address is useless after a day, so the page link is kept. */
export interface BackupVideo {
  /** The video-site page the download was read from, or null for an older item that never kept it. */
  page: string | null;
  /** `audio` when the download saves the sound only; `photo` for one photo of a post (the page link carries its place). An older file has neither. */
  kind: 'video' | 'audio' | 'photo';
  /** Audio only: the format the user picked, and the MP3 bitrate (0 or absent is variable). */
  audio?: { format: 'm4a' | 'mp3' | 'opus'; mp3Bitrate?: number };
}

export interface BackupDownload {
  url: string;
  /** Set for a download that came from a video site or a saved stream. Absent for a plain file link. */
  video?: BackupVideo;
  name: string;
  folder: string | null;
  paused: boolean;
  state: string;
  addedAt: number;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  v: number;
  app: string;
  created: number;
  settings: MaglevSettings | null;
  prefs: Partial<Record<PrefKey, unknown>>;
  torrents: BackupTorrent[];
  downloads: BackupDownload[];
  /** Debrid services that were connected, by id. Names only: a key never travels, so restore asks to sign in again. */
  debridServices?: string[];
  /** Local stats. Present only when the user ticked it at backup time. */
  stats?: StatsSection;
  /** Runtime parse note when custom type-folder names failed validation and reverted to defaults. Never exported. */
  resetSortFolders?: import('../../modules/maglev-engine/src/MaglevSettings.types.ts').SortCategoryId[];
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ---- Secrets -------------------------------------------------------------------------------

/** A field with a name like this is dropped at any depth. */
const SECRET_NAME = /(api[-_]?key|apikey|token|secret|passw(or)?d|authorization|cookie|credential|keyref)/i;
/** Query parameters with a name like this are removed from a URL. */
const SECRET_PARAM = /^(auth|sig|pid|pass|key)$|(key|token|secret|passw(or)?d|passkey|torrent[-_]?pass|signature)$/i;

export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

/**
 * True for a field that holds a secret: the name looks like one and the value can carry one. A boolean or a number
 * is a preference even when its name contains "cookie" or "token" (`blockThirdPartyCookies`), and dropping it
 * would reset the choice on restore.
 */
export function isSecretField(name: string, value: unknown): boolean {
  return isSecretName(name) && typeof value !== 'boolean' && typeof value !== 'number' && value != null;
}

/** Removes a user name, a password and secret-looking query parameters from a URL. Not a URL: returned as is. */
export function scrubUrl(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(url.trim());
  if (!m) return url;
  const host = m[2].includes('@') ? m[2].slice(m[2].lastIndexOf('@') + 1) : m[2];
  let query = '';
  if (m[4]) {
    const kept = m[4]
      .slice(1)
      .split('&')
      .filter((pair) => pair && !SECRET_PARAM.test(decodeSafe(pair.split('=')[0])));
    query = kept.length ? `?${kept.join('&')}` : '';
  }
  return `${m[1]}${host}${m[3]}${query}${m[5] ?? ''}`;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** A whole string that is one web address: feeds, sources and lists keep theirs under many field names. */
const LOOKS_LIKE_URL = /^https?:\/\/[^\s/?#]/i;

/** Deep copy without any field named like a secret. Any string that is a web address is scrubbed, whatever its field is called. */
export function scrubSecrets<T>(value: T, key = ''): T {
  if (Array.isArray(value)) return value.map((v) => scrubSecrets(v, key)) as unknown as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value)) {
      if (isSecretField(k, value[k])) continue;
      out[k] = scrubSecrets(value[k], k);
    }
    return out as T;
  }
  if (typeof value === 'string' && (/^url$/i.test(key) || (LOOKS_LIKE_URL.test(value.trim()) && !/\s/.test(value.trim())))) return scrubUrl(value) as unknown as T;
  return value;
}

// ---- Device-bound settings -----------------------------------------------------------------

/**
 * Values that only make sense on the phone that wrote them. They are removed on export, and on import the
 * current phone's values win. Also drops the proxy login.
 */
export function stripDeviceBound(settings: MaglevSettings): MaglevSettings {
  const s = JSON.parse(JSON.stringify(settings)) as MaglevSettings;
  s.downloadFolder = null;
  const storage = s.storage as unknown as Record<string, unknown>;
  delete storage.customSafUri;
  delete storage.customSafPath;
  const net = s.network as unknown as Record<string, unknown>;
  delete net.ipFilterPath;
  delete net.currentSsid;
  delete net.mappedPort;
  const proxy = net.proxy as Record<string, unknown> | undefined;
  if (proxy) {
    delete proxy.username;
    delete proxy.password;
  }
  return s;
}

/** The imported settings with the current phone's device-bound values put back. */
export function mergeDeviceBound(imported: MaglevSettings, current: MaglevSettings): MaglevSettings {
  const out = JSON.parse(JSON.stringify(imported)) as MaglevSettings;
  out.downloadFolder = current.downloadFolder;
  const o = out as unknown as Record<string, Record<string, unknown>>;
  const c = current as unknown as Record<string, Record<string, unknown>>;
  for (const k of ['customSafUri', 'customSafPath']) {
    if (c.storage[k] === undefined) delete o.storage[k];
    else o.storage[k] = c.storage[k];
  }
  for (const k of ['ipFilterPath', 'currentSsid', 'mappedPort', 'ipFilterEnabled', 'ipFilterRulesCount', 'networkType', 'portForwardingStatus']) {
    if (c.network[k] === undefined) delete o.network[k];
    else o.network[k] = c.network[k];
  }
  const proxy = o.network.proxy as Record<string, unknown>;
  const curProxy = (c.network.proxy ?? {}) as Record<string, unknown>;
  for (const k of ['username', 'password']) {
    if (curProxy[k] === undefined) delete proxy[k];
    else proxy[k] = curProxy[k];
  }
  for (const k of ['isCharging', 'batteryPercentage']) o.power[k] = c.power[k];
  out.onboarded = current.onboarded;
  return out;
}

// ---- Magnet --------------------------------------------------------------------------------

/** `magnet:?xt=urn:btih:<hash>&dn=<name>&tr=<tracker>...`. */
export function buildMagnet(infoHash: string, name: string, trackers: readonly string[]): string {
  let uri = `magnet:?xt=urn:btih:${infoHash.toLowerCase()}`;
  if (name) uri += `&dn=${encodeURIComponent(name)}`;
  const seen = new Set<string>();
  for (const t of trackers) {
    if (!t || seen.has(t)) continue;
    seen.add(t);
    uri += `&tr=${encodeURIComponent(t)}`;
  }
  return uri;
}

// ---- Preview -------------------------------------------------------------------------------

export interface BackupPreview {
  torrents: number;
  downloads: number;
  hasSettings: boolean;
  searchSources: number;
  feeds: number;
  hasSchedule: boolean;
  hasAssistant: boolean;
  bookmarks?: number;
  created: number;
}

export function previewCounts(b: Backup): BackupPreview {
  const search = b.prefs[PREF_KEYS.search];
  let sources = 0;
  if (isPlainObject(search)) {
    const enabled = Array.isArray(search.enabled) ? search.enabled.length : 0;
    const own = Array.isArray(search.torznab) ? search.torznab.length : 0;
    // A custom source is also listed in `enabled` as `torznab:<id>` when it is on; count each source once.
    const ids = new Set<string>(Array.isArray(search.enabled) ? search.enabled.filter((x): x is string => typeof x === 'string') : []);
    if (Array.isArray(search.torznab)) {
      for (const t of search.torznab) if (isPlainObject(t) && typeof t.id === 'string') ids.add(`torznab:${t.id}`);
    }
    sources = ids.size || enabled + own;
  }
  const feeds = b.prefs[PREF_KEYS.feeds];
  const marks = b.prefs[PREF_KEYS.bookmarks];
  return {
    torrents: b.torrents.length,
    downloads: b.downloads.length,
    hasSettings: b.settings !== null,
    searchSources: sources,
    feeds: Array.isArray(feeds) ? feeds.length : 0,
    hasSchedule: b.prefs[PREF_KEYS.schedule] !== undefined,
    hasAssistant: b.prefs[PREF_KEYS.assistant] !== undefined,
    bookmarks: Array.isArray(marks) ? marks.length : 0,
    created: b.created,
  };
}

/** "This backup has 12 torrents, 3 downloads, your settings and 28 search sources." */
export function previewSentence(p: BackupPreview): string {
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  if (p.torrents) parts.push(n(p.torrents, 'torrent', 'torrents'));
  if (p.downloads) parts.push(n(p.downloads, 'download', 'downloads'));
  if (p.hasSettings) parts.push('your settings');
  if (p.searchSources) parts.push(n(p.searchSources, 'search source', 'search sources'));
  if (p.feeds) parts.push(n(p.feeds, 'feed', 'feeds'));
  if (p.bookmarks) parts.push(n(p.bookmarks, 'bookmark', 'bookmarks'));
  if (parts.length === 0) return 'This backup is empty.';
  const last = parts.pop() as string;
  return `This backup has ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}


// ---- Storage keys ---------------------------------------------------------------------------

/** The engine settings store: its whole content is the backup's `settings`. */
export const SETTINGS_STORE_KEY = 'maglev_settings';

/**
 * Stored keys a backup deliberately leaves out, and why. scripts/test-backup.js fails when a key in the code is in
 * neither this list nor PREF_KEYS, so a new setting cannot be forgotten.
 */
export const NEVER_BACK_UP: Readonly<Record<string, string>> = {
  'assistant.chat.v1': 'past chats',
  'maglev.assistant.models.v1': 'cache',
  'maglev.backup.includeStats.v1': 'the Backup screen own tick',
  'maglev.backup.lastAt.v1': 'when this phone last saved a backup',
  'maglev.boost.introSeen.v1': 'one-time sheet flag',
  'maglev.browser.popupLog.v1': 'log of blocked popups',
  'maglev.browser.privateHosts.v1': 'private browsing',
  'maglev.browser.privateSiteChoices.v1': 'private browsing, one session',
  'maglev.clipboard.dismissed.v1': 'last copied text',
  'maglev.crashLog.v1': 'crash log',
  'maglev.defaults.wifiOnly.v1': 'one-time migration flag',
  'maglev.feeds.lastids.v1': 'feed check state',
  'maglev.feeds.seen.v1': 'feed check state',
  'maglev.filters.ubo.v1': 'downloaded list catalog cache',
  'maglev.search.recents.v1': 'past searches',
  'maglev.settings.moreHintSeen.v2': 'one-time hint flag',
  'maglev.star.prefs.v1': 'prompt state',
  'maglev.stats.baseline.v1': 'counter baseline for this phone',
  'maglev.stats.origins.v1': 'cache',
  'maglev.stats.ticket.v1': 'which lines the year ticket shows; picked again at each share',
  'maglev.tabs.browserShown.v1': 'one-time migration flag',
  'maglev.tips.last.v1': 'tip state',
  'maglev.transfers.cache.v1': 'cache of the Transfers list',
  'highlights.lastSeenVersion': 'what this phone has shown',
  'subtitles.targets': 'tied to files on this phone',
  'subtitles.requests': 'tied to files on this phone',
  'subtitles.autoBaseline': 'tied to this phone',
  'subtitles.state': 'tied to files on this phone',
  'assistant.openrouter.pkce': 'sign-in secret',
  'opensubtitles.apiKey': 'secret',
  'opensubtitles.token': 'secret',
};
