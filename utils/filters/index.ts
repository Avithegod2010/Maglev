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
import { getUboLists, subscribeUboLists } from './catalogStore.ts';
import { autoSwitchOn, parseLocale, type PhoneLocale } from './uboCatalog.ts';

export * from './catalog.ts';
export * from './uboCatalog.ts';
export { getUboLists, refreshUboCatalog, subscribeUboLists, useUboLists } from './catalogStore.ts';

let status: FilterStatus | null = null;
let started = false;
let sentConfig = '';
let seenRevert = 0;
let seenFailed = new Set<string>();
/** Catalog lists Maglev switched on by its own rule in this run: a first download that fails is retried, not undone. */
const autoThisRun = new Set<string>();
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
  for (const l of next.lists) if (l.onPhone) autoThisRun.delete(l.id);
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
 * Switches on the catalog lists Maglev turns on by itself: the four defaults, and the regional list for the phone's
 * language or country, each once. Run at start and when the app comes back (the phone's language may have changed);
 * a list the user turned off is remembered in the prefs and not switched on again.
 */
export function applyAutoLists(locale: PhoneLocale = phoneLocale()): void {
  const prefs = getBrowserPrefs();
  const r = autoSwitchOn(prefs, getUboLists(), locale);
  if (!r) return;
  r.added.forEach((id) => autoThisRun.add(id));
  updateBrowserPrefs({ filterLists: r.filterLists, filterAutoApplied: r.filterAutoApplied });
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

/** Update now. Resolves with the result native reports, or the failure. */
export async function updateFiltersNow(): Promise<FilterResult<{ result: FilterUpdateResult }>> {
  return filtersUpdateNow();
}

/** The newest "Updated" time of the lists that are on, or null when none is known. */
export function newestUpdate(s: FilterStatus | null): number | null {
  if (!s) return null;
  const times = s.lists.filter((l) => l.on && l.updatedAt != null).map((l) => l.updatedAt as number);
  return times.length ? Math.max(...times) : null;
}
