/**
 * The site name Stats keeps for a download: the host and nothing else. No path, query, title or search words ever get here.
 * Hosts that only mean something on one network or device come back null, so a file from a home server never becomes a stat.
 */

const MAX_HOST = 253;
const LOCAL_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.localhost'];

function isPrivateV4(h: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    // Carrier-grade NAT addresses are only meaningful inside one network too.
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPrivateV6(h: string): boolean {
  if (h === '::1' || h === '::') return true;
  const first = h.split(':')[0];
  if (first === '') return false;
  const n = parseInt(first, 16);
  if (!Number.isFinite(n)) return false;
  // fc00::/7 (unique local) and fe80::/10 (link local).
  return (n & 0xfe00) === 0xfc00 || (n & 0xffc0) === 0xfe80;
}

/** True for a name that is an IP address (v4 or v6) rather than a domain. */
export function isIpHost(h: string): boolean {
  return h.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
}

/**
 * The host of an address, lowercased, without user name, port, one leading `www.` or `m.`, or a trailing dot.
 * Null when there is no host or it only means something on one network or device.
 */
export function siteHost(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url.trim());
  if (!m) return null;
  let host = m[1];
  const at = host.lastIndexOf('@');
  if (at >= 0) host = host.slice(at + 1);
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end < 0 ? '' : host.slice(1, end);
  } else {
    const colon = host.indexOf(':');
    if (colon >= 0) host = host.slice(0, colon);
  }
  host = host.toLowerCase().replace(/\.+$/, '');
  if (!host) return null;
  if (!isIpHost(host)) host = host.replace(/^(?:www|m)\./, '');
  if (!host) return null;
  if (host.includes(':') ? isPrivateV6(host) : isPrivateV4(host)) return null;
  if (!isIpHost(host)) {
    if (!host.includes('.')) return null;
    if (LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return null;
  }
  return host.slice(0, MAX_HOST);
}
