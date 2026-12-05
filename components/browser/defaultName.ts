// Default filename helpers for browser downloads and streams. Pure TypeScript so plain Node tests can import it.

const URL_SCHEME = /^(?:https?|about|blob|data|file):/i;
const BARE_URL_WITH_PATH = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*$/i;

// Names a server or page uses when it has no real name. Anything else is the file's own name and is kept.
const PLACEHOLDER_STEMS = new Set(['download', 'file', 'untitled', 'index']);

// Titles that describe the page's state or are too generic to name a file. A bot-check page or a tab that has not
// finished loading reports these instead of its real title.
const JUNK_TITLE_START = /^(?:just a moment|attention required|checking your browser|one moment|please wait)/i;
const JUNK_TITLE_WORDS = new Set(['home', 'download', 'downloads', 'untitled', 'loading', 'redirecting']);

// Extensions that name the server script that made the page, not the file's type.
const SCRIPT_EXTS = new Set(['php', 'aspx', 'asp', 'jsp', 'cgi']);

const MIME_EXTS: Record<string, string> = {
  'application/pdf': '.pdf', 'application/zip': '.zip', 'application/x-7z-compressed': '.7z',
  'application/vnd.android.package-archive': '.apk', 'application/x-iso9660-image': '.iso',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/x-matroska': '.mkv', 'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a', 'audio/ogg': '.ogg', 'image/jpeg': '.jpg', 'image/png': '.png',
  'image/webp': '.webp', 'image/gif': '.gif', 'text/plain': '.txt', 'text/csv': '.csv',
  'video/mp2t': '.ts', 'video/quicktime': '.mov', 'video/x-flv': '.flv', 'video/3gpp': '.3gp',
  'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav',
  'audio/flac': '.flac', 'audio/x-flac': '.flac', 'audio/opus': '.opus', 'image/avif': '.avif',
};

/** The extension (with its dot) for a `Content-Type`, or '' when it is unknown or generic. */
function mimeExt(mime?: string | null): string {
  return MIME_EXTS[(mime ?? '').split(';')[0].trim().toLowerCase()] ?? '';
}

/**
 * Whether a download is a video playlist rather than a file: by the type the server sent, or by `.m3u8` / `.mpd` at the
 * end of the link's path. A playlist is saved through the stream sheet, since saved as a file it is only text.
 */
export function playlistKind(mime?: string | null, url?: string | null): 'hls' | 'dash' | null {
  const m = (mime ?? '').split(';')[0].trim().toLowerCase();
  if (m === 'application/dash+xml') return 'dash';
  if (m === 'application/vnd.apple.mpegurl' || m === 'application/x-mpegurl' || m === 'audio/mpegurl' || m === 'audio/x-mpegurl') return 'hls';
  const path = (url ?? '').split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.endsWith('.mpd')) return 'dash';
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function stripUrlForCompare(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split(/[?#]/)[0]
    .replace(/\/+$/, '')
    .toLowerCase();
}

function hostOf(url?: string | null): string {
  const m = /^https?:\/\/([^/?#:]+)/i.exec((url ?? '').trim());
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

/** True when both addresses name the same page, ignoring scheme, `www.`, query, fragment and a trailing slash. */
export function isSameUrl(a?: string | null, b?: string | null): boolean {
  const x = stripUrlForCompare(a ?? '');
  return x !== '' && x === stripUrlForCompare(b ?? '');
}

function splitExtension(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf('.');
  if (i <= 0 || name.length - i > 9 || /\s/.test(name.slice(i))) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext: name.slice(i) };
}

function cleanFileSegment(raw: string): string {
  return raw
    // A site tail such as "Title | Site" reads as "Title - Site", not "Title _ Site".
    .replace(/\s+\|\s+/g, ' - ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_')
    .replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
    .replace(/ {2,}/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
}

/**
 * Returns a clean, filename-safe page title, or `''` if missing or just the raw URL that Android WebView emits
 * before a page finishes setting `<title>`.
 */
export function usablePageTitle(raw?: string | null, pageUrl?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (URL_SCHEME.test(trimmed)) return '';
  if (pageUrl) {
    const cleanRaw = stripUrlForCompare(trimmed);
    const cleanUrl = stripUrlForCompare(pageUrl);
    if (cleanRaw && cleanUrl && cleanRaw === cleanUrl) return '';
  }
  if (!/\s/.test(trimmed) && BARE_URL_WITH_PATH.test(trimmed)) return '';
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return '';
  if (JUNK_TITLE_START.test(trimmed)) return '';
  if (JUNK_TITLE_WORDS.has(trimmed.replace(/[\s.\u2026!]+$/, '').toLowerCase())) return '';
  const host = hostOf(pageUrl);
  if (host && [host, host.split('.').slice(0, -1).join('.')].includes(trimmed.toLowerCase().replace(/^www\./, ''))) return '';
  return cleanFileSegment(trimmed);
}

/**
 * True only when a filename is empty or clearly a placeholder: `download`, `file`, `untitled`, `index`, a UUID, a
 * long hash (20+ hex characters) or a tracking-pixel style `1x1` name. Dates, numbers and short codes are real names.
 */
export function isPlaceholderFileName(name?: string | null): boolean {
  const stem = splitExtension((name ?? '').trim()).stem.trim().toLowerCase();
  if (!stem) return true;
  return PLACEHOLDER_STEMS.has(stem) || UUID_RE.test(stem) || /^[0-9a-f]{20,}$/.test(stem) || /^\d+x\d+$/.test(stem);
}

/**
 * Default display name for an HLS/DASH stream: the page title captured with the stream, then the current tab's
 * title only while that tab still shows the stream's page, then the stream's own title, then the manifest name.
 */
export function preferredStreamName(args: {
  pageTitle?: string | null;
  pageUrl?: string | null;
  itemPageTitle?: string | null;
  itemPageUrl?: string | null;
  probeTitle?: string | null;
  itemName?: string | null;
}): string {
  const fromItemPage = usablePageTitle(args.itemPageTitle, args.itemPageUrl);
  if (fromItemPage) return fromItemPage;
  if (isSameUrl(args.pageUrl, args.itemPageUrl)) {
    const fromPage = usablePageTitle(args.pageTitle, args.pageUrl);
    if (fromPage) return fromPage;
  }
  const fromProbe = usablePageTitle(args.probeTitle, args.itemPageUrl);
  if (fromProbe) return fromProbe;
  const rawItem = (args.itemName ?? '').trim().replace(/\.(?:m3u8|mpd)$/i, '');
  return cleanFileSegment(rawItem);
}

/**
 * The tray name for a found stream. A playlist's own name (`master.m3u8`) is kept. One found by its type has an
 * address that names nothing (`deeznuts.txt`, `v1.<token>`), so it is named after the page it plays on, or the
 * page's site when the title is unusable.
 */
export function foundStreamItemName(item: { stream?: string | null; name: string; pageTitle?: string | null; pageUrl?: string | null }): string {
  if (!item.stream || /\.(?:m3u8|mpd)$/i.test(item.name)) return item.name;
  return usablePageTitle(item.pageTitle, item.pageUrl) || hostOf(item.pageUrl) || item.name;
}

/**
 * Default filename for a direct browser file download. The file's own name is kept unless it is empty or a
 * placeholder and `pageTitle` (passed only when the file is the page's own resource) is usable. The title takes the
 * file's extension, or one from `mime` when the name has none. Script extensions (`.php`) and numeric ones (`.5`)
 * are not carried over.
 */
export function preferredFoundFileName(args: {
  pageTitle?: string | null;
  probeName?: string | null;
  itemName?: string | null;
  pageUrl?: string | null;
  mime?: string | null;
}): string {
  const rawName = (args.probeName || args.itemName || '').trim();
  if (rawName && !isPlaceholderFileName(rawName)) {
    if (splitExtension(rawName).ext) return rawName;
    // A bare name (a signed link has none of its own): the page's own name for it, else the type's extension.
    const item = (args.itemName ?? '').trim();
    if (item && item !== rawName && splitExtension(item).ext && !isPlaceholderFileName(item)) return item;
    // Servers send text/plain for files they don't know; a bare name keeps no extension then, so the engine reads the
    // finished file's first bytes for the real type instead.
    if (/^\s*text\//i.test(args.mime ?? '')) return rawName;
    return `${rawName}${mimeExt(args.mime)}`;
  }
  let title = usablePageTitle(args.pageTitle, args.pageUrl);
  if (!title) return rawName;
  let ext = splitExtension(rawName).ext;
  if (/^\.\d+$/.test(ext)) ext = '';
  if (SCRIPT_EXTS.has(ext.slice(1).toLowerCase())) ext = '';
  if (!ext) ext = mimeExt(args.mime);
  if (ext && title.toLowerCase().endsWith(ext.toLowerCase())) title = title.slice(0, -ext.length).trim();
  return title ? `${title}${ext}` : rawName;
}
