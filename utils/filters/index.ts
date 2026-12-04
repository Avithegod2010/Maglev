/**
 * The browser's filter lists on the JS side: sends the switches to native (FilterStore.kt) at start and on every
 * change, keeps the status native reports for the screens, and writes back the two changes native makes on its own:
 * switches that went back after a change couldn't be applied, and a first download that failed.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  addFilterStatusListener,
  filtersConfigure,
  filtersStatus,
  filtersUpdateNow,
  type FilterResult,
  type FilterStatus,
  type FilterUpdateResult,
} from 'maglev-engine';
import { getBrowserPrefs, subscribeBrowserPrefs, updateBrowserPrefs } from '../prefs/browser.ts';
import { filterConfigOf } from './catalog.ts';
import { getUboLists, refreshUboCatalog, subscribeUboLists } from './catalogStore.ts';
import { autoSwitchOn, limitedFeed, markApplied, parseLocale, withToggle, type FeedFetch, type PhoneLocale } from './uboCatalog.ts';

export * from './catalog.ts';
export * from './uboCatalog.ts';
export { getUboLists, refreshUboCatalog, subscribeUboLists, useUboLists } from './catalogStore.ts';

let status: FilterStatus | null = null;
let started = false;
let sentConfig = '';
let seenRevert = 0;
let seenFailed = new Set<string>();
/**
 * Catalog lists Maglev switched on by its own rule in this run, until each is on the phone: a first download that
 * fails is retried, not undone. They are not recorded as applied yet, so a switch that went back is offered again
 * next session.
 */
const autoThisRun = new Set<string>();
/** Every list Maglev switched on in this run, even one that went back: not switched on again before the next start. */
const autoSkip = new Set<string>();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const getStatus = () => status;

/** The filter engine's status, or null before native answered (or without the native module). */
export function useFilterStatus(): FilterStatus | null {
  return useSyncExternalStore(subscribe, getStatus, getStatus);
}

/** Native changed switches by itself: mirror them into the saved prefs, so the screen and the next start agree. */
function onStatus(next: FilterStatus) {
  status = next;
  const prefs = getBrowserPrefs();
  const failed = new Set(next.lists.filter((l) => l.failed === 'download' || l.failed === 'refused').map((l) => l.id));
  const newlyFailed = [...failed].filter((id) => !seenFailed.has(id));
  seenFailed = failed;
  // A list Maglev switched on is recorded as applied only now that it is on and on the phone.
  const landed = next.lists.filter((l) => l.on && l.onPhone && autoThisRun.has(l.id)).map((l) => l.id);
  for (const l of next.lists) if (l.onPhone) autoThisRun.delete(l.id);
  if (landed.length > 0) updateBrowserPrefs({ filterAutoApplied: markApplied(prefs.filterAutoApplied, landed) });
  const reverted = next.revertCount > seenRevert && next.reverted != null;
  seenRevert = Math.max(seenRevert, next.revertCount);
  if (reverted || newlyFailed.length > 0) {
    const on = next.lists.filter((l) => l.on).map((l) => l.id);
    if (on.join() !== prefs.filterLists.join()) {
      const config = filterConfigOf(on, prefs.customLists, getUboLists(), [...autoThisRun]);
      sentConfig = JSON.stringify(config);
      updateBrowserPrefs({ filterLists: on });
    }
  }
  emit();
}

function syncConfig() {
  const prefs = getBrowserPrefs();
  const config = filterConfigOf(prefs.filterLists, prefs.customLists, getUboLists(), [...autoThisRun]);
  const key = JSON.stringify(config);
  if (key === sentConfig) return;
  sentConfig = key;
  void filtersConfigure(config).then((r) => {
    if (r.ok) onStatus(r);
  });
}

/** The phone's language and country, from its locale. Nothing when the runtime can't say. */
function phoneLocale(): PhoneLocale {
  try {
    return parseLocale(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return { language: null, country: null };
  }
}

/**
 * Switches on the catalog lists Maglev turns on by itself: the four defaults, and the regional lists for the phone's
 * language or country (once per locale). Run at start and when the app comes back (the phone's language may have
 * changed). A list counts as done only when it is on the phone, or when the user decided about it (toggle); one whose
 * first download failed is offered again next session, and one the user turned off is never switched on again.
 */
export function applyAutoLists(locale: PhoneLocale = phoneLocale()): void {
  const prefs = getBrowserPrefs();
  const r = autoSwitchOn(prefs, getUboLists(), locale, autoSkip);
  if (!r) return;
  r.added.forEach((id) => {
    autoThisRun.add(id);
    autoSkip.add(id);
  });
  updateBrowserPrefs({ filterLists: r.filterLists });
}

/** The user switches a list on or off: saved with the decision recorded, so Maglev's own rule leaves it alone. */
export function toggleFilterList(id: string, on: boolean): void {
  autoThisRun.delete(id);
  autoSkip.add(id);
  const p = getBrowserPrefs();
  updateBrowserPrefs(withToggle(p, id, on));
}

/** Sends the switches now and on every change, and listens for native's status. Called once at app start. */
export function startFilters(): () => void {
  if (started) return () => {};
  started = true;
  const off = addFilterStatusListener(onStatus);
  applyAutoLists();
  syncConfig();
  const unsub = subscribeBrowserPrefs(syncConfig);
  const unsubCatalog = subscribeUboLists(() => {
    applyAutoLists();
    syncConfig();
  });
  const appState = AppState.addEventListener('change', (next) => {
    if (next === 'active') applyAutoLists();
  });
  void filtersStatus().then((r) => {
    if (r.ok && status == null) onStatus(r);
  });
  return () => {
    off();
    unsub();
    unsubCatalog();
    appState.remove();
    started = false;
  };
}

/** The catalog feed: React Native's fetch with a User-Agent, a 15 s abort and a 512 KB cap. */
export const catalogFeed: FeedFetch = limitedFeed(((url, init) => fetch(url, init as RequestInit)) as FeedFetch);

/**
 * Update now. The catalog of lists refreshes after the lists, and only when the update was allowed to start (a failure
 * there leaves the copy in use and never fails the update). Resolves with the result native reports, or the failure.
 */
export async function updateFiltersNow(): Promise<FilterResult<{ result: FilterUpdateResult }>> {
  // The update asks native first: native holds the Wi-Fi-only and VPN-only rules, and when one forbids the request
  // (BLOCKED) the catalog request must not go out either.
  const res = await filtersUpdateNow();
  if (!res.ok && res.code === 'BLOCKED') return res;
  await refreshUboCatalog(catalogFeed).catch(() => false);
  return res;
}

/** The newest "Updated" time of the lists that are on, or null when none is known. */
export function newestUpdate(s: FilterStatus | null): number | null {
  if (!s) return null;
  const times = s.lists.filter((l) => l.on && l.updatedAt != null).map((l) => l.updatedAt as number);
  return times.length ? Math.max(...times) : null;
}
