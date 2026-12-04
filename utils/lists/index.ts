/**
 * Lists that update themselves: wiring. The pure parts live in schema.ts,
 * machine.ts, check.ts and store.ts. This file owns the one store the About screen reads and the triggers: the
 * app becoming active (at most once every 24 h) and the "Check now" buttons. The browser's filter lists also update
 * once a day with Maglev closed (a WorkManager job, ListsUpdateWorker.kt); this file keeps that job's switch in step
 * with the settings. Which lists are on goes to native through utils/filters.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { maglevEngine, settingsStore, filtersUpdateNow } from 'maglev-engine';
import { PROVIDERS } from '../search/aggregate.ts';
import { SUBTITLE_PROVIDERS } from '../subtitles/providers/index.ts';
import { getListPrefs, updateListPrefs } from '../prefs/lists.ts';
import { autoCheckDue, busy, initialState, reduce, type ListsEvent, type ListsNet, type ListsState } from './machine.ts';
import { countChangedSources, runListCheck, adResultOf, type AdUpdateOutcome, type ListDeps, type TextFetch } from './check.ts';
import { setAppliedFile } from './store.ts';
import { configureListWork } from './native.ts';
import { refreshUboCatalog, startFilters } from '../filters/index.ts';
import type { SourcesFile } from './schema.ts';
import type { FeedFetch } from '../filters/uboCatalog.ts';

export { getAppliedFile, getListsVersion, subscribeLists, listTrackers, listSubtitleDisabled, listSubtitleMirrors, listSubtitleEntries } from './store.ts';

let state: ListsState = initialState;
const listeners = new Set<() => void>();
let started = false;

function emit() {
  listeners.forEach((l) => l());
}
function dispatch(e: ListsEvent): ListsState {
  const next = reduce(state, e);
  if (next !== state) {
    state = next;
    emit();
  }
  return state;
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function getListsState(): ListsState {
  return state;
}
export function useListsState(): ListsState {
  return useSyncExternalStore(subscribe, getListsState, getListsState);
}

const rules = () => {
  const n = settingsStore.getSettings().network;
  return { wifiOnly: n.wifiOnly, vpnOnly: n.vpnOnly };
};

async function readNet(): Promise<ListsNet | null> {
  try {
    const r = await maglevEngine.getUpdateNetwork();
    return r.ok ? { connected: r.connected, metered: r.metered, vpn: r.vpn } : null;
  } catch {
    return null;
  }
}

/**
 * Stores a verified file and applies it. Its `blocklistUrls` field is not read from 1.4 on: the filter lists replaced
 * the single block list, and an old signed file must not bring StevenBlack back as the default.
 */
function applyVerified(file: SourcesFile): number {
  const prefs = getListPrefs();
  const changed = countChangedSources(prefs.sourcesFile, file);
  updateListPrefs({ sourcesFile: file, appliedSerial: file.serial });
  setAppliedFile(file);
  return changed;
}

/** The filter lists' Update now, in the shape the lists check reports. */
async function updateFilterLists(): Promise<AdUpdateOutcome> {
  // uBlock Origin's catalog of lists renews with the lists. A failure leaves the copy in use and is not an update failure.
  await refreshUboCatalog(((url, init) => fetch(url, init as RequestInit)) as FeedFetch).catch(() => false);
  const res = await filtersUpdateNow();
  if (!res.ok) return { ok: false, code: res.code };
  switch (res.result.kind) {
    case 'upToDate':
      return { ok: true, changed: false };
    case 'stopped':
      // A switch gave the run up before it ended: nothing was checked, so the check isn't done and tries again.
      return { ok: false, code: 'INVALID_STATE' };
    case 'updated':
      return { ok: true, changed: true, domains: 0 };
    case 'refused':
      return { ok: false, code: 'LIST_INVALID' };
    default:
      return { ok: false, code: 'NETWORK' };
  }
}

const deps = (): ListDeps => ({
  now: () => Date.now(),
  fetch: ((url, init) => fetch(url, init as RequestInit)) as TextFetch,
  verify: (body, sig) => maglevEngine.verifyListSignature(body, sig),
  known: new Set(PROVIDERS.map((p) => p.id)),
  knownSubtitles: new Set(SUBTITLE_PROVIDERS.map((p) => p.id)),
  net: readNet,
  rules,
  appliedSerial: () => getListPrefs().appliedSerial,
  apply: applyVerified,
  // The machine already moved to Downloading. Native always sends conditional requests where they are safe.
  updateAdList: () => updateFilterLists(),
  dispatch,
  isBusy: () => busy(state),
  markChecked: (at) => updateListPrefs({ lastListCheckAt: at }),
});

/** "Check now": both lists, ignoring the 24 h gate. A metered link is allowed; the network rules still apply. */
export async function checkListsNow(): Promise<boolean> {
  return runListCheck(deps(), { manual: true });
}

async function onActive(): Promise<void> {
  if (busy(state)) return;
  const p = getListPrefs();
  if (!autoCheckDue({ now: Date.now(), lastListCheckAt: p.lastListCheckAt, autoCheck: p.listsAutoCheck })) return;
  // Blocked or offline: not a check yet, so the next time the app opens tries again instead of waiting 24 h.
  const net = await readNet();
  if (!net || !net.connected) return;
  const r = rules();
  if ((r.wifiOnly && net.metered) || (r.vpnOnly && !net.vpn)) return;
  await runListCheck(deps(), { manual: false });
}

let sentWork: string | null = null;

/** Sends "Update lists automatically" to the background job when it changed. */
export function syncListWork(): void {
  const enabled = getListPrefs().listsAutoCheck;
  const key = JSON.stringify(enabled);
  if (key === sentWork) return;
  sentWork = key;
  void configureListWork(enabled);
}

/** The "Update lists automatically" switch: saves it and turns the background job on or off with it. */
export function setListsAutoCheck(on: boolean): void {
  updateListPrefs({ listsAutoCheck: on });
  syncListWork();
}

/**
 * Called by `startUpdates` (utils/update/index.ts), so it shares that foreground hook but keeps its own gate and
 * prefs. Loads the stored file first, so search sees it before any check. Safe to call again.
 */
export function startListUpdates(): () => void {
  if (started) return () => {};
  started = true;
  setAppliedFile(getListPrefs().sourcesFile);
  syncListWork();
  const stopFilters = startFilters();
  if (AppState.currentState === 'active') void onActive();
  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'active') void onActive();
  });
  return () => {
    sub.remove();
    stopFilters();
    started = false;
  };
}
