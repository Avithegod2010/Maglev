/**
 * Fetches a .torrent link the browser caught into the app's cache folder, with the page's cookie, referer and user
 * agent (private trackers need the cookie). Returns the path for Add torrent, or null when the link did not give a
 * torrent file, so the caller falls back to the normal save sheet.
 */
import { File, Paths } from 'expo-file-system';
import { buildDownloadHeaders, type HeaderTarget } from './downloadHeaders';
import { MAX_TORRENT_BYTES, looksLikeTorrentFile, torrentFetchHeaders } from './torrentLink';

export async function fetchTorrentToCache(
  t: HeaderTarget,
  cookieFor: (url: string) => Promise<string | null | undefined>,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const headers = torrentFetchHeaders(await buildDownloadHeaders(t, cookieFor));
    // The cookie is set by hand, so the app's own cookie jar stays out of it.
    const res = await fetch(t.url, { headers, credentials: 'omit', signal });
    if (!res.ok) return null;
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_TORRENT_BYTES) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_TORRENT_BYTES || !looksLikeTorrentFile(bytes)) return null;
    const file = new File(Paths.cache, `browser-${Date.now()}.torrent`);
    file.write(bytes);
    return decodeURI(file.uri.replace(/^file:\/\//, ''));
  } catch {
    return null;
  }
}

/** Removes a cached .torrent once it is added or the screen is closed. Never throws. */
export function removeCachedTorrent(path: string | null | undefined): void {
  if (!path) return;
  try {
    const f = new File(`file://${encodeURI(path)}`);
    if (f.exists) f.delete();
  } catch {
    // Nothing to clean up if it is already gone.
  }
}
