/**
 * The headers a found file or stream is downloaded with. Pure (the cookie reader is passed in), so scripts run it
 * without React or native modules.
 */
import { hostOf } from '../../utils/browserUrl.ts';

export interface HeaderTarget {
  url: string;
  pageUrl: string;
  userAgent: string;
  referer?: string | null;
}

export interface HeaderMap {
  Cookie?: string;
  Cookies?: { host: string; cookie: string }[];
  Referer?: string;
  Origin?: string;
  'User-Agent'?: string;
}

/** "https://host" for a page link, or '' when it has none. */
export function originOf(url: string): string {
  const m = /^(https?:\/\/(?:[^/?#@]*@)?(?:\[[^\]]+\]|[^/?#]+))/i.exec((url ?? '').trim());
  return m ? m[1].replace(/\/\/[^/@]*@/, '//') : '';
}

/**
 * Headers that make the download look like the request the WebView actually sent: the cookies, the referer and the
 * user agent. `Cookie` is the target link's own cookie; `Cookies` holds the WebView jar's cookies per host (link,
 * request referer, and outer page), and the engine sends each host its own on every request.
 *
 * `Origin` is left out unless `stream` is set. A browser does not send it on a plain media or file request, and a
 * server that sees it there may refuse the request as a cross-site fetch. A stream's playlist, key and segment
 * requests are script fetches in the page's own player, which always send it, and some hosts check it.
 */
export async function buildDownloadHeaders(
  t: HeaderTarget,
  cookieFor: (url: string) => Promise<string | null | undefined>,
  opts: { stream?: boolean } = {},
): Promise<HeaderMap> {
  const headers: HeaderMap = {};
  const cookie = await cookieFor(t.url);
  if (cookie) headers.Cookie = cookie;
  const cookies: { host: string; cookie: string }[] = [];
  const seen = new Set<string>();
  // Include the request's own referer host (for example an embedded player iframe) alongside url and pageUrl.
  for (const u of [t.url, t.referer, t.pageUrl]) {
    if (!u) continue;
    const host = hostOf(u);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    const c = u === t.url ? cookie : await cookieFor(u);
    if (c) cookies.push({ host, cookie: c });
  }
  if (cookies.length) headers.Cookies = cookies;
  // Cross-origin iframe players send the iframe's own Referer/Origin, never the outer page's.
  const referer = t.referer || t.pageUrl;
  if (referer) {
    headers.Referer = referer;
    if (opts.stream) {
      const origin = originOf(referer);
      if (origin) headers.Origin = origin;
    }
  }
  if (t.userAgent) headers['User-Agent'] = t.userAgent;
  return headers;
}
