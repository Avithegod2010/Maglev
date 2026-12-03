/**
 * Giving a link download a new link (`specs/link-downloads`): which downloads can take one, how a found file in the
 * browser is matched to the download waiting for it, and what the engine's answer means. Pure, no React.
 *
 * The engine (`refreshDownloadUrl`) has the last word: it compares size and ETag or date. The match here only decides
 * whether the browser offers "Use this link for …" instead of a new download.
 */
import type { DownloadSnapshot } from 'maglev-engine';
import { RELINK } from '../../constants/copy';

export { RELINK };

/** Rules that pause a download for storage want a folder or space, not a link. */
const STORAGE_PAUSES = new Set(['storage_full', 'storage_unavailable']);

/**
 * True when the download page offers Change link: a plain file (a stream takes a new link only when it needs one)
 * that is downloading or paused. A downloading one is paused first.
 */
export function canUpdateLink(d: Pick<DownloadSnapshot, 'state' | 'pausedBy' | 'stream'>): boolean {
  if (d.stream) return false;
  if (d.state === 'downloading') return true;
  return d.state === 'paused' && !STORAGE_PAUSES.has(d.pausedBy ?? '');
}

/** True when "Get a new link from the page" can open the page the download came from. */
export function canOpenPageForLink(d: Pick<DownloadSnapshot, 'state' | 'pausedBy' | 'stream' | 'pageUrl'>): boolean {
  if (!d.pageUrl || !/^https?:\/\//i.test(d.pageUrl)) return false;
  return d.state === 'needs_link' || (d.state === 'paused' && canUpdateLink(d));
}

/** True while a download can still take the link the browser was opened for. Anything else ends the hand-off. */
export function waitsForLink(d: Pick<DownloadSnapshot, 'state' | 'pausedBy' | 'stream'> | null | undefined): boolean {
  if (!d) return false;
  return d.state === 'needs_link' || (d.state === 'paused' && canUpdateLink(d));
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Does a file the browser found look like this download? The same size (both known), or the same name when neither
 * size says otherwise. Two files of one size are rare enough that the engine's check settles the rest.
 */
export function looksLikeSameFile(d: Pick<DownloadSnapshot, 'name' | 'size'>, found: { name: string; size: number | null }): boolean {
  if (d.size != null && found.size != null) return d.size === found.size;
  return norm(d.name) !== '' && norm(d.name) === norm(found.name);
}

export type RelinkOutcome =
  | { kind: 'updated' }
  /** A paused download: nothing changed; ask Keep the old link or Start over. `message` says why. */
  | { kind: 'choose'; message: string }
  | { kind: 'error'; message: string };

/** What the engine's answer to a new link means for a download that was in `state` when it was sent. */
/** The words come from the code only: an engine message never reaches the screen. */
export function relinkOutcome(res: { ok: boolean; code?: string }, state: DownloadSnapshot['state']): RelinkOutcome {
  if (res.ok) return { kind: 'updated' };
  if (res.code === 'FILE_CHANGED') {
    // needs_link keeps its old meaning: the download moved to "That link points to a different file", whose Start over restarts from 0.
    if (state === 'paused') return { kind: 'choose', message: withStop(RELINK.differentFile) };
    return { kind: 'error', message: RELINK.differentFile };
  }
  if (res.code === 'BLOCKED') return { kind: 'error', message: RELINK.blocked };
  return { kind: 'error', message: RELINK.failed };
}

function withStop(s: string): string {
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/** Why Change is off while a Wi-Fi-only or VPN-only rule holds the download (the engine can't check a link then), or null. */
export function changeHeldReason(d: Pick<DownloadSnapshot, 'state' | 'pausedBy'>): string | null {
  if (d.state !== 'paused') return null;
  if (d.pausedBy === 'wifi_only') return RELINK.heldWifi;
  if (d.pausedBy === 'vpn_required') return RELINK.heldVpn;
  return null;
}

/** A download this slow, for this long, is worth a "Try another link". */
export const SLOW_BPS = 64 * 1024;
export const SLOW_MS = 30_000;

/**
 * Next "slow since" timestamp for one tick of telemetry: null while the download is not running slowly, the first tick
 * of the current slow run otherwise. A stalled download counts as slow. Pure: the time is passed in.
 */
export function advanceSlow(since: number | null, d: Pick<DownloadSnapshot, 'state' | 'downBps' | 'stalled'>, now: number): number | null {
  const slow = d.state === 'downloading' && (d.stalled || d.downBps < SLOW_BPS);
  if (!slow) return null;
  return since ?? now;
}

/** The host and file name of a link, for showing the new link without its query string or path. */
export function linkReadout(url: string): { host: string; file: string } {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)([^?#]*)/i.exec(url.trim());
  if (!m) return { host: url.trim(), file: '' };
  const host = m[1].replace(/^[^@]*@/, '');
  const last = m[2].split('/').filter(Boolean).pop() ?? '';
  let file = last;
  try {
    file = decodeURIComponent(last);
  } catch {
    file = last;
  }
  return { host, file };
}
