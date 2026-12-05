// Finds every link in a block of text, for the "Add multiple links at once" screen. Pure; plain node can import it.
// The Kotlin twin is android/.../share/LinkFinder.kt. Both are tested against linkBatch.fixture.json: same
// pattern, same trimming, same keys, same order. Keep the two in step.
import { parseDownloadUrl } from '../modules/maglev-engine/src/downloadLink.ts';
import { isPlaylistUrl } from './videoPlaylist.ts';
import { isVideoLink } from './videoSites.ts';

export type FoundKind =
  | 'torrent'
  | 'hash'
  | 'torrent_file'
  | 'video'
  | 'stream'
  | 'file'
  | 'link'
  | 'playlist'
  | 'own_network'
  | 'unsupported';

export interface FoundLink {
  /** The link as written (trailing punctuation trimmed). */
  url: string;
  /** What makes two links the same: `btih:` + the info hash, or the page key. */
  key: string;
  kind: FoundKind;
  /** A name the link carries itself (`dn=`, a file name), or null. */
  name: string | null;
  /** How many times the same key showed up. The row shows the first. */
  times: number;
  /** False for kinds that can't be added, and for a bare hash (a list of commit ids must not join the swarm on one tap). */
  ticked: boolean;
}

/** Text over this is refused before it is read. About 20,000 links. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** Links one add takes. */
export const MAX_LINKS = 500;

const FINDER = /magnet:\?[^\s"'<>]+|(?:https?|ftp|file|content):\/\/[^\s"'<>]+|intent:[^\s"'<>]+/gi;
const HEX_HASH = /^[0-9a-f]{40}$/i;
const BASE32_HASH = /^[a-z2-7]{32}$/i;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32ToHex(s: string): string | null {
  let bits = '';
  for (const ch of s.toUpperCase()) {
    const v = BASE32.indexOf(ch);
    if (v < 0) return null;
    bits += v.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 8 <= bits.length; i += 8) hex += parseInt(bits.slice(i, i + 8), 2).toString(16).padStart(2, '0');
  return hex.length === 40 ? hex : null;
}

/** The 40 character lower-case hash for 40 hex or 32 base32 characters, else null. */
function hashOf(raw: string, bare = false): string | null {
  if (HEX_HASH.test(raw)) return raw.toLowerCase();
  // 32 letters alone on a line are far more often a word than a hash, so a bare one must carry a digit. Inside a
  // magnet the whole base32 alphabet is fine.
  if (BASE32_HASH.test(raw) && (!bare || /[2-7]/.test(raw))) return base32ToHex(raw);
  return null;
}

/**
 * Drops trailing punctuation, and a closing `)` only when the link has more `)` than `(` (Wikipedia keeps its own).
 * Counts once and trims by index: a line of a link and thousands of `)` must stay linear.
 */
function trimLink(raw: string): string {
  let opens = 0;
  let closes = 0;
  for (const ch of raw) {
    if (ch === '(') opens++;
    else if (ch === ')') closes++;
  }
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1];
    if ('.,;:!?\'"]}'.includes(last)) {
      end--;
    } else if (last === ')' && closes > opens) {
      closes--;
      end--;
    } else {
      break;
    }
  }
  return raw.slice(0, end);
}

/** Hosts where `s`, `t`, `si`, `feature`, `pp` and `ref` only say where a link was shared from. Anywhere else they may pick the file. */
const SHARE_HOSTS = /^(?:(?:www|m|mobile)\.)?(?:youtube\.com|youtu\.be|x\.com|twitter\.com|instagram\.com|reddit\.com|facebook\.com|tiktok\.com)$/i;
const SHARE_PARAMS = /^(?:s|si|t|feature|ref|ref_src|ref_url|pp)$/i;
const ANY_TRACKING = /^(?:utm_.*|fbclid|igsh|igshid)$/i;

/**
 * One key per page: lower-case host, a trailing slash dropped, youtu.be as youtube.com/watch, sorted query. www, m and
 * mobile fold away only on the video and social sites that serve one page under all of them; anywhere else
 * m.example.com may be a different server with different files.
 */
export function batchKey(url: string): string {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i.exec((url ?? '').trim());
  if (!m) return '';
  const shareHost = SHARE_HOSTS.test(m[1]);
  let host = m[1].toLowerCase();
  if (shareHost) host = host.replace(/^(www|m|mobile)\./, '');
  let path = m[2] === '/' ? '' : m[2].replace(/\/+$/, '');
  const params = (m[3] ?? '').replace(/^\?/, '').split('&').filter(Boolean);
  if (host === 'twitter.com') host = 'x.com';
  if (host === 'youtu.be') {
    params.unshift(`v=${path.replace(/^\//, '')}`);
    host = 'youtube.com';
    path = '/watch';
  }
  const kept = params.filter((p) => {
    const name = p.split('=')[0];
    return !ANY_TRACKING.test(name) && !(shareHost && SHARE_PARAMS.test(name));
  }).sort();
  return `${host}${path}${kept.length ? `?${kept.join('&')}` : ''}`;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function magnetHash(magnet: string): string | null {
  const m = /(?:^|[?&])xt=urn:btih:([a-z0-9]+)/i.exec(magnet.slice(magnet.indexOf('?')));
  return m ? hashOf(m[1]) : null;
}

function magnetName(magnet: string): string | null {
  for (const part of magnet.slice(magnet.indexOf('?') + 1).split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).toLowerCase() !== 'dn') continue;
    const v = safeDecode(part.slice(eq + 1).replace(/\+/g, ' ')).trim();
    return v || null;
  }
  return null;
}

function hostOf(url: string): string {
  const m = /^[a-z]+:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]+)/i.exec(url);
  return m ? m[1].toLowerCase().replace(/^\[|\]$/g, '') : '';
}

/**
 * The downloader's rule for a host on the user's own network: localhost, loopback, private, link-local, shared (CGNAT)
 * and multicast addresses, a name with no dot ("nas"), and .local, .lan, .home.arpa and .localdomain names. A trailing
 * dot ("nas.") is the same name. A list from a file must not reach these silently.
 */
export function isOwnNetworkHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.localdomain')) return true;
  if (h.includes(':')) {
    return h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || /^ff[0-9a-f]{2}:/.test(h);
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (!m) return !h.includes('.');
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function lastSegment(url: string): string {
  const path = url.replace(/^[a-z]+:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
  return safeDecode(path.slice(path.lastIndexOf('/') + 1));
}

/** One entry for a piece of text, or null when it isn't a link Maglev lists. */
function describe(raw: string): Omit<FoundLink, 'times'> | null {
  const url = trimLink(raw);
  if (/^magnet:/i.test(url)) {
    const hash = magnetHash(url);
    if (!hash) return null;
    return { url, key: `btih:${hash}`, kind: 'torrent', name: magnetName(url), ticked: true };
  }
  if (/^(?:ftp|file|content|intent):/i.test(url)) {
    return { url, key: url.toLowerCase(), kind: 'unsupported', name: null, ticked: false };
  }
  if (!parseDownloadUrl(url).ok) return null;
  const key = batchKey(url);
  const path = url.replace(/^https?:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
  const file = lastSegment(url);
  if (isPlaylistUrl(url)) return { url, key, kind: 'playlist', name: null, ticked: false };
  if (isOwnNetworkHost(hostOf(url))) return { url, key, kind: 'own_network', name: null, ticked: false };
  if (/\.torrent$/i.test(path)) return { url, key, kind: 'torrent_file', name: file.replace(/\.torrent$/i, '') || null, ticked: true };
  if (isVideoLink(url)) return { url, key, kind: 'video', name: null, ticked: true };
  if (/\.(?:m3u8|mpd)$/i.test(path)) return { url, key, kind: 'stream', name: file || null, ticked: true };
  if (/\.[a-z0-9]{1,6}$/i.test(file)) return { url, key, kind: 'file', name: file, ticked: true };
  return { url, key, kind: 'link', name: null, ticked: true };
}

/**
 * Every link in `text`, in the order it appears, the same link once (with `times`). A bare info hash counts only when
 * it is alone on its line. Plain node runs this in a few milliseconds for 500 links.
 */
export function extractLinks(text: string): FoundLink[] {
  const out: FoundLink[] = [];
  const at = new Map<string, number>();
  const add = (d: Omit<FoundLink, 'times'> | null) => {
    if (!d) return;
    const seen = at.get(d.key);
    if (seen !== undefined) {
      out[seen].times++;
      return;
    }
    at.set(d.key, out.length);
    out.push({ ...d, times: 1 });
  };
  for (const line of (text ?? '').split(/\r\n|\r|\n/)) {
    const bare = hashOf(line.trim(), true);
    if (bare) {
      add({ url: line.trim(), key: `btih:${bare}`, kind: 'hash', name: null, ticked: false });
      continue;
    }
    for (const m of line.matchAll(FINDER)) add(describe(m[0]));
  }
  return out;
}

/** The keys of every link in `text`, in order. What the Kotlin twin returns, so the fixture can compare the two. */
export function linkKeys(text: string): string[] {
  return extractLinks(text).map((l) => l.key);
}

export type RowState = 'ok' | 'in_transfers';

/**
 * Marks links already in Transfers: a torrent whose id is the info hash, and a video page whose saved page link has
 * the same key. File links are not marked here: the saved display link drops the query, so `/dl?id=1` and `/dl` would
 * look alike. The queue checks those against the full saved link just before it adds them.
 * A marked row is unticked but can still be ticked by hand.
 */
export function matchTransfers(
  found: readonly FoundLink[],
  torrentIds: readonly string[],
  downloads: readonly { pageUrl?: string | null }[],
): Set<string> {
  const ids = new Set(torrentIds.map((i) => i.toLowerCase()));
  const pages = new Set<string>();
  for (const d of downloads) if (d.pageUrl) pages.add(batchKey(d.pageUrl));
  const have = new Set<string>();
  for (const f of found) {
    if (f.kind === 'torrent' || f.kind === 'hash') {
      if (ids.has(f.key.slice(5))) have.add(f.key);
    } else if (f.kind === 'video' && pages.has(f.key)) {
      have.add(f.key);
    }
  }
  return have;
}

/** One entry of a batch as the engine takes it. */
export interface QueueEntry {
  kind: 'video' | 'torrent' | 'file' | 'stream' | 'link';
  url: string;
  /** What Transfers shows for the link, so the details list isn't a column of numbers. */
  title?: string;
}

/** The longest title sent with an entry. */
const ENTRY_TITLE_MAX = 200;

/**
 * What goes to the engine for the ticked links, in the order given and no more than `MAX_LINKS`. A bare info hash goes
 * as a magnet and a `.torrent` link as a torrent, so the engine only has the five kinds it knows. A kind that can
 * never be added (playlist, own network, not a web link) is left out rather than trusted to the caller.
 */
export function buildQueueEntries<L extends Pick<FoundLink, 'url' | 'key' | 'kind'>>(links: readonly L[], titleOf?: (l: L) => string): QueueEntry[] {
  const out: QueueEntry[] = [];
  const push = (l: L, e: QueueEntry) => {
    const title = titleOf?.(l)?.trim().slice(0, ENTRY_TITLE_MAX);
    out.push(title ? { ...e, title } : e);
  };
  for (const l of links) {
    if (out.length >= MAX_LINKS) break;
    switch (l.kind) {
      case 'hash':
        push(l, { kind: 'torrent', url: `magnet:?xt=urn:btih:${l.key.replace(/^btih:/, '')}` });
        break;
      case 'torrent':
      case 'torrent_file':
        push(l, { kind: 'torrent', url: l.url });
        break;
      case 'video':
      case 'stream':
      case 'file':
      case 'link':
        push(l, { kind: l.kind, url: l.url });
        break;
      default:
        break;
    }
  }
  return out;
}

/** A shared list's id is a file name on the phone, so it may only hold letters, digits, `-` and `_`. */
export function isSafeShareId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id);
}
