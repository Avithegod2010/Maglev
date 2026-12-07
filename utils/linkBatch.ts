// Finds every link in a block of text, for the "Add multiple links at once" screen. Pure; plain node can import it.
// The Kotlin twin is android/.../share/LinkFinder.kt. Both are tested against linkBatch.fixture.json: same
// pattern, same trimming, same keys, same order. Keep the two in step.
import { parseDownloadUrl } from '../modules/maglev-engine/src/downloadLink.ts';
import { isPlaylistUrl } from './videoPlaylist.ts';
import { isVideoLink } from './videoSites.ts';
import { findFinishedDownload } from './alreadyDownloaded.ts';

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
  // Sorted by name only: the sort is stable, so `id=1&id=2` and `id=2&id=1` keep their order. A server that reads the
  // first `id` gives a different file for each.
  const kept = params.filter((p) => {
    const name = p.split('=')[0];
    return !ANY_TRACKING.test(name) && !(shareHost && SHARE_PARAMS.test(name));
  }).sort((a, b) => {
    const x = a.split('=')[0];
    const y = b.split('=')[0];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return `${host}${path}${kept.length ? `?${kept.join('&')}` : ''}`;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The first `xt` that holds a btih, read after decoding as the add screen reads it (`xt=urn%3Abtih%3A...` too). */
function magnetHash(magnet: string): string | null {
  for (const part of magnet.slice(magnet.indexOf('?') + 1).split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).toLowerCase() !== 'xt') continue;
    const m = /^urn:btih:([a-z0-9]+)$/i.exec(safeDecode(part.slice(eq + 1).replace(/\+/g, ' ')));
    const hash = m ? hashOf(m[1]) : null;
    if (hash) return hash;
  }
  return null;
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

function isLocalV4(o: readonly number[]): boolean {
  const [a, b] = o;
  return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * The four bytes of an IPv4 host the way the downloader's URL reader takes it: one to four dot parts, each decimal,
 * 0x hex or 0-led octal, the last part filling the bytes left ("192.168.1" is 192.168.0.1, "3232235777" and
 * "0xc0a80101" are 192.168.1.1). Null when the host is not an address.
 */
function ipv4Bytes(h: string): number[] | null {
  const parts = h.split('.');
  if (parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (/^0x[0-9a-f]*$/i.test(p)) nums.push(p.length === 2 ? 0 : parseInt(p.slice(2), 16));
    else if (/^0[0-7]+$/.test(p)) nums.push(parseInt(p, 8));
    else if (/^(?:0|[1-9]\d*)$/.test(p)) nums.push(Number(p));
    else return null;
  }
  const last = nums.pop() as number;
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return null;
  let value = last;
  nums.forEach((n, i) => {
    value += n * 256 ** (3 - i);
  });
  return [Math.floor(value / 16777216) % 256, Math.floor(value / 65536) % 256, Math.floor(value / 256) % 256, value % 256];
}

/** The eight 16 bit groups of an IPv6 address ("::", a zone and a dotted IPv4 tail allowed), or null. */
function ipv6Groups(h: string): number[] | null {
  let s = h.split('%')[0];
  const tail = s.slice(s.lastIndexOf(':') + 1);
  if (tail.includes('.')) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail);
    if (!m) return null;
    const o = m.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    s = `${s.slice(0, s.length - tail.length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const read = (x: string) => (x ? x.split(':') : []);
  const head = read(halves[0]);
  const rest = halves.length === 2 ? read(halves[1]) : [];
  const all = [...head, ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  if (halves.length === 1 ? all.length !== 8 : all.length > 7) return null;
  const zeros = new Array(8 - all.length).fill('0');
  return [...head, ...(halves.length === 2 ? zeros : []), ...rest].map((g) => parseInt(g, 16));
}

function isLocalV6(g: readonly number[]): boolean {
  const v4 = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isLocalV4(v4);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isLocalV4(v4);
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true;
  return (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xff00) === 0xff00;
}

/**
 * The downloader's rule for a host on the user's own network: localhost, loopback, private, link-local, shared (CGNAT)
 * and multicast addresses in any spelling the URL reader accepts (IPv4 mapped into IPv6, "::0001", "0x7f.1"), a name
 * with no dot ("nas"), and .local, .lan, .home.arpa and .localdomain names. A trailing dot ("nas.") is the same name.
 * A list from a file must not reach these silently.
 */
export function isOwnNetworkHost(host: string): boolean {
  let h = safeDecode(host).toLowerCase().replace(/^\[|\]$/g, '');
  try {
    // Full-width digits and dots read as plain ones, as the URL reader maps them.
    h = h.normalize('NFKC');
  } catch {
    // Without normalize the plain spelling is still checked.
  }
  h = h.replace(/[\u3002\uff0e\uff61]/g, '.').replace(/\.+$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.localdomain')) return true;
  if (h.includes(':')) {
    const g = ipv6Groups(h);
    return g ? isLocalV6(g) : false;
  }
  const last = h.slice(h.lastIndexOf('.') + 1);
  if (/^(?:\d+|0x[0-9a-f]*)$/i.test(last)) {
    const o = ipv4Bytes(h);
    return o ? isLocalV4(o) : false;
  }
  return !h.includes('.');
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
 * the same key. A link whose download has already finished counts too (the same check the one-link flow uses, which
 * only matches a link with no query, so `/dl?id=1` and `/dl` are never mixed up). Other file links are checked against
 * the full saved link just before the queue adds them.
 * A marked row is unticked but can still be ticked by hand.
 */
export function matchTransfers(
  found: readonly FoundLink[],
  torrentIds: readonly string[],
  downloads: readonly { pageUrl?: string | null; state?: string; urlDisplay?: string }[],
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
    } else if (findFinishedDownload(f.url, downloads as Parameters<typeof findFinishedDownload>[1])) {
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
