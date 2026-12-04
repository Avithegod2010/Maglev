/**
 * Pure rules for the "Download with" choice on Add torrent: which choice a screen starts on, what a service's answer
 * means, and how its file list becomes the screen's own. No React and no engine calls, so the rules read in one place.
 */
import type { DebridCheck, DebridDownloadWith, DebridService, Metadata } from 'maglev-engine';
import { DEBRID_NAMES } from './debridCopy.ts';

/** What the user picked: Maglev or a service. */
export type DownloadChoice = 'maglev' | DebridService;

/**
 * The choice a screen starts on. With no usable service there is no choice to make. A saved service that is not usable
 * now (signed out, disconnected) starts on Maglev, because Add torrent still opens and the chips show why.
 */
export function startingChoice(setting: DebridDownloadWith, usable: readonly DebridService[]): DownloadChoice {
  return setting !== 'maglev' && usable.includes(setting) ? setting : 'maglev';
}

/**
 * True when the app may ask peers about a magnet before the user picked a service. False while the setting names a
 * connected service: Search's background read and a shared magnet must wait for Add torrent.
 */
export function peerReadAllowed(setting: DebridDownloadWith, usable: readonly DebridService[]): boolean {
  return startingChoice(setting, usable) === 'maglev';
}

/** What a `debridCheck` answer means for the screen. */
export type CheckOutcome =
  | { kind: 'ready'; files: { path: string; size: number | null }[] | null }
  | { kind: 'notThere' }
  | { kind: 'failed' }
  /** The service can't be asked before adding (AllDebrid). */
  | { kind: 'willCheck' };

export function checkOutcome(service: DebridService, res: { ok: boolean } & Partial<DebridCheck>): CheckOutcome {
  if (!res.ok) return { kind: 'failed' };
  if (service === 'alldebrid') return { kind: 'willCheck' };
  if (res.cached === 'yes') return { kind: 'ready', files: res.files ?? null };
  if (res.cached === 'no') return { kind: 'notThere' };
  // "No answer" is not "not cached".
  return { kind: 'failed' };
}

/** The name in a magnet's `dn=`, or a plain word when it has none. */
export function magnetName(magnet: string): string {
  const m = /[?&]dn=([^&]+)/i.exec(magnet);
  if (!m) return 'Magnet link';
  try {
    return decodeURIComponent(m[1].replace(/\+/g, ' ')) || 'Magnet link';
  } catch {
    return 'Magnet link';
  }
}

/**
 * The service's file list as the Metadata the preview already shows. A size it did not give counts as 0 and sets
 * `sizesKnown` false, so the space strip is hidden rather than wrong.
 */
export function metadataFromCheck(
  hash: string,
  name: string,
  files: { path: string; size: number | null }[] | null,
): { meta: Metadata; sizesKnown: boolean } {
  const list = (files ?? []).map((f, index) => ({ index, path: f.path, length: f.size ?? 0 }));
  const sizesKnown = (files ?? []).every((f) => f.size != null);
  return { meta: { infoHash: hash, name, totalBytes: list.reduce((n, f) => n + f.length, 0), files: list }, sizesKnown };
}

/** The keys `addDebridTorrent` takes for a partial choice: the files' paths. Undefined means all of them. */
export function onlyFilesFor(meta: Metadata, selected: ReadonlySet<number>): string[] | undefined {
  if (meta.files.length === 0 || selected.size >= meta.files.length) return undefined;
  return meta.files.filter((f) => selected.has(f.index)).map((f) => f.path);
}

export const serviceName = (s: DebridService): string => DEBRID_NAMES[s];
