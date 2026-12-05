/**
 * A link the browser downloads that is really a .torrent file. Pure (no React, no native modules), so scripts run it.
 * The browser hands such a link to Add torrent instead of saving the file, so the user never has to open it from Downloads.
 */

/** Largest .torrent file the browser reads. Real ones are a few hundred KB; this stops a huge file being held in memory. */
export const MAX_TORRENT_BYTES = 8 * 1024 * 1024;

const TORRENT_MIME = /^application\/x-bittorrent\b/i;

/** The path part of a URL, lower-cased, without the query or fragment. */
function pathOf(url: string): string {
  return (url ?? '').split(/[?#]/)[0].toLowerCase();
}

/**
 * True when the download is a .torrent: its address or its name (from Content-Disposition) ends in `.torrent`,
 * or the server called it `application/x-bittorrent`.
 */
export function isTorrentDownload(t: { url: string; name?: string | null; mime?: string | null }): boolean {
  if (t.mime && TORRENT_MIME.test(t.mime.trim())) return true;
  if (t.name && /\.torrent$/i.test(t.name.trim())) return true;
  return pathOf(t.url).endsWith('.torrent');
}

/** A .torrent file is a bencoded dictionary, so it starts with `d`. A sign-in page or an error page does not. */
export function looksLikeTorrentFile(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0x64;
}

/** The request headers for fetching the file the way the page did: cookie, referer, user agent. */
export function torrentFetchHeaders(h: { Cookie?: string; Referer?: string; 'User-Agent'?: string }): Record<string, string> {
  const out: Record<string, string> = { Accept: 'application/x-bittorrent, */*' };
  if (h.Cookie) out.Cookie = h.Cookie;
  if (h.Referer) out.Referer = h.Referer;
  if (h['User-Agent']) out['User-Agent'] = h['User-Agent'];
  return out;
}
