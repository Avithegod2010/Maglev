/**
 * The extra facts a finished row carries. The recorder calls this once per finish with the item and its search origin. The tag the
 * app gave the engine at add time (and the fields older items carry) is not on `StatsItem`, so the runtime hands the raw
 * snapshots here with `rememberSnapshots` before each recorder pass.
 */
import type { DownloadSnapshot, Snapshot, StatsTag } from '../../modules/maglev-engine/src/MaglevEngine.types.ts';
import type { Origin } from './source.ts';
import type { StatsItem } from './recorder.ts';
import { siteHost } from './site.ts';

export interface DerivedStats {
  via: string | null;
  host: string | null;
  format: string | null;
  durationSecs: number | null;
  batch: string | null;
  boostMobileBytes: number;
  noSite: 0 | 1;
}

let torrents = new Map<string, Snapshot>();
let downloads = new Map<string, DownloadSnapshot>();

/** The current engine lists. A downloads list of undefined keeps the last one, as the recorder does. */
export function rememberSnapshots(t: readonly Snapshot[], d?: readonly DownloadSnapshot[]): void {
  torrents = new Map(t.map((s) => [s.id, s]));
  if (d) downloads = new Map(d.map((s) => [s.id, s]));
}

const VIAS = new Set(['debrid', 'video', 'browser', 'share', 'torrent', 'link']);
const MAX_HOST = 253;

/** The source of one finish. Precedence when several apply: debrid, video, browser, share, then torrent or link. */
function viaOf(item: StatsItem, tag: StatsTag | null, dl: DownloadSnapshot | undefined): string {
  const said = tag?.via && VIAS.has(tag.via) ? tag.via : null;
  if (said === 'debrid' || dl?.debridJobId) return 'debrid';
  if (said === 'video' || dl?.fromRead) return 'video';
  if (said === 'browser' || dl?.pageUrl) return 'browser';
  if (said === 'share') return 'share';
  return item.kind === 'torrent' ? 'torrent' : 'link';
}

export function deriveStats(item: StatsItem, _origin: Origin): DerivedStats {
  const t = item.kind === 'torrent' ? torrents.get(item.id) : undefined;
  const dl = item.kind === 'torrent' ? undefined : downloads.get(item.id);
  const tag = (t?.stats ?? dl?.stats ?? null) as StatsTag | null;
  const via = viaOf(item, tag, dl);
  const noSite = tag?.noSite === true;
  let host: string | null = null;
  if (!noSite) {
    if (via === 'debrid') host = typeof tag?.site === 'string' && tag.site ? tag.site.slice(0, MAX_HOST) : null;
    else if (via === 'video' || via === 'browser') host = siteHost(dl?.pageUrl);
    else if (via === 'link' || via === 'share') host = siteHost(dl?.urlDisplay || item.urlDisplay);
  }
  const d = tag?.durationSec;
  return {
    via,
    host,
    format: tag?.format ?? null,
    durationSecs: typeof d === 'number' && d >= 1 && d <= 172_800 ? Math.round(d) : null,
    batch: tag?.batch ?? null,
    boostMobileBytes: 0,
    noSite: noSite ? 1 : 0,
  };
}
