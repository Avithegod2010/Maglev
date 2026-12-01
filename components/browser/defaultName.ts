// Default filename helpers for browser downloads and streams. Pure TypeScript so plain Node tests can import it.

const URL_SCHEME = /^(?:https?|about|blob|data|file):/i;
const BARE_URL_WITH_PATH = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*$/i;

const GENERIC_STEMS = new Set([
  'index', 'master', 'playlist', 'manifest', 'stream', 'video', 'audio', 'media', 'download',
  'file', 'clip', 'movie', 'preview', 'thumb', 'thumbnail', 'image', 'img', 'photo', 'picture',
  'wallpaper', 'untitled', 'output', 'play', 'playback', 'source', 'asset', 'content', 'segment',
  'chunk', 'hls', 'dash', 'mpd', 'm3u8', 'v', 'a',
]);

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

function splitExtension(name: string): { stem: string; ext: string } {
  const i = name.lastIndexOf('.');
  if (i <= 0 || name.length - i > 9 || /\s/.test(name.slice(i))) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext: name.slice(i) };
}

function cleanFileSegment(raw: string): string {
  return raw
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
  return cleanFileSegment(trimmed);
}

/**
 * True when a filename is generic or opaque (hashes, UUIDs, pure timestamps/numbers) rather than a meaningful
 * human title like `Big_Buck_Bunny_360_10s_1MB.mp4` or `ubuntu-24.04.iso`.
 */
export function isOpaqueFileName(name?: string | null): boolean {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return true;
  const stem = splitExtension(trimmed).stem.trim().toLowerCase();
  if (!stem) return true;
  if (GENERIC_STEMS.has(stem)) return true;
  if (/^\d+$/.test(stem) || /^\d{3,4}p$/.test(stem) || /^\d+x\d+$/.test(stem) || /^[\d_-]+$/.test(stem)) return true;
  if (UUID_RE.test(stem)) return true;
  if (/^[0-9a-f]{12,}$/.test(stem) || /^[0-9a-f_-]{16,}$/.test(stem)) return true;
  if (stem.length >= 16 && !/[\s._-]/.test(stem)) {
    const digits = (stem.match(/\d/g) ?? []).length;
    const letters = (stem.match(/[a-z]/g) ?? []).length;
    if (digits >= 4 && letters >= 4) return true;
  }
  return false;
}

/**
 * Default display name for an HLS/DASH stream: the item's captured page title first, then the current webpage
 * title, then stream metadata title (`res.title`), and finally the manifest filename stem.
 */
export function preferredStreamName(args: {
  pageTitle?: string | null;
  itemPageTitle?: string | null;
  probeTitle?: string | null;
  itemName?: string | null;
  pageUrl?: string | null;
}): string {
  const fromItemPage = usablePageTitle(args.itemPageTitle, args.pageUrl);
  if (fromItemPage) return fromItemPage;
  const fromPage = usablePageTitle(args.pageTitle, args.pageUrl);
  if (fromPage) return fromPage;
  const fromProbe = usablePageTitle(args.probeTitle, args.pageUrl);
  if (fromProbe) return fromProbe;
  const rawItem = (args.itemName ?? '').trim().replace(/\.(?:m3u8|mpd)$/i, '');
  return cleanFileSegment(rawItem);
}

/**
 * Default filename for a direct browser file download: keeps meaningful names intact, and replaces empty, generic,
 * or opaque names with `${pageTitle}${ext}` when a usable webpage title is available.
 */
export function preferredFoundFileName(args: {
  pageTitle?: string | null;
  probeName?: string | null;
  itemName?: string | null;
  pageUrl?: string | null;
}): string {
  const rawName = (args.probeName || args.itemName || '').trim();
  const { ext } = splitExtension(rawName);
  const title = usablePageTitle(args.pageTitle, args.pageUrl);
  if (title && (!rawName || isOpaqueFileName(rawName))) {
    return `${title}${ext}`;
  }
  return rawName;
}
