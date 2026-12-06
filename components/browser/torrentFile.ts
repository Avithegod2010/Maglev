/**
 * Fetches a .torrent link the browser caught into the app's cache folder, with the page's cookie, referer and user
 * agent (private trackers need the cookie). Returns the path for Add torrent, or null when the link did not give a
 * torrent file, so the caller falls back to the normal save sheet.
 *
 * The files made here are remembered in memory. Add torrent only deletes a file it finds in that list, and only when
 * it sits inside the cache folder, so a link from outside the app can never point the cleanup at another file.
 */
import { File, Paths } from 'expo-file-system';
import { fetch as streamingFetch } from 'expo/fetch';
import { buildDownloadHeaders, type HeaderTarget } from './downloadHeaders';
import { MAX_TORRENT_BYTES, isInsideDir, looksLikeTorrentFile, readCappedBody, torrentFetchHeaders } from './torrentLink';

/** Files this module wrote, with the link each came from (for "Save the .torrent file"). */
const owned = new Map<string, HeaderTarget>();

const toPath = (uri: string) => decodeURI(uri.replace(/^file:\/\//, ''));

/** The link a cached torrent came from, or undefined when this module did not make that file. */
export function cachedTorrentSource(path: string | null | undefined): HeaderTarget | undefined {
  return path ? owned.get(path) : undefined;
}

export async function fetchTorrentToCache(
  t: HeaderTarget,
  cookieFor: (url: string) => Promise<string | null | undefined>,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const headers = torrentFetchHeaders(await buildDownloadHeaders(t, cookieFor));
    // The cookie is set by hand, so the app's own cookie jar stays out of it.
    const res = await streamingFetch(t.url, { headers, credentials: 'omit', signal });
    if (!res.ok) return null;
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_TORRENT_BYTES) {
      void res.body?.cancel?.();
      return null;
    }
    // Streamed with a cap, because the length header can be missing or wrong.
    const bytes = await readCappedBody(res as never, MAX_TORRENT_BYTES);
    if (!bytes || !looksLikeTorrentFile(bytes)) return null;
    const rand = Math.random().toString(36).slice(2, 10);
    const file = new File(Paths.cache, `browser-${Date.now()}-${rand}.torrent`);
    file.write(bytes);
    const path = toPath(file.uri);
    owned.set(path, t);
    return path;
  } catch {
    return null;
  }
}

/** Removes a cached .torrent this module made, once it is added, the screen is closed or nobody wants it. Never throws. */
export function removeCachedTorrent(path: string | null | undefined): void {
  if (!path || !owned.has(path)) return;
  owned.delete(path);
  try {
    if (!isInsideDir(path, toPath(Paths.cache.uri))) return;
    const f = new File(`file://${encodeURI(path)}`);
    if (f.exists) f.delete();
  } catch {
    // Nothing to clean up if it is already gone.
  }
}
