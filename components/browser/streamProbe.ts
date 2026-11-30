/**
 * Reading a found stream with the right User-Agent.
 *
 * Some hosts tie a playlist link to the exact User-Agent their player page was served to, and refuse any other with
 * 401 or 403. The WebView's requests do not always show which one that was, so a found item carries a few candidates.
 * We try each once, stop at the first that answers, and keep that pair for the download. When all are refused we read
 * the player page once ourselves with one UA and try the link it hands out. Each round is bounded: at most
 * MAX_USER_AGENTS probes, one page read and one more probe.
 * The engine and the header builder are passed in so the function runs without React or native modules.
 */
import type { DownloadOptions, EngineResult, StreamProbe } from '../../modules/maglev-engine/src/MaglevEngine.types';
import type { FoundItem } from '../../modules/maglev-engine/src/MaglevBrowser';

/** The most User-Agent candidates tried in one round. */
export const MAX_STREAM_UAS = 3;

type Headers = NonNullable<DownloadOptions['headers']>;
export type StreamProbeResult = EngineResult<StreamProbe>;

export interface StreamProbeDeps {
  headersFor: (t: { url: string; pageUrl: string; userAgent: string; referer?: string | null }) => Promise<Headers>;
  probeStream: (url: string, options?: DownloadOptions) => Promise<StreamProbeResult>;
  resolveFreshStreamLink: (
    frameUrl: string,
    foundUrl: string,
    userAgent: string,
    options?: { cookie?: string | null; referer?: string | null },
  ) => Promise<EngineResult<{ url: string; userAgent: string }>>;
  cookieFor: (url: string) => Promise<string | null | undefined>;
}

/** The link and UA that were accepted (or the last answer when none was), to use again for the download. */
export interface StreamProbeOutcome {
  res: StreamProbeResult;
  url: string;
  userAgent: string;
}

/** The item's candidates, best first, then the WebView's own UA; deduped and capped. */
export function userAgentCandidates(item: Pick<FoundItem, 'userAgent' | 'userAgents'>, settingsUa: string): string[] {
  const out: string[] = [];
  for (const u of [...(item.userAgents ?? []), item.userAgent, settingsUa]) {
    const t = typeof u === 'string' ? u.trim() : '';
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_STREAM_UAS);
}

/** A 401 or 403: the server saw the request and said no, so another User-Agent may get a yes. */
export function isRefused(res: StreamProbeResult): boolean {
  if (res.ok) return false;
  return res.httpStatus === 401 || res.httpStatus === 403 || res.code === 'LINK_REFUSED' || res.code === 'AUTH_REQUIRED';
}

export async function probeStreamWithAgents(
  deps: StreamProbeDeps,
  t: { url: string; pageUrl: string; referer?: string | null; userAgents: string[]; settingsUa: string },
  /** True once the caller no longer wants the answer: no further request is made. */
  isStale: () => boolean = () => false,
): Promise<StreamProbeOutcome> {
  const agents = t.userAgents.slice(0, MAX_STREAM_UAS);
  const base = { pageUrl: t.pageUrl, referer: t.referer };
  const probeWith = async (url: string, userAgent: string): Promise<StreamProbeOutcome> => {
    const headers = await deps.headersFor({ url, userAgent, ...base });
    return { res: await deps.probeStream(url, { headers }), url, userAgent };
  };
  let last: StreamProbeOutcome | null = null;
  for (const ua of agents.length ? agents : [t.settingsUa]) {
    last = await probeWith(t.url, ua);
    if (last.res.ok || !isRefused(last.res) || isStale()) return last;
  }
  const failed = last as StreamProbeOutcome;
  // Every candidate was refused. One page read, with the one UA the app can name for sure.
  // The referer is the player frame, or only its origin when the playlist is on another site; then the native read
  // goes to the tab's page (passed as `referer`) and its iframes instead of the origin's home page.
  const frameUrl = t.referer || t.pageUrl;
  const ua = t.settingsUa || agents[agents.length - 1] || '';
  if (!frameUrl || !ua) return failed;
  const cookie = await deps.cookieFor(frameUrl);
  const fresh = await deps.resolveFreshStreamLink(frameUrl, t.url, ua, { cookie: cookie || null, referer: frameUrl === t.pageUrl ? null : t.pageUrl });
  if (isStale() || !fresh.ok) return failed;
  const second = await probeWith(fresh.url, fresh.userAgent || ua);
  return second.res.ok || isRefused(second.res) ? second : failed;
}
