import { hostOf } from '../browserUrl.ts';

export type BlockedRedirect = { url: string; sourceUrl: string; canOpenOnce: boolean };

export const redirectAttemptKey = (attempt: BlockedRedirect): string =>
  JSON.stringify([hostOf(attempt.sourceUrl), attempt.url, attempt.canOpenOnce]);

/** A noisy page can't grow the list or its scan without bound; the oldest attempts drop first. */
export const MAX_BLOCKED_REDIRECTS = 20;

/** Keep earlier row positions and object identities when a page repeats an attempt. */
export function appendBlockedRedirect(
  attempts: readonly BlockedRedirect[],
  attempt: BlockedRedirect,
): readonly BlockedRedirect[] {
  const key = redirectAttemptKey(attempt);
  if (attempts.some((entry) => redirectAttemptKey(entry) === key)) return attempts;
  return [...attempts, attempt].slice(-MAX_BLOCKED_REDIRECTS);
}

export function redirectRows(attempts: readonly BlockedRedirect[], appLabel: string) {
  const hostCounts = new Map<string, number>();
  const pathCounts = new Map<string, number>();
  const urlCounts = new Map<string, number>();
  const rows = attempts.map((attempt) => {
    const host = hostOf(attempt.url);
    const address = host ? /^https?:\/\/(?:[^/?#@]*@)?([^/?#]+)(.*)$/i.exec(attempt.url.trim()) : null;
    const title = address?.[1].toLowerCase() || host || appLabel;
    const suffix = address?.[2] ?? '';
    const tailIndex = suffix.search(/[?#]/);
    const tail = tailIndex < 0 ? '' : suffix.slice(tailIndex);
    const pathname = address ? suffix.slice(0, suffix.length - tail.length) || '/' : '';
    const pathKey = title + pathname;
    hostCounts.set(title, (hostCounts.get(title) ?? 0) + 1);
    pathCounts.set(pathKey, (pathCounts.get(pathKey) ?? 0) + 1);
    urlCounts.set(attempt.url, (urlCounts.get(attempt.url) ?? 0) + 1);
    return { attempt, title, tail, pathname, pathKey };
  });
  return rows.map(({ attempt, title, tail, pathname, pathKey }) => {
    const sameHost = (hostCounts.get(title) ?? 0) > 1;
    const samePath = (pathCounts.get(pathKey) ?? 0) > 1;
    const detail = pathname && sameHost ? pathname + (samePath ? tail : '') : undefined;
    const source = (urlCounts.get(attempt.url) ?? 0) > 1 ? hostOf(attempt.sourceUrl) : undefined;
    return { attempt, key: redirectAttemptKey(attempt), title, detail, source };
  });
}
