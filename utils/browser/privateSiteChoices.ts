/**
 * Site choices made in a private tab (pop-ups allowed or blocked, ads allowed, redirects blocked) are put back as they were when the
 * private session ends, unless "Keep site choices from private tabs" is on. Otherwise the saved lists would show which
 * sites someone visited privately.
 *
 * Before a site's first change in a private session, the entries of each list that cover that site are saved here.
 * When the session ends (private browsing turned off, the browser left, or the next start after a kill), every site
 * saved here gets exactly those entries back. The record is kept in the kv store so a kill can't lose it, and it holds
 * site names only. Pure functions here; the kv store and the prefs are bound in privateSession.ts.
 */
import type { BrowserPrefs } from '../prefs/browser';
import { normalizeRedirectPairs, type RedirectPair } from './redirects.ts';

export const PRIVATE_SITE_CHOICES_KEY = 'maglev.browser.privateSiteChoices.v1';

export type ListKey = 'popupAllowHosts' | 'popupBlockHosts' | 'allowAdsHosts' | 'redirectBlockHosts';
export const LISTS: readonly ListKey[] = ['popupAllowHosts', 'popupBlockHosts', 'allowAdsHosts', 'redirectBlockHosts'];

type SiteChoices = Pick<BrowserPrefs, ListKey | 'redirectAllowPairs'>;
type SavedSiteChoices = Record<ListKey, string[]> & { redirectAllowPairs?: RedirectPair[] };

/** For each site changed in the session: the entries and saved destinations that applied before the change. */
export type SiteChoiceRecord = Record<string, SavedSiteChoices>;

/** True when one site is the other or a parent of it (a list entry for example.com covers m.example.com). */
function related(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/**
 * Adds `host`'s current entries to the record, unless it is already there (the first state is the one to restore).
 *
 * An entry that also covers a site already in the record is left out: that site's record holds the entry as it was
 * before the session, and the entry may since have been changed in the private tab. Recording it again would bring a
 * private change back on restore (allow ads on m.example.com, then on example.com: example.com would remember the
 * m.example.com allowance as if it had always been there).
 */
export function noteBefore(record: SiteChoiceRecord, host: string, prefs: SiteChoices): SiteChoiceRecord {
  const h = host.toLowerCase();
  if (!h || record[h]) return record;
  const recorded = Object.keys(record);
  const before = {} as SavedSiteChoices;
  for (const k of LISTS) before[k] = (prefs[k] ?? []).filter((e) => related(e, h) && !recorded.some((r) => related(e, r)));
  const pairs = normalizeRedirectPairs(prefs.redirectAllowPairs, before.redirectBlockHosts);
  if (pairs.length) before.redirectAllowPairs = pairs;
  return { ...record, [h]: before };
}

/**
 * The lists with every recorded site put back: every entry related to any recorded site is dropped, then the saved
 * entries return. Dropping for all sites before adding any keeps one site's restore from undoing another's.
 */
export function restoreLists(record: SiteChoiceRecord, prefs: SiteChoices): SiteChoices {
  const hosts = Object.keys(record);
  const out = {} as SiteChoices;
  for (const k of LISTS) {
    const kept = (prefs[k] ?? []).filter((e) => !hosts.some((h) => related(e, h)));
    for (const h of hosts) for (const e of record[h][k] ?? []) if (!kept.includes(e)) kept.push(e);
    out[k] = kept;
  }
  const savedPairs = hosts.flatMap((host) => record[host].redirectAllowPairs ?? []);
  out.redirectAllowPairs = normalizeRedirectPairs([...(prefs.redirectAllowPairs ?? []), ...savedPairs], out.redirectBlockHosts);
  return out;
}

/** Reads a saved record; anything malformed is dropped. */
export function parseSiteChoices(raw: string | null): SiteChoiceRecord {
  try {
    const o = raw ? JSON.parse(raw) : null;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    const rec: SiteChoiceRecord = {};
    for (const [host, v] of Object.entries(o as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const source = v as Record<string, unknown>;
      const entry = {} as SavedSiteChoices;
      for (const k of LISTS) {
        const arr = source[k];
        entry[k] = Array.isArray(arr) ? arr.filter((e): e is string => typeof e === 'string') : [];
      }
      const pairs = normalizeRedirectPairs(source.redirectAllowPairs, entry.redirectBlockHosts);
      if (pairs.length) entry.redirectAllowPairs = pairs;
      rec[host] = entry;
    }
    return rec;
  } catch {
    return {};
  }
}
