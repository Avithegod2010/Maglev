/**
 * The browser's filter lists on the JS side: sends the switches to native (FilterStore.kt) at start and on every
 * change, keeps the status native reports for the screens, and writes back the two changes native makes on its own:
 * switches that went back after a change couldn't be applied, and a first download that failed.
 */
import { useSyncExternalStore } from 'react';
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

export * from './catalog.ts';

let status: FilterStatus | null = null;
let started = false;
let sentConfig = '';
let seenRevert = 0;
let seenFailed = new Set<string>();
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
  const reverted = next.revertCount > seenRevert && next.reverted != null;
  seenRevert = Math.max(seenRevert, next.revertCount);
  if (reverted || newlyFailed.length > 0) {
    const on = next.lists.filter((l) => l.on).map((l) => l.id);
    if (on.join() !== prefs.filterLists.join()) {
      const config = filterConfigOf(on, prefs.customLists);
      sentConfig = JSON.stringify(config);
      updateBrowserPrefs({ filterLists: on });
    }
  }
  emit();
}

function syncConfig() {
  const prefs = getBrowserPrefs();
  const config = filterConfigOf(prefs.filterLists, prefs.customLists);
  const key = JSON.stringify(config);
  if (key === sentConfig) return;
  sentConfig = key;
  void filtersConfigure(config).then((r) => {
    if (r.ok) onStatus(r);
  });
}

/** Sends the switches now and on every change, and listens for native's status. Called once at app start. */
export function startFilters(): () => void {
  if (started) return () => {};
  started = true;
  const off = addFilterStatusListener(onStatus);
  syncConfig();
  const unsub = subscribeBrowserPrefs(syncConfig);
  void filtersStatus().then((r) => {
    if (r.ok && status == null) onStatus(r);
  });
  return () => {
    off();
    unsub();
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
