/**
 * uBlock Origin's list catalog in use: the copy that ships with the app until the phone has fetched a newer one, which
 * it keeps in the kv store. Pure apart from that store (no React Native imports), so Node tests read it. The refresh
 * runs with the daily list check (utils/lists/index.ts) and with Update now.
 */
import { useSyncExternalStore } from 'react';
import { kvGet, kvSet } from '../prefs/kv.ts';
import { UBO_CATALOG_SNAPSHOT } from '../../constants/uboCatalog.generated.ts';
import { catalogNames } from '../../constants/filterListsCopy.ts';
import { FILTER_LISTS } from './catalog.ts';
import { fetchCatalogText, normalizeList, validateCatalog, withoutBuiltIns, type FeedFetch, type UboList } from './uboCatalog.ts';

const KEY = 'maglev.filters.ubo.v1';
const BUILT_IN_IDS: ReadonlySet<string> = new Set(FILTER_LISTS.map((l) => l.id));

const clean = (rows: readonly unknown[]): UboList[] => withoutBuiltIns(rows.map(normalizeList).filter((l): l is UboList => l !== null), BUILT_IN_IDS);

const snapshot: UboList[] = clean(UBO_CATALOG_SNAPSHOT);

let current: UboList[] | null = null;
const listeners = new Set<() => void>();

function publish(lists: UboList[]) {
  current = lists;
  for (const l of lists) catalogNames.set(l.id, l.title);
}

/** The catalog now: the phone's newest copy, else the one that shipped. */
export function getUboLists(): readonly UboList[] {
  if (current) return current;
  let stored: UboList[] = [];
  try {
    const raw = kvGet(KEY);
    const o = raw ? (JSON.parse(raw) as { lists?: unknown }) : null;
    if (o && Array.isArray(o.lists)) stored = clean(o.lists);
  } catch {
    // Unreadable: the shipped copy.
  }
  const lists = stored.length > 0 ? stored : snapshot;
  publish(lists);
  return lists;
}

export function subscribeUboLists(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useUboLists(): readonly UboList[] {
  return useSyncExternalStore(subscribeUboLists, getUboLists, getUboLists);
}

/**
 * Fetches uBlock Origin's catalog (a day-old commit through jsDelivr) and keeps it when it passes the checks. A refusal
 * or a failed fetch leaves the copy in use. Resolves true when a newer copy was kept.
 */
export async function refreshUboCatalog(fetchFn: FeedFetch, now: number = Date.now()): Promise<boolean> {
  const text = await fetchCatalogText(fetchFn, now);
  if (text == null) return false;
  const known = new Map(getUboLists().map((l) => [l.id, l]));
  const r = validateCatalog(text, known);
  // A file that came back with almost nothing is a damaged or hostile one, not a catalog.
  if (!r.ok || r.lists.length < 20) return false;
  const lists = clean(r.lists);
  if (JSON.stringify(lists) === JSON.stringify(getUboLists())) return false;
  try {
    kvSet(KEY, JSON.stringify({ at: now, lists }));
  } catch {
    // Kept for this session only.
  }
  publish(lists);
  listeners.forEach((l) => l());
  return true;
}
