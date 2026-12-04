/**
 * Pure rules for the "Download with" choice on Add torrent: which choice a screen starts on, what a service's answer
 * means, and how its file list becomes the screen's own. No React and no engine calls, so the rules read in one place.
 */
import type { DebridAccount, DebridCheck, DebridDownloadWith, DebridService, Metadata } from 'maglev-engine';
import { DEBRID_NAMES } from './debridCopy.ts';

/** The "Use debrid" switch. Off (or not decided yet) means no debrid choice shows anywhere and every add is direct. */
export function debridOn(d: { enabled: boolean | null }): boolean {
  return d.enabled === true;
}

/** The saved default as the screens should read it: with the switch off it is always direct. */
export function effectiveDefault(d: { enabled: boolean | null; downloadWith: DebridDownloadWith }): DebridDownloadWith {
  return debridOn(d) ? d.downloadWith : 'maglev';
}

/** What the user picked: Direct (stored as `maglev`) or a service. */
export type DownloadChoice = 'maglev' | DebridService;

/**
 * The choice a screen starts on. With no usable service there is no choice to make. A saved service that is not usable
 * now (signed out, disconnected) starts on Direct, because Add torrent still opens and the choice shows why.
 */
export function startingChoice(setting: DebridDownloadWith, usable: readonly DebridService[]): DownloadChoice {
  return setting !== 'maglev' && usable.includes(setting) ? setting : 'maglev';
}

/**
 * The service the saved default names when it can't be used right now: its account is connected but signed out, or the
 * accounts could not be read at all. Then nothing may quietly fall back to peers: Add torrent says why and waits for a
 * tap. A service the user disconnected is not one of these: the setting is left over, and Direct is the choice (as
 * on the Quick Share card). `shown` is the services the app offers.
 */
export function unusableDefault(
  setting: DebridDownloadWith,
  accounts: readonly Pick<DebridAccount, 'service' | 'connected' | 'state'>[],
  readFailed: boolean,
  shown: readonly DebridService[],
): DebridService | null {
  if (setting === 'maglev' || !shown.includes(setting)) return null;
  if (readFailed) return setting;
  const a = accounts.find((x) => x.service === setting);
  if (!a || !a.connected) return null;
  return a.state === 'ok' ? null : setting;
}

/**
 * True when the app may ask peers about a magnet before the user picked a service. False until the accounts are known
 * (`loaded`), while the setting names a usable service, and while it names one that can't be used now (`blocked`, see
 * `unusableDefault`): Search's background read and a shared magnet wait for Add torrent.
 */
export function peerReadAllowed(
  setting: DebridDownloadWith,
  usable: readonly DebridService[],
  blocked: DebridService | null = null,
  loaded = true,
): boolean {
  return loaded && blocked === null && startingChoice(setting, usable) === 'maglev';
}

/**
 * The service a magnet on Add torrent must wait on before anything reads it from peers, or null when it may go ahead.
 * `choice` is the screen's choice, `picked` says the user made it on this screen, and `blocked` is the saved default
 * when it can't be used (`unusableDefault`). A service whose account can't be used now (signed out, disconnected, or a
 * plan apps can't use) asks too, whether it was picked or is the default: the choice never quietly becomes Direct.
 * A pick of Direct stands over the default's question.
 */
export function magnetWaitsOn(
  choice: DownloadChoice,
  usable: readonly DebridService[],
  debridEnabled: boolean,
  picked: boolean,
  blocked: DebridService | null,
): DebridService | null {
  if (debridEnabled && choice !== 'maglev' && !usable.includes(choice)) return choice;
  return picked ? null : blocked;
}

/** What a `debridCheck` answer means for the screen. */
export type CheckOutcome =
  | { kind: 'ready'; files: { path: string; size: number | null }[] | null }
  | { kind: 'notThere' }
  | { kind: 'failed' }
  /** The service can't be asked before adding (every service but TorBox). */
  | { kind: 'willCheck' };

export function checkOutcome(service: DebridService, res: { ok: boolean } & Partial<DebridCheck>): CheckOutcome {
  if (!res.ok) return { kind: 'failed' };
  if (service !== 'torbox') return { kind: 'willCheck' };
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
