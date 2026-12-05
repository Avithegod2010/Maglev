// Remembers, per info hash, the pages an add came from, so a magnet that never finds peers can offer them later.
import { kvGet, kvSet } from '../prefs/kv.ts';
import { infoHashFromMagnet } from './magnet.ts';

export interface AddedFrom {
  /** The source's page for the result. */
  pageUrl?: string;
  /** The result's https `.torrent` link. */
  torrentUrl?: string;
}

const KEY = (hash: string) => `added-from:${hash.toLowerCase()}`;

const httpsOnly = (u: string | undefined): string | undefined => (u && /^https?:\/\/[^\s/]/i.test(u) ? u : undefined);

/** Saves what is known about where `infoHash` came from. Nothing is saved when neither link is usable. */
export function noteAddedFrom(infoHash: string | null | undefined, from: AddedFrom): void {
  if (!infoHash) return;
  const pageUrl = httpsOnly(from.pageUrl);
  const torrentUrl = from.torrentUrl && /^https:\/\/[^\s/]/i.test(from.torrentUrl) ? from.torrentUrl : undefined;
  if (!pageUrl && !torrentUrl) return;
  try {
    // Keep a link saved earlier (the search page link) when this call only knows the other one.
    const before = addedFrom(infoHash);
    kvSet(KEY(infoHash), JSON.stringify({ pageUrl: pageUrl ?? before.pageUrl, torrentUrl: torrentUrl ?? before.torrentUrl }));
  } catch {
    // The hint is a convenience; losing it changes nothing else.
  }
}

/** The `xs` link of a pasted or shared magnet, as the torrent link to try. */
export function torrentUrlFromMagnet(magnet: string): string | undefined {
  const m = /[?&]xs=([^&]+)/i.exec(magnet);
  if (!m) return undefined;
  try {
    const u = decodeURIComponent(m[1]);
    return /^https:\/\/[^\s/]/i.test(u) ? u : undefined;
  } catch {
    return undefined;
  }
}

/** Saves the `xs` link of a magnet under the magnet's own hash. */
export function noteMagnetSource(magnet: string): void {
  noteAddedFrom(infoHashFromMagnet(magnet), { torrentUrl: torrentUrlFromMagnet(magnet) });
}

export function addedFrom(infoHash: string): AddedFrom {
  try {
    const raw = kvGet(KEY(infoHash));
    return raw ? (JSON.parse(raw) as AddedFrom) : {};
  } catch {
    return {};
  }
}
