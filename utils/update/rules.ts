/**
 * Pure rules for the updater: what the network allows and
 * when an install is safe. No React Native imports, so Node tests run it.
 */

export interface UpdateNet {
  connected: boolean;
  /** Not NET_CAPABILITY_NOT_METERED. */
  metered: boolean;
  vpn: boolean;
}

/**
 * The automatic check and every automatic download. Same two settings search honours (Settings > Network):
 * Wi-Fi only blocks a metered link, VPN only blocks a link with no VPN. Offline blocks everything.
 */
export function networkAllows(net: UpdateNet | null, rules: { wifiOnly: boolean; vpnOnly: boolean }): boolean {
  if (!net || !net.connected) return false;
  if (rules.wifiOnly && net.metered) return false;
  if (rules.vpnOnly && !net.vpn) return false;
  return true;
}

/**
 * Which setting made networkAllows say no, so the screen can name it. Null when it is not a rule (offline, or the link
 * could not be read): there is no setting to point at then. Wi-Fi only is named first, as networkAllows checks it first.
 */
export function blockReason(net: UpdateNet | null, rules: { wifiOnly: boolean; vpnOnly: boolean }): 'wifiOnly' | 'vpnOnly' | null {
  if (!net || !net.connected) return null;
  if (rules.wifiOnly && net.metered) return 'wifiOnly';
  if (rules.vpnOnly && !net.vpn) return 'vpnOnly';
  return null;
}

/** The modes `download` and `auto` start without asking only on an unmetered link. */
export function autoDownloadAllowed(net: UpdateNet | null, rules: { wifiOnly: boolean; vpnOnly: boolean }): boolean {
  return networkAllows(net, rules) && net !== null && !net.metered;
}

const UPLOAD_QUIET_MS = 60_000;

export interface SafeFacts {
  now: number;
  /** Epoch ms of the last tick on which a torrent was uploading, or null. */
  lastUploadAt: number | null;
  torrents: ReadonlyArray<{ state: string; upBps?: number }>;
  downloads: ReadonlyArray<{ state: string }>;
  /** The in-app player screen is open (setPlayerOpen). Absent means closed. */
  playerOpen?: boolean;
}

/**
 * An install restarts the app, so `auto` installs silently only when:
 *  - no torrent is downloading (or moving files) or seeding with an upload in the last 60 s;
 *  - no plain or stream download is running.
 *  - the player screen isn't open.
 */
export function safeToInstall(f: SafeFacts): boolean {
  if (f.playerOpen) return false;
  if (f.torrents.some((t) => t.state === 'DOWNLOADING' || t.state === 'MOVING')) return false;
  if (f.torrents.some((t) => t.state === 'SEEDING' && (t.upBps ?? 0) > 0)) return false;
  if (f.lastUploadAt !== null && f.now - f.lastUploadAt < UPLOAD_QUIET_MS) return false;
  if (f.downloads.some((d) => d.state === 'downloading' || d.state === 'resolving' || d.state === 'verifying')) return false;
  return true;
}

/** Whether this tick shows upload, for the 60 s window. */
export function isUploading(torrents: ReadonlyArray<{ state: string; upBps?: number }>): boolean {
  return torrents.some((t) => (t.state === 'SEEDING' || t.state === 'DOWNLOADING') && (t.upBps ?? 0) > 0);
}

/**
 * Codes after which the file and the find are gone and the next check picks again, for a download or an install. The
 * card offers no "Try again" for them: the find it would retry no longer exists. UpdateInstallReceiver.kt keeps the same list.
 */
export const DROPS_FIND: readonly string[] = ['UPDATE_INVALID', 'CANT_INSTALL_HERE', 'UPDATE_PULLED', 'UPDATE_SUPERSEDED'];
export const dropsFind = (code: string): boolean => DROPS_FIND.includes(code);

/** Local time as `HH:mm`, for "Try again after 14:20." */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** A tapped Download that the network rules refuse: Wi-Fi only waits for Wi-Fi, anything else is a failure. */
export function blockedDownloadOutcome(reason: 'wifiOnly' | 'vpnOnly' | null): 'waitForWifi' | 'fail' {
  return reason === 'wifiOnly' ? 'waitForWifi' : 'fail';
}

/** How long Installing may go without a result before the card offers Install again. */
export const INSTALL_WAIT_MS = 2 * 60_000;

/**
 * On resume: an install with no live Android session did not finish. While Android says the session is live, a slow
 * install or a confirm screen is normal, so only a long silence ([INSTALL_LIVE_MAX_MS]) counts. When the session can't
 * be read at all, two minutes do.
 */
export function installStalled(args: { live: boolean | null; since: number | null; now: number }): boolean {
  if (args.live === false) return true;
  const waited = args.since !== null ? args.now - args.since : 0;
  // A session that stays live with no answer for half an hour is stuck too: Install tries again, over a fresh session.
  if (args.live === true) return waited >= INSTALL_LIVE_MAX_MS;
  return waited >= INSTALL_WAIT_MS;
}

/** The longest a live session may go without an answer before the card offers Install again. */
export const INSTALL_LIVE_MAX_MS = 30 * 60_000;

/** After these the find is gone and the next check picks again at once. Not UPDATE_INVALID: see [REFUSE_MS]. */
export const RECHECK_ON: readonly string[] = ['CANT_INSTALL_HERE', 'UPDATE_PULLED', 'UPDATE_SUPERSEDED'];

/**
 * A file that failed its checks (UPDATE_INVALID: wrong size or hash) is not remembered natively, so a check would find
 * the same release and download it again for ever. The refused hash is remembered here for a day: the automatic path
 * skips that exact file, and a manual check or a tap may still try it.
 */
export const REFUSE_MS = 24 * 60 * 60 * 1000;
export interface Refused {
  sha256: string;
  at: number;
}
export function isRefused(list: readonly Refused[], sha256: string, now: number): boolean {
  return list.some((r) => r.sha256 === sha256 && r.at <= now && now - r.at < REFUSE_MS);
}
/** Adds one refusal, drops expired ones, keeps the newest 8. */
export function addRefused(list: readonly Refused[], sha256: string, now: number): Refused[] {
  const live = list.filter((r) => r.sha256 !== sha256 && r.at <= now && now - r.at < REFUSE_MS);
  return [...live, { sha256, at: now }].slice(-8);
}
