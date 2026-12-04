import { addSiteHost, hostFrom, normalizeSiteHost, registrablePart, removeSiteHost } from './popups.ts';

/** Hosting providers whose subdomains are separate sites. Mirrors RegistrableHost.siteOf on Android. */
const SHARED_SUFFIXES = new Set([
        'github.io', 'gitlab.io', 'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev', 'herokuapp.com',
        'web.app', 'firebaseapp.com', 'blogspot.com', 'wordpress.com', 'tumblr.com', 'azurewebsites.net',
        'onrender.com', 'fly.dev', 'glitch.me', 'repl.co', 'surge.sh', 'neocities.org', 'bitbucket.io',
]);

export function redirectSiteKey(address: string): string {
  const host = hostFrom(address, true);
  const base = registrablePart(host);
  if (!SHARED_SUFFIXES.has(base)) return base;
  return host.split('.').filter(Boolean).slice(-(base.split('.').length + 1)).join('.');
}

export function setRedirectBlock(sites: string[], key: string, blocked: boolean): string[] {
  if (!key) return sites;
  return blocked ? [...new Set([...sites, key])] : sites.filter((site) => site !== key);
}

type PopupRules = { popupAllowHosts: string[]; popupBlockHosts: string[] };
type SiteRules = PopupRules & { redirectBlockHosts: string[] };
export type PopupOverride = 'default' | 'allow' | 'block';

export function configuredSiteHosts(prefs: SiteRules): string[] {
  return [...new Set([...prefs.popupAllowHosts, ...prefs.popupBlockHosts, ...prefs.redirectBlockHosts])].sort();
}

export function popupOverride(prefs: PopupRules, host: string): PopupOverride {
  const normalized = normalizeSiteHost(host);
  if (prefs.popupBlockHosts.includes(normalized)) return 'block';
  return prefs.popupAllowHosts.includes(normalized) ? 'allow' : 'default';
}

export function popupOverridePatch(prefs: PopupRules, host: string, mode: PopupOverride): PopupRules {
  const allow = removeSiteHost(prefs.popupAllowHosts, host);
  const block = removeSiteHost(prefs.popupBlockHosts, host);
  return {
    popupAllowHosts: mode === 'allow' ? addSiteHost(allow, host) : allow,
    popupBlockHosts: mode === 'block' ? addSiteHost(block, host) : block,
  };
}

export function hostFromAddress(raw: string): string {
  const match = /^(?:https?:\/\/)?(\[[a-f\d:.]+\]|[\w.-]+)(?::\d{1,5})?(?:[/?#][^\s\\]*)?$/i.exec(raw.trim());
  if (!match) return '';
  const host = hostFrom(match[1], true);
  return SHARED_SUFFIXES.has(registrablePart(host)) ? host : normalizeSiteHost(host);
}
