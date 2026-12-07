/**
 * Pure logic for the found-files tray: merge, count, filter, sort.
 * Items arrive in the order they were found, so a higher index is newer.
 */
import type { FoundItem, FoundKind } from '../../modules/maglev-engine/src/MaglevBrowser';
import { formatBytes } from '../../constants/format.ts';
import { hostOf } from '../../utils/browserUrl.ts';
import { foundStreamItemName, usablePageTitle } from './defaultName.ts';

export type FoundFilter = 'all' | FoundKind;

const FILTER_ORDER: readonly FoundFilter[] = ['all', 'video', 'audio', 'image', 'document', 'other'];
export const FILTER_LABEL: Record<FoundFilter, string> = {
  all: 'All',
  video: 'Video',
  audio: 'Audio',
  image: 'Image',
  document: 'Document',
  other: 'Other',
};

const MAX_FOUND = 500;
const INSTALLER_EXT = new Set(['apk', 'exe', 'msi', 'dmg', 'bat', 'cmd', 'scr']);

/** The most User-Agent candidates one item keeps. Matches the native side. */
export const MAX_USER_AGENTS = 3;

/** The newest list first (it already holds the older ones), then what we had; deduped and capped. */
export function mergeUserAgents(incoming: readonly string[] | undefined, previous: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const u of [...(incoming ?? []), ...(previous ?? [])]) {
    const t = typeof u === 'string' ? u.trim() : '';
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_USER_AGENTS);
}

/** Adds new items to the list (newest last), merging header fields on known ids, keeping the newest MAX_FOUND. */
export function mergeFound(existing: readonly FoundItem[], incoming: readonly FoundItem[]): FoundItem[] {
  const indexById = new Map<string, number>();
  existing.forEach((i, idx) => indexById.set(i.id, idx));
  const next = [...existing];
  for (const item of incoming) {
    const idx = indexById.get(item.id);
    if (idx !== undefined) {
      const prev = next[idx];
      const referer = prev.referer ?? item.referer;
      const userAgents = mergeUserAgents(item.userAgents, prev.userAgents);
      const userAgent = userAgents[0] ?? prev.userAgent ?? item.userAgent;
      const sameUas = (userAgents.length === 0 && !prev.userAgents) || (prev.userAgents?.length === userAgents.length && userAgents.every((u, k) => u === prev.userAgents![k]));
      // The native side turns an entry into a stream once a response proves it is a playlist; take its new type.
      const promote = !!item.stream && !prev.stream;
      if (promote || referer !== prev.referer || userAgent !== prev.userAgent || !sameUas) {
        const base = promote
          ? { ...prev, kind: item.kind, ext: item.ext, stream: item.stream, mime: item.mime ?? prev.mime, source: item.source, name: foundStreamItemName(item) }
          : prev;
        next[idx] = {
          ...base,
          ...(referer !== undefined ? { referer } : {}),
          ...(userAgent !== undefined ? { userAgent } : {}),
          ...(userAgents.length ? { userAgents } : {}),
        };
      }
      continue;
    }
    indexById.set(item.id, next.length);
    const name = foundStreamItemName(item);
    next.push(name === item.name ? item : { ...item, name });
  }
  return next.length > MAX_FOUND ? next.slice(next.length - MAX_FOUND) : next;
}

export function countByKind(items: readonly FoundItem[]): Record<FoundFilter, number> {
  const counts: Record<FoundFilter, number> = { all: items.length, video: 0, audio: 0, image: 0, document: 0, other: 0 };
  for (const i of items) counts[i.kind]++;
  return counts;
}

/** All, plus every kind that has at least one item. */
export function visibleFilters(counts: Record<FoundFilter, number>): FoundFilter[] {
  return FILTER_ORDER.filter((f) => f === 'all' || counts[f] > 0);
}

/** A filter with no items falls back to All. */
export function effectiveFilter(filter: FoundFilter, counts: Record<FoundFilter, number>): FoundFilter {
  return filter === 'all' || counts[filter] > 0 ? filter : 'all';
}

/** The chip a page opens on: Video when it has a video, otherwise All. */
export function defaultFilter(counts: Record<FoundFilter, number>): FoundFilter {
  return counts.video > 0 ? 'video' : 'all';
}

/** Identifies the page the list belongs to (the first item's document, #fragment ignored). '' for an empty list. */
export function pageKeyOf(items: readonly FoundItem[]): string {
  return items.length ? documentOf(items[0].pageUrl) : '';
}

/** The user's filter pick, kept only while the page is the one they picked it on. */
export function chosenFilter(choice: { key: string; filter: FoundFilter } | null, pageKey: string): FoundFilter | null {
  return choice && choice.key === pageKey ? choice.filter : null;
}

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu']);

/** The site's own host without subdomains ("video.example.co.uk" gives "example.co.uk"). A short heuristic, not a suffix list. */
function registrableHost(url: string): string {
  const host = hostOf(url);
  if (!host || /^[\d.]+$/.test(host) || host.startsWith('[')) return host;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const tld = labels[labels.length - 1];
  const keep = tld.length === 2 && SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/** The line that says where a file came from: the page title, else the site's host. Never the CDN host. */
export function sourceLabel(item: Pick<FoundItem, 'pageTitle' | 'pageUrl'>): string {
  return item.pageTitle?.trim() || registrableHost(item.pageUrl);
}

const SMALL_MEDIA_BYTES = 1024 * 1024;
const SMALL_IMAGE_BYTES = 50 * 1024;

/**
 * Splits out files too small to be what the user wants: video and audio under 1 MB, images under 50 KB.
 * Unknown sizes, streams, documents and other files always stay shown.
 */
export function splitSmall(
  items: readonly FoundItem[],
  sizeOf: (item: FoundItem) => number | null | undefined = (i) => i.size,
): { shown: FoundItem[]; hidden: FoundItem[] } {
  const shown: FoundItem[] = [];
  const hidden: FoundItem[] = [];
  for (const item of items) {
    const size = sizeOf(item);
    const known = typeof size === 'number' && Number.isFinite(size) && size > 0;
    const limit = item.kind === 'image' ? SMALL_IMAGE_BYTES : item.kind === 'video' || item.kind === 'audio' ? SMALL_MEDIA_BYTES : 0;
    (!item.stream && known && size < limit ? hidden : shown).push(item);
  }
  return { shown, hidden };
}

/** Filters and orders for display: largest first for every kind (unknown size last), then newest. */
export function sortFound(items: readonly FoundItem[], filter: FoundFilter): FoundItem[] {
  const indexed = items.map((item, index) => ({ item, index })).filter((x) => filter === 'all' || x.item.kind === filter);
  indexed.sort((a, b) => {
    const sa = a.item.size ?? -1;
    const sb = b.item.size ?? -1;
    if (sa !== sb) return sb - sa;
    return b.index - a.index;
  });
  return indexed.map((x) => x.item);
}

export function isInstaller(item: Pick<FoundItem, 'ext' | 'name'>): boolean {
  const ext = (item.ext ?? /\.([A-Za-z0-9]+)$/.exec(item.name)?.[1] ?? '').toLowerCase();
  return INSTALLER_EXT.has(ext);
}

export function streamTag(item: Pick<FoundItem, 'stream'>): 'HLS' | 'DASH' | null {
  return item.stream === 'hls' ? 'HLS' : item.stream === 'dash' ? 'DASH' : null;
}

function hlsParts(url: string): { origin: string; dir: string; path: string } | null {
  const m = /^(https?:\/\/[^/?#]+)(\/[^?#]*)?/i.exec(url);
  if (!m) return null;
  const path = m[2] ?? '/';
  return { origin: m[1].toLowerCase(), dir: path.slice(0, path.lastIndexOf('/') + 1), path };
}

/**
 * What stays the same when a signed playlist address is renewed: the whole path, except that a last segment of
 * the form "v1.<token>" counts as just "v1.". Any other last segment (a plain name) is kept whole.
 */
function renewalShape(path: string): string {
  const cut = path.lastIndexOf('/') + 1;
  const m = /^([^.]+\.)[A-Za-z0-9_-]{6,}$/.exec(path.slice(cut));
  return m ? path.slice(0, cut) + m[1] : path;
}

/**
 * Hides HLS media playlists that sit next to their master. The probe gives no variant addresses,
 * so this is address-based: an HLS playlist is hidden only when an EARLIER HLS playlist from the same page and
 * origin lives in the same folder or above it (a player asks for the master first, then the variants).
 * A page-named playlist (found by its response type, so it has no name of its own) that is a renewed address of an
 * earlier one folds into one row too: the same path with another query, or the same folder and "v1.<token>" style
 * name with another token. The row takes the NEWEST address, because the older token may have expired. Other paths
 * stay separate rows, since two videos on one CDN can share a page title.
 * A lone HLS item is never hidden, the first one found always stays, and a playlist at the server root
 * hides nothing (it would otherwise cover every stream on that host).
 */
export function hideVariantPlaylists(items: readonly FoundItem[]): FoundItem[] {
  const keep: FoundItem[] = [];
  const masters: { pageUrl: string; origin: string; dir: string; path: string }[] = [];
  const renewed = new Map<string, number>();
  for (const item of items) {
    const hls = item.stream === 'hls' ? hlsParts(item.url) : null;
    if (!hls) {
      keep.push(item);
      continue;
    }
    const key = /\.(?:m3u8|mpd)$/i.test(item.name) ? null : `${item.pageUrl}\n${hls.origin}\n${renewalShape(hls.path)}`;
    const at = key === null ? undefined : renewed.get(key);
    if (key !== null && at !== undefined) {
      keep[at] = item;
      continue;
    }
    const covered = masters.some((m) => m.dir !== '/' && m.pageUrl === item.pageUrl && m.origin === hls.origin && m.path !== hls.path && hls.dir.startsWith(m.dir));
    if (covered) continue;
    masters.push({ pageUrl: item.pageUrl, ...hls });
    if (key !== null) renewed.set(key, keep.length);
    keep.push(item);
  }
  return keep;
}

/** The list after Clear. */
export function clearFound(): FoundItem[] {
  return [];
}

/**
 * Removes one item. Variant playlists that were hidden behind it (hideVariantPlaylists) go too,
 * so removing a master does not make its variants appear.
 */
export function removeFound(items: readonly FoundItem[], id: string): FoundItem[] {
  const rest = items.filter((i) => i.id !== id);
  if (rest.length === items.length) return rest;
  const before = new Set(hideVariantPlaylists(items).map((i) => i.id));
  const after = hideVariantPlaylists(rest);
  return rest.filter((i) => before.has(i.id) || !after.includes(i));
}

function documentOf(url: string): string {
  const i = url.indexOf('#');
  return i < 0 ? url : url.slice(0, i);
}

/**
 * Whether the page moved to another document. A #fragment change is the same document, and so is the gap during a
 * load (an empty address or about:blank), so neither should forget what the user already cleared.
 */
export function isNewDocument(prevUrl: string | null | undefined, nextUrl: string): boolean {
  if (!nextUrl || nextUrl.startsWith('about:')) return false;
  return documentOf(prevUrl ?? '') !== documentOf(nextUrl);
}

/**
 * Gives files found before the page's title arrived (or while it still read as an address) the title of the page they
 * were found on, and renames a stream that was only named after the site. Only an item of this very document is touched, and one that already has a usable title keeps it, so a
 * title never carries over from another page.
 */
export function fillPageTitle(items: readonly FoundItem[], pageUrl: string, title: string | null | undefined): FoundItem[] {
  const usable = usablePageTitle(title, pageUrl);
  if (!usable || !pageUrl) return items as FoundItem[];
  const now = documentOf(pageUrl);
  let changed = false;
  const next = items.map((i) => {
    if (documentOf(i.pageUrl) !== now || usablePageTitle(i.pageTitle, i.pageUrl)) return i;
    changed = true;
    const titled = { ...i, pageTitle: usable };
    // A stream named after the site while its page had no title takes the real title; a real playlist name stays.
    return { ...titled, name: foundStreamItemName(titled) };
  });
  return changed ? next : (items as FoundItem[]);
}

/**
 * The host a stream is served from, for a row whose quality is still unknown: two playlists of one video look the same
 * otherwise. Empty for files and for streams that already show a quality.
 */
export function streamHostLabel(item: Pick<FoundItem, 'stream' | 'url' | 'height'>): string {
  if (!item.stream || item.height) return '';
  return hostOf(item.url).replace(/^www\./, '');
}

/**
 * Keeps only the files found on the document now showing. A new address (a different path or query) is a new
 * document, a #fragment is not. An empty address or about:blank (the gap during a load) changes nothing.
 */
export function pruneToPage(items: readonly FoundItem[], pageUrl: string): FoundItem[] {
  if (!pageUrl || pageUrl.startsWith('about:')) return items as FoundItem[];
  const now = documentOf(pageUrl);
  const kept = items.filter((i) => documentOf(i.pageUrl) === now);
  return kept.length === items.length ? (items as FoundItem[]) : kept;
}

/** "5.2 MB", "~1.2 GB" for an estimate, "\u2014" when the size is not known. Never a made-up number. */
export function foundSizeLabel({ size, estimate = false }: { size?: number | null; estimate?: boolean }): string {
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return '\u2014';
  return `${estimate ? '~' : ''}${formatBytes(size)}`;
}

/** The quality when known ("1080p"), else the type ("HLS", "MP4"), else null. */
export function foundDetail(item: Pick<FoundItem, 'stream' | 'height' | 'ext'>): string | null {
  if (item.height) return `${item.height}p`;
  const tag = streamTag(item);
  if (tag) return tag;
  const ext = item.ext?.replace(/^\./, '').trim();
  return ext ? ext.toUpperCase() : null;
}
