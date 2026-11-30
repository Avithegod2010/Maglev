import { useEffect, useState } from 'react';
import type { DownloadOptions, FoundItem, StreamProbe } from 'maglev-engine';
import { isVideoSiteUrl } from '../../utils/videoSites';
import { createSizeProber, fetchContentLength, isProbeable, streamEstimate } from '../../utils/foundSize';
import { downloadHeaders } from './FoundDownload';

export interface FoundSize {
  /** Bytes, or null while unknown. */
  size: number | null;
  /** True when `size` comes from a stream manifest (bandwidth x duration). */
  estimate: boolean;
  /** The height of the quality the estimate is for. */
  height: number | null;
}

type ProbeStream = (url: string, options?: Pick<DownloadOptions, 'headers'>) => Promise<{ ok: boolean } & Partial<StreamProbe>>;

// One prober for the whole app: sizes are cached per address, three requests at a time.
const prober = createSizeProber();

const UNKNOWN: FoundSize = { size: null, estimate: false, height: null };

function sizeKey(item: Pick<FoundItem, 'stream' | 'url' | 'referer'>): string {
  return `${item.stream ? 's' : 'f'}:${item.url}\0${item.referer ?? ''}`;
}

/**
 * The size of a found file. Rows ask only when they are on screen. The engine's own size wins; then a HEAD
 * (or ranged GET) for a direct file, or the stream probe for HLS and DASH. Unknown stays unknown.
 */
export function useFoundSize(item: FoundItem, userAgent: string, probeStream: ProbeStream): FoundSize {
  const own = item.size != null && item.size > 0 ? item.size : null;
  const key = sizeKey(item);
  const [found, setFound] = useState<FoundSize>(() => prober.peek<FoundSize>(key) ?? UNKNOWN);

  useEffect(() => {
    // A video site's page (the tray's own "this page's video" entry) is HTML, never the file: its size would be wrong.
    if (own != null || !isProbeable(item.url) || isVideoSiteUrl(item.url)) return;
    let live = true;
    void prober
      .run<FoundSize>(key, async () => {
        const headers = await downloadHeaders({ url: item.url, pageUrl: item.pageUrl, referer: item.referer, userAgent: item.userAgent || userAgent });
        if (item.stream) {
          const res = await probeStream(item.url, { headers });
          const est = res.ok ? streamEstimate(res.variants ?? []) : null;
          return est ? { size: est.bytes, estimate: true, height: est.height } : UNKNOWN;
        }
        // A plain fetch takes string headers only: the per-host cookie list is for the engine's stream requests.
        const { Cookies: _perHost, ...plain } = headers;
        return { size: await fetchContentLength(item.url, plain as Record<string, string>), estimate: false, height: null };
      })
      .then((v) => live && setFound(v ?? UNKNOWN));
    return () => {
      live = false;
    };
  }, [key, own, item.url, item.pageUrl, item.referer, item.userAgent, item.stream, userAgent, probeStream]);

  return own != null ? { size: own, estimate: false, height: null } : found;
}

/** The size to count for a row right now: the engine's own, else an answer a row already probed. Null when unknown. */
export function knownSizeOf(item: FoundItem): number | null {
  if (item.size != null && item.size > 0) return item.size;
  const cached = prober.peek<FoundSize>(sizeKey(item));
  return cached?.size != null && cached.size > 0 ? cached.size : null;
}
