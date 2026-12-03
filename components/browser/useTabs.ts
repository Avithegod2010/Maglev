import { useEffect, useSyncExternalStore } from 'react';
import { getHistoryWipeCount } from 'maglev-engine';
import type { TabsState } from '../../utils/browser/tabs';
import { tabStore } from '../../utils/browser/tabStore';
import { deleteSavedTabs, flushTabs, loadTabs, scheduleSaveTabs } from '../../utils/history';
import { getBrowserPrefs, subscribeBrowserPrefs } from '../../utils/prefs/browser';

// Bind the one store to the history database, the prefs and the native wipe counter, once per process.
tabStore.bind({
  load: loadTabs,
  scheduleSave: scheduleSaveTabs,
  flush: flushTabs,
  deleteSaved: deleteSavedTabs,
  saveHistory: () => getBrowserPrefs().saveHistory,
  isPrivate: () => getBrowserPrefs().privateBrowsing,
  isEphemeral: (id) => signInForTab(id) !== null,
  subscribePrefs: subscribeBrowserPrefs,
  wipeCount: getHistoryWipeCount,
});

/** Always the latest state, for callbacks that must not close over a render. */
const ref = {
  get current(): TabsState | null {
    return tabStore.getState();
  },
};

/**
 * Which tabs are sign-in tabs, and for which site. Kept beside the tab store, not in it: a sign-in tab is never saved
 * or restored (a restored one would have no bar and no cookie note), so it lives only as long as this process.
 * `main` is the tab Maglev opened; a `child` is a pop-up window it opened on a tap, which keeps the bar.
 */
type SignInTab = { site: string; child: boolean };
const signInTabs = new Map<string, SignInTab>();
const signInListeners = new Set<() => void>();
let signInVersion = 0;

function signInChanged(): void {
  signInVersion += 1;
  signInListeners.forEach((fn) => fn());
}

function subscribeSignIn(fn: () => void): () => void {
  signInListeners.add(fn);
  return () => signInListeners.delete(fn);
}

/** The site a tab signs in to, or null for an ordinary tab. Stable and callable from any handler. */
export function signInForTab(id: string): string | null {
  return signInTabs.get(id)?.site ?? null;
}

/** True for the tab Maglev opened, false for a pop-up child (which never takes a cookie note of its own). */
export function isMainSignInTab(id: string): boolean {
  const t = signInTabs.get(id);
  return !!t && !t.child;
}

/** The ids of every live sign-in tab for `site`, the main tab and its pop-up children. */
export function signInTabIds(site: string): string[] {
  return [...signInTabs].filter(([id, t]) => t.site === site && !!tabStore.getState()?.tabs.some((x) => x.id === id)).map(([id]) => id);
}

/** Forgets sign-in tabs that no longer exist (closed by Back, the switcher or a wipe). */
function pruneSignIn(): void {
  const st = tabStore.getState();
  if (!st) return;
  const alive = new Set(st.tabs.map((t) => t.id));
  let changed = false;
  for (const id of [...signInTabs.keys()]) {
    if (!alive.has(id)) {
      signInTabs.delete(id);
      changed = true;
    }
  }
  if (changed) signInChanged();
}
tabStore.subscribe(pruneSignIn);

/**
 * Opens the sign-in tab for `site`. One per site: when one exists it is focused and `reused` is true (the screen then
 * loads the sign-in page in it). The tab is always a normal one, whatever the private browsing setting says.
 */
function openSignIn(site: string, url: string): { id: string | null; reused: boolean; result: 'ok' | 'cap' } {
  const existing = [...signInTabs].find(([id, t]) => t.site === site && !t.child && tabStore.getState()?.tabs.some((x) => x.id === id));
  if (existing) {
    tabStore.update(existing[0], { url });
    tabStore.select(existing[0]);
    return { id: existing[0], reused: true, result: 'ok' };
  }
  const r = tabStore.open({ url });
  if (r.id) {
    signInTabs.set(r.id, { site, child: false });
    tabStore.resave();
    signInChanged();
  }
  return { id: r.id, reused: false, result: r.result };
}

/** A window a sign-in tab opened on a tap keeps the sign-in bar; any other new tab is an ordinary one. */
function openFromTab(opener: string, url: string): ReturnType<typeof tabStore.open> {
  const r = tabStore.open({ url, opener });
  const site = signInForTab(opener);
  if (r.id && site) {
    signInTabs.set(r.id, { site, child: true });
    tabStore.resave();
    signInChanged();
  }
  return r;
}

/** Closes every sign-in tab of `site` (all of them when `site` is null). */
function closeSignIn(site: string | null): void {
  for (const [id, t] of [...signInTabs]) if (site === null || t.site === site) tabStore.close(id);
  pruneSignIn();
}

const actions = {
  ref,
  openSignIn,
  openFromTab,
  closeSignIn,
  open: tabStore.open,
  select: tabStore.select,
  update: tabStore.update,
  close: tabStore.close,
  closeAll: tabStore.closeAll,
  undo: tabStore.undo,
};

/**
 * The tabs of every browser screen. The state lives in utils/browser/tabStore.ts and is shared by
 * the Browse tab and the /browser stack route; this hook only reads it and restores it the first time it is needed.
 */
export function useTabs() {
  const state = useSyncExternalStore(tabStore.subscribe, tabStore.getState, tabStore.getState);
  // Re-render when a tab becomes or stops being a sign-in tab.
  useSyncExternalStore(subscribeSignIn, () => signInVersion, () => signInVersion);
  useEffect(() => {
    void tabStore.ensureRestored();
    void tabStore.checkWipe();
    return () => {
      void tabStore.flush();
    };
  }, []);
  return { state, ...actions };
}
