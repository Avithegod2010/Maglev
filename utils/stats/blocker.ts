/**
 * Ad blocker requests counted since the last write. The browser feeds each tab's running total here; the recorder takes the
 * kept part with each flush and writes it into today's day row.
 *
 * Kotlin counts per web view and the total restarts at 0 when a view is made again, so each tab remembers the last view id and
 * total it saw. A new view id means the count restarted, so the whole total is new. The last total always moves forward, but a
 * change is only kept while Stats are on and private browsing is off, so blocks made then are never counted later.
 */
import { getStatsPrefs } from './prefs.ts';
import { dayKey } from './time.ts';

const last = new Map<string, { view: string; total: number }>();
let pending = 0;

/** Call with each blocked-count event. `privateOn` is the browser's private browsing setting at that moment. */
export function noteBlockedTotal(tabId: string, view: string, total: number, privateOn: boolean): void {
  if (!(total >= 0) || !Number.isFinite(total)) return;
  const prev = last.get(tabId);
  const delta = prev && prev.view === view ? total - prev.total : total;
  last.set(tabId, { view, total });
  if (delta > 0 && !privateOn && getStatsPrefs().keepStats) pending += delta;
}

/** Returns the blocked requests waiting to be written and resets the count to 0. */
export function takeBlocked(): number {
  const n = pending;
  pending = 0;
  if (n > 0) void markBlockedSince(Date.now());
  return n;
}

/** The two store calls the date needs. Set by the stats runtime once the store is open (this file cannot import the runtime: it imports the recorder, which imports this file). */
export interface MetaStore {
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string | null): Promise<void>;
}
let metaStore: MetaStore | null = null;

export function attachBlockerStore(store: MetaStore): void {
  metaStore = store;
}

/** Keeps the first day a block was counted, for the "counting since" line. Written once: a later count finds the key set. */
async function markBlockedSince(now: number): Promise<void> {
  try {
    const store = metaStore;
    if (store && (await store.getMeta('blocked_since')) === null) await store.setMeta('blocked_since', dayKey(now));
  } catch {
    // The count itself is already safe in the day row; the date is only a label.
  }
}
