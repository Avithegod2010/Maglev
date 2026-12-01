/**
 * Giving a link download a new link (`specs/link-downloads`): which downloads can take one, how a found file in the
 * browser is matched to the download waiting for it, and what the engine's answer means. Pure, no React.
 *
 * The engine (`refreshDownloadUrl`) has the last word: it compares size and ETag or date. The match here only decides
 * whether the browser offers "Use this link for …" instead of a new download.
 */
import type { DownloadSnapshot } from 'maglev-engine';

export const RELINK = {
  update: 'Update link',
  fromPage: 'Get a new link from the page',
  fieldLabel: 'Paste a new link to the same file',
  updated: 'Link updated.',
  keepOld: 'Keep the old link',
  startOver: 'Start over with this link',
  choiceBody: 'Keep the old link, or start over from 0 with this one. Starting over deletes what this download has so far.',
  differentFile: 'That link is a different file.',
  failed: "Couldn't use that link.",
  blocked: "Maglev can't check a link while your Wi-Fi-only or VPN setting blocks downloads. Try again on Wi-Fi, or change it in Settings.",
  useFor: (name: string) => `Use this link for ${name}`,
} as const;

/** Rules that pause a download for storage want a folder or space, not a link. */
const STORAGE_PAUSES = new Set(['storage_full', 'storage_unavailable']);

/**
 * True when the download page offers Update link: a plain file (a stream takes a new link only when it needs one)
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
export function relinkOutcome(res: { ok: boolean; code?: string; message?: string }, state: DownloadSnapshot['state']): RelinkOutcome {
  if (res.ok) return { kind: 'updated' };
  if (res.code === 'FILE_CHANGED') {
    // needs_link keeps its old meaning: the download moved to "The file changed on the server", whose Restart starts over.
    if (state === 'paused') return { kind: 'choose', message: withStop(res.message || RELINK.differentFile) };
    return { kind: 'error', message: RELINK.differentFile };
  }
  if (res.code === 'BLOCKED') return { kind: 'error', message: RELINK.blocked };
  return { kind: 'error', message: res.message || RELINK.failed };
}

function withStop(s: string): string {
  return /[.!?]$/.test(s) ? s : `${s}.`;
}
