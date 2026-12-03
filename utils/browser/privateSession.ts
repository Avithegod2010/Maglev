/**
 * The process-wide private browsing session (see privateHosts.ts for what it does and cannot do).
 * Real pieces bound here: the kv store, the WebView cookie jar, the cache clear and Search's hosts.
 */
import { clearBrowserData, clearCookies, maglevEngine } from 'maglev-engine';
import { kvGet, kvSet } from '../prefs/kv';
import { getBrowserPrefs, updateBrowserPrefs } from '../prefs/browser';
import { getSearchPrefs } from '../prefs/search';
import { PROVIDERS } from '../search/aggregate';
import { createPrivateSession, searchKeepHosts } from './privateHosts';
import { noteBefore, parseSiteChoices, PRIVATE_SITE_CHOICES_KEY, restoreLists, type SiteChoiceRecord } from './privateSiteChoices';

/** Hosts to leave alone when expiring cookies: Search's sources and site checks. */
export function keepHosts(): string[] {
  const p = getSearchPrefs();
  const enabled = new Set(p.enabled);
  return searchKeepHosts({
    enabledProviders: PROVIDERS.filter((x) => enabled.has(x.id)),
    mirrorOverrides: Object.values(p.mirrorOverride ?? {}),
    torznabUrls: (p.torznab ?? []).map((t) => t.url),
    clearanceHosts: (p.clearances ?? []).map((c) => c.host),
  });
}

export const privateSession = createPrivateSession({
  kvGet,
  kvSet,
  clearCookies,
  clearCache: async () => {
    await clearBrowserData({ cookies: false, cache: true });
  },
  keepHosts,
  profilesIsolate: async () => {
    const r = await maglevEngine.browserPrivateIsolation();
    return r.ok && r.profiles;
  },
});

let siteChoices: SiteChoiceRecord | null = null;

function saveSiteChoices(rec: SiteChoiceRecord): void {
  try {
    kvSet(PRIVATE_SITE_CHOICES_KEY, JSON.stringify(rec));
  } catch {
    // Kept for this run only: the lists are still put back when the session ends in this run.
  }
}

/**
 * Call before changing a site's pop-up or ad choice. In a private tab with "Keep site choices" off, it saves what the
 * site had first. Does nothing otherwise.
 */
export function beforeSiteChoice(host: string, privateTab: boolean): void {
  const prefs = getBrowserPrefs();
  if (!privateTab || prefs.keepPrivateSiteChoices || !host) return;
  const rec = siteChoices ?? parseSiteChoices(kvGet(PRIVATE_SITE_CHOICES_KEY));
  const next = noteBefore(rec, host, prefs);
  if (next === rec) return;
  siteChoices = next;
  saveSiteChoices(next);
}

/** Puts every recorded site back and clears the record. Safe at any time; does nothing when it is empty. */
export function endPrivateSiteChoices(): void {
  const rec = siteChoices ?? parseSiteChoices(kvGet(PRIVATE_SITE_CHOICES_KEY));
  if (Object.keys(rec).length === 0) return;
  updateBrowserPrefs((p) => restoreLists(rec, p));
  siteChoices = {};
  saveSiteChoices({});
}
