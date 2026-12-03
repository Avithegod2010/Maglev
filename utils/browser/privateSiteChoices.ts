/**
 * Site choices made in a private tab (pop-ups allowed or blocked, ads allowed) are put back as they were when the
 * private session ends, unless "Keep site choices from private tabs" is on. Otherwise the saved lists would show which
 * sites someone visited privately.
 *
 * Before a site's first change in a private session, the entries of each list that cover that site are saved here.
 * When the session ends (private browsing turned off, the browser left, or the next start after a kill), every site
 * saved here gets exactly those entries back. The record is kept in the kv store so a kill can't lose it, and it holds
 * site names only. Pure functions here; the kv store and the prefs are bound in privateSession.ts.
 */
import type { BrowserPrefs } from '../prefs/browser';

export const PRIVATE_SITE_CHOICES_KEY = 'maglev.browser.privateSiteChoices.v1';

export type ListKey = 'popupAllowHosts' | 'popupBlockHosts' | 'allowAdsHosts';
export const LISTS: readonly ListKey[] = ['popupAllowHosts', 'popupBlockHosts', 'allowAdsHosts'];

/** For each site changed in the session: the entries of each list that covered it before the change. */
export type SiteChoiceRecord = Record<string, Record<ListKey, string[]>>;

/** True when one site is the other or a parent of it (a list entry for example.com covers m.example.com). */
function related(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/** Adds `host`'s current entries to the record, unless it is already there (the first state is the one to restore). */
export function noteBefore(record: SiteChoiceRecord, host: string, prefs: Pick<BrowserPrefs, ListKey>): SiteChoiceRecord {
  const h = host.toLowerCase();
  if (!h || record[h]) return record;
  const before = {} as Record<ListKey, string[]>;
  for (const k of LISTS) before[k] = prefs[k].filter((e) => related(e, h));
  return { ...record, [h]: before };
}

/** The lists with every recorded site put back: entries related to it are dropped, then its saved entries return. */
export function restoreLists(record: SiteChoiceRecord, prefs: Pick<BrowserPrefs, ListKey>): Pick<BrowserPrefs, ListKey> {
  const out = { popupAllowHosts: [...prefs.popupAllowHosts], popupBlockHosts: [...prefs.popupBlockHosts], allowAdsHosts: [...prefs.allowAdsHosts] };
  for (const [host, before] of Object.entries(record)) {
    for (const k of LISTS) {
      const kept = out[k].filter((e) => !related(e, host));
      for (const e of before[k] ?? []) if (!kept.includes(e)) kept.push(e);
      out[k] = kept;
    }
  }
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
      const entry = {} as Record<ListKey, string[]>;
      for (const k of LISTS) {
        const arr = (v as Record<string, unknown>)[k];
        entry[k] = Array.isArray(arr) ? arr.filter((e): e is string => typeof e === 'string') : [];
      }
      rec[host] = entry;
    }
    return rec;
  } catch {
    return {};
  }
}
