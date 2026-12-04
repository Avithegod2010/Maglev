import { notices } from '../constants/copy.ts';

export type BulkVerb = 'Paused' | 'Resumed' | 'Deleted';

const INFINITIVE: Record<BulkVerb, string> = { Paused: 'pause', Resumed: 'resume', Deleted: 'delete' };

/**
 * One line after a multi-select action, for example `Paused 4. Couldn't finish 1.`.
 * Returns null when nothing failed (the rows changing is the feedback) or nothing was attempted.
 */
export function bulkSummary(verb: BulkVerb, results: readonly boolean[]): string | null {
  const failed = results.filter((ok) => !ok).length;
  if (failed === 0) return null;
  const done = results.length - failed;
  return done > 0 ? notices.bulk.someFailed(done, failed, verb) : notices.bulk.allFailed(failed, INFINITIVE[verb]);
}

export type SelectionKind = 't' | 'd' | 'b';

/** Selection keys carry the kind (`t` torrent, `d` link download, `b` debrid job), so the id spaces never collide. */
export const selectionKey = (kind: SelectionKind, id: string): string => `${kind}:${id}`;

export function parseSelectionKey(key: string): { kind: SelectionKind; id: string } {
  if (key.startsWith('d:')) return { kind: 'd', id: key.slice(2) };
  if (key.startsWith('b:')) return { kind: 'b', id: key.slice(2) };
  return { kind: 't', id: key.startsWith('t:') ? key.slice(2) : key };
}

/** The selected ids, split into torrents, link downloads and debrid jobs. */
export function splitSelection(keys: Iterable<string>): { torrents: string[]; downloads: string[]; debrid: string[] } {
  const out = { torrents: [] as string[], downloads: [] as string[], debrid: [] as string[] };
  for (const k of keys) {
    const { kind, id } = parseSelectionKey(k);
    (kind === 'd' ? out.downloads : kind === 'b' ? out.debrid : out.torrents).push(id);
  }
  return out;
}
