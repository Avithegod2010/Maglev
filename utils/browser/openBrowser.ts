/**
 * The one way to open the browser. It goes to the Browse tab when that tab is
 * shown in the tab bar, so the tab set the user already has stays in one screen, and uses the /browser stack route
 * only when the tab is hidden. Params (`url`, `newTab`) reach the screen either way.
 */
import { visibleTabs } from '../../components/tabs/tabPrefs.ts';
import { getTabPrefs } from '../../components/tabs/tabPrefsStore.ts';

/**
 * `newTab` always opens the url in a new tab, even when the current tab is blank. `relink` is the id of a download
 * waiting for a new link from this page ("Get a new link from the page"); `relinkResume` runs it again once it has one.
 * Both live only in the screen's memory, so a restart of Maglev ends the hand-off and the download stays as it was.
 */
export type OpenBrowserParams = { url?: string; newTab?: boolean; relink?: string; relinkResume?: boolean };
export type OpenBrowserMode = 'push' | 'replace' | 'dismissTo';

/** The slice of the expo-router `router` this needs. */
export interface BrowserRouter {
  push(href: any): void;
  replace(href: any): void;
  navigate(href: any): void;
  dismissTo(href: any): void;
}

/** True when Browse is in the tab bar right now. */
const browseTabShown = (): boolean => visibleTabs(getTabPrefs(), { assistantEnabled: false }).includes('browse');

let openCounter = 0;

export function openBrowser(router: BrowserRouter, params?: OpenBrowserParams, mode: OpenBrowserMode = 'push'): void {
  const clean: Record<string, string> = {};
  if (params?.url) clean.url = params.url;
  const has = Object.keys(clean).length > 0;
  if (has) {
    // A fresh `open` value each time, so opening the same address again still reaches the mounted screen.
    clean.open = `${Date.now().toString(36)}-${++openCounter}`;
    if (params?.newTab && clean.url) clean.newTab = '1';
    // Every open says whether it is a hand-off, so an earlier one never carries over to this page.
    clean.relink = params?.relink ?? '';
    if (params?.relink && params.relinkResume) clean.relinkResume = '1';
  }
  if (browseTabShown()) {
    router.navigate(has ? { pathname: '/browse', params: clean } : '/browse');
    return;
  }
  const href = has ? { pathname: '/browser', params: clean } : '/browser';
  router[mode](href);
}
