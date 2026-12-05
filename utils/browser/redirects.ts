import { hostFrom } from './popups.ts';
import { redirectSiteKey } from './siteRules.ts';

export type RedirectPair = [source: string, destination: string];

/** A leading "www." is the same place to a person, so a saved pair matches with or without it. Mirrors NavRules.allowsRedirect. */
export function redirectHostKey(host: string): string {
  return host.replace(/^www\./, '');
}

export function sameRedirectPair(a: readonly string[], b: readonly string[]): boolean {
  return redirectHostKey(a[0]) === redirectHostKey(b[0]) && redirectHostKey(a[1]) === redirectHostKey(b[1]);
}

const BASE = 36, T_MIN = 1, T_MAX = 26, SKEW = 38, DAMP = 700;

function adapt(delta: number, points: number, first: boolean): number {
  let d = Math.floor(delta / (first ? DAMP : 2));
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) { d = Math.floor(d / (BASE - T_MIN)); k += BASE; }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

const digit = (n: number) => String.fromCharCode(n < 26 ? n + 97 : n + 22);

/** One label to the ASCII form the web uses (RFC 3492), because WebView reports hosts that way. */
function punycodeLabel(label: string): string {
  const cps = Array.from(label.normalize('NFC')).map((c) => c.codePointAt(0) as number);
  if (cps.every((c) => c < 128)) return label;
  let out = cps.filter((c) => c < 128).map((c) => String.fromCharCode(c)).join('');
  const basic = out.length;
  let handled = basic, n = 128, delta = 0, bias = 72;
  if (basic) out += '-';
  while (handled < cps.length) {
    const m = Math.min(...cps.filter((c) => c >= n));
    delta += (m - n) * (handled + 1);
    n = m;
    for (const c of cps) {
      if (c < n) delta++;
      if (c === n) {
        let q = delta;
        for (let k = BASE; ; k += BASE) {
          const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
          if (q < t) break;
          out += digit(t + ((q - t) % (BASE - t)));
          q = Math.floor((q - t) / (BASE - t));
        }
        out += digit(q);
        bias = adapt(delta, handled + 1, handled === basic);
        delta = 0;
        handled++;
      }
    }
    delta++;
    n++;
  }
  return 'xn--' + out;
}

/** Turns the host of a typed address into its ASCII form, so a name in another script can be matched and saved. */
export function asciiAddress(raw: string): string {
  return raw.trim().replace(/^((?:[a-z][a-z0-9+.-]*:\/\/)?)([^/?#:@\s]+)/i, (_m, scheme: string, host: string) =>
    scheme + host.split('.').map((l) => punycodeLabel(l.toLowerCase())).join('.'));
}

export function redirectPair(source: string, destination: string): RedirectPair | null {
  const from = hostFrom(source, true);
  const to = hostFrom(destination, true);
  return from && to && redirectSiteKey(from) !== redirectSiteKey(to) ? [from, to] : null;
}

export function normalizeRedirectPairs(raw: unknown, blocked: readonly string[]): RedirectPair[] {
  if (!Array.isArray(raw)) return [];
  const pairs: RedirectPair[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') continue;
    const pair = redirectPair(entry[0], entry[1]);
    if (pair && blocked.includes(redirectSiteKey(pair[0])) && !pairs.some((p) => sameRedirectPair(p, pair))) {
      pairs.push(pair);
    }
  }
  return pairs;
}
