/**
 * What a stopped debrid job says and offers, per error code.
 * Pure: no React. Rust picks the code; these are the words. A code the app doesn't know reads as `DEBRID_UNKNOWN`.
 * Every code has a way out, and every stopped job can fall back to Download directly.
 */
import type { DebridCode, DebridService } from 'maglev-engine';

export type DebridErrorAction =
  | 'signInAgain'
  | 'tryAgain'
  | 'downloadWithMaglev'
  | 'remove'
  | 'disconnect'
  | 'sendAgain';

export interface DebridErrorCopy {
  title: string;
  body: string;
  /** In the order they are shown. */
  actions: DebridErrorAction[];
}

export const DEBRID_NAMES: Record<DebridService, string> = {
  torbox: 'TorBox',
  alldebrid: 'AllDebrid',
  realdebrid: 'Real-Debrid',
  offcloud: 'Offcloud',
};

/**
 * Every service is marked Experimental: each needs a paid plan with that service, and none has been proven across
 * account types. TorBox's Free plan is refused every app call, which only a real account showed.
 */
export const DEBRID_EXPERIMENTAL: ReadonlySet<DebridService> = new Set<DebridService>(['torbox', 'alldebrid', 'realdebrid', 'offcloud']);

export const isExperimentalService = (service: DebridService): boolean => DEBRID_EXPERIMENTAL.has(service);

const CODES: ReadonlySet<string> = new Set<DebridCode>([
  'DEBRID_SIGN_IN', 'DEBRID_CONFIRM', 'DEBRID_ACCOUNT_CLOSED', 'DEBRID_PLAN', 'DEBRID_PLAN_NO_APPS', 'DEBRID_TOO_LARGE', 'DEBRID_LIMIT', 'DEBRID_QUOTA', 'DEBRID_UNAVAILABLE',
  'DEBRID_FAILED', 'DEBRID_REFUSED', 'DEBRID_NETWORK_REFUSED', 'DEBRID_GONE', 'DEBRID_OTHER_ACCOUNT', 'DEBRID_UNKNOWN',
]);

export function isDebridCode(code: string): code is DebridCode {
  return CODES.has(code);
}

/**
 * `vpnOnly`: the user's VPN only setting is on, which changes what a refused network should try. `freePlan`: the
 * service's account is on its Free plan, which is when the size cap is worth naming.
 */
export function debridErrorCopy(code: string, service: DebridService, opts: { vpnOnly?: boolean; freePlan?: boolean } = {}): DebridErrorCopy {
  const n = DEBRID_NAMES[service];
  const c: DebridCode = isDebridCode(code) ? code : 'DEBRID_UNKNOWN';
  switch (c) {
    case 'DEBRID_SIGN_IN':
      return { title: `${n} signed you out`, body: 'Sign in again to keep going.', actions: ['signInAgain', 'downloadWithMaglev'] };
    case 'DEBRID_CONFIRM':
      return {
        title: `${n} wants to confirm this sign-in`,
        body: `Open the email ${n} sent you, then try again.`,
        actions: ['tryAgain', 'downloadWithMaglev'],
      };
    case 'DEBRID_ACCOUNT_CLOSED':
      return { title: `${n} has closed this account`, body: 'Disconnect it, or download it directly instead.', actions: ['disconnect', 'downloadWithMaglev'] };
    case 'DEBRID_PLAN':
      return { title: `Your ${n} plan doesn't allow this`, body: 'Download it directly instead.', actions: ['downloadWithMaglev', 'remove'] };
    case 'DEBRID_PLAN_NO_APPS':
      return {
        title: `Your ${n} plan can't be used from apps`,
        body: `Download it directly, or switch to a paid ${n} plan.`,
        actions: ['downloadWithMaglev', 'remove'],
      };
    case 'DEBRID_TOO_LARGE':
      return {
        title: `Too big for your ${n} plan`,
        body: opts.freePlan
          ? `${n} Free accounts take torrents up to 10 GB. Download it directly, or use a paid ${n} plan.`
          : `This torrent is over your ${n} plan's size limit. Download it directly instead.`,
        actions: ['downloadWithMaglev', 'remove'],
      };
    case 'DEBRID_LIMIT':
      return {
        title: `Your ${n} account is full`,
        body: 'All its active downloads are in use. Try again when one finishes.',
        actions: ['tryAgain', 'downloadWithMaglev'],
      };
    case 'DEBRID_QUOTA':
      return { title: `You've used today's ${n} download allowance`, body: 'Try again later, or download it directly.', actions: ['tryAgain', 'downloadWithMaglev'] };
    case 'DEBRID_UNAVAILABLE':
      return { title: `${n} isn't answering`, body: 'Maglev will try again by itself.', actions: ['downloadWithMaglev'] };
    case 'DEBRID_FAILED':
      return { title: `${n} couldn't fetch this torrent`, body: 'It may have no one sharing it.', actions: ['downloadWithMaglev', 'remove'] };
    case 'DEBRID_REFUSED':
      return { title: `${n} refused this torrent`, body: 'Download it directly instead.', actions: ['downloadWithMaglev', 'remove'] };
    case 'DEBRID_NETWORK_REFUSED':
      return {
        title: `${n} doesn't allow this network`,
        body: opts.vpnOnly
          ? "Maglev's VPN only setting keeps you on a VPN. Download it directly instead."
          : 'Turn off your VPN or try another network.',
        actions: ['tryAgain', 'downloadWithMaglev'],
      };
    case 'DEBRID_GONE':
      return { title: `This torrent is no longer on ${n}`, body: 'It was removed there.', actions: ['sendAgain', 'downloadWithMaglev', 'remove'] };
    case 'DEBRID_OTHER_ACCOUNT':
      return { title: `This was sent with another ${n} account`, body: 'Send it again with the account you use now.', actions: ['sendAgain', 'remove'] };
    case 'DEBRID_UNKNOWN':
    default:
      return { title: `${n} had a problem`, body: 'Something went wrong. Try again, or download it directly.', actions: ['tryAgain', 'downloadWithMaglev'] };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Transfers row and detail screen. Words only; the phase logic is in components/transfers/model.ts.
// ---------------------------------------------------------------------------------------------------------------------

/** What a debrid row or the detail screen can offer. The label is `debridActionLabel`. */
export type DebridRowActionKind =
  | 'fetch'
  | 'maglev'
  | 'remove'
  | 'retry'
  | 'chooseFiles'
  | 'downloadAll'
  | 'pause'
  | 'resume'
  | 'signIn'
  | 'resend'
  | 'disconnect'
  | 'open'
  | 'openFolder'
  | 'share';

/** The error table's action names, as row actions. */
export const ERROR_ACTION_KIND: Record<DebridErrorAction, DebridRowActionKind> = {
  signInAgain: 'signIn',
  tryAgain: 'retry',
  downloadWithMaglev: 'maglev',
  remove: 'remove',
  disconnect: 'disconnect',
  sendAgain: 'resend',
};

export function debridActionLabel(kind: DebridRowActionKind, service: DebridService): string {
  switch (kind) {
    case 'fetch':
      return `Fetch it on ${DEBRID_NAMES[service]}`;
    case 'maglev':
      return 'Download directly';
    case 'remove':
      return 'Remove';
    case 'retry':
      return 'Try again';
    case 'chooseFiles':
      return 'Choose files';
    case 'downloadAll':
      return 'Download all';
    case 'pause':
      return 'Pause';
    case 'resume':
      return 'Resume';
    case 'signIn':
      return 'Sign in again';
    case 'resend':
      return 'Send again';
    case 'disconnect':
      return 'Disconnect';
    case 'open':
      return 'Open';
    case 'openFolder':
      return 'Open folder';
    case 'share':
      return 'Share';
  }
}

/** The status line of a row, one phrase per phase (the error table has the rest). */
export const debridRowCopy = {
  via: (service: DebridService) => `via ${DEBRID_NAMES[service]}`,
  checking: (service: DebridService) => `Checking ${DEBRID_NAMES[service]}`,
  adding: (service: DebridService) => `Sending to ${DEBRID_NAMES[service]}`,
  ask: (service: DebridService) => `${DEBRID_NAMES[service]} doesn't have this yet`,
  limit: (service: DebridService) => `Your ${DEBRID_NAMES[service]} account is full`,
  fetching: (service: DebridService) => `${DEBRID_NAMES[service]} is fetching it`,
  noPeers: (service: DebridService) => `${DEBRID_NAMES[service]} can't find anyone sharing this yet`,
  /** A torrent that was already on the account waits for its owner to pick the files there. Maglev doesn't pick for them. */
  chooseOnService: (service: DebridService) => `Choose the files on ${DEBRID_NAMES[service]} first`,
  choose: (service: DebridService) => `Ready on ${DEBRID_NAMES[service]} · Choose files`,
  ready: (service: DebridService) => `Getting a link from ${DEBRID_NAMES[service]}`,
  freshLink: (service: DebridService | null) => (service ? `Getting a fresh link from ${DEBRID_NAMES[service]}` : 'Getting a fresh link'),
  signIn: (service: DebridService) => `Sign in to ${DEBRID_NAMES[service]} again`,
  failed: (service: DebridService) => `${DEBRID_NAMES[service]} couldn't fetch this`,
  removing: (service: DebridService) => `Removing from ${DEBRID_NAMES[service]}`,
  done: 'Downloaded',
  paused: 'Paused',
  /** The phone is offline: the transfer waits for its link to come back, nothing is wrong. */
  offline: 'Waiting for a connection',
  /** "TorBox isn't answering. Trying again in 2 min." `retryAtMs` is the next try; whole minutes, at least 1. */
  notAnswering: (service: DebridService, retryAtMs: number | null, nowMs: number) => {
    const n = DEBRID_NAMES[service];
    if (retryAtMs == null) return `${n} isn't answering`;
    const mins = Math.max(1, Math.ceil((retryAtMs - nowMs) / 60_000));
    return `${n} isn't answering. Trying again in ${mins} min.`;
  },
};

/** The detail screen. */
export const debridDetailCopy = {
  /** Before the engine's first list after a cold start (a notification tap): the job may well be there. */
  loading: 'Loading…',
  missingTitle: 'This transfer is gone',
  missingBody: 'It may have been removed.',
  back: 'Back to transfers',
  filesHeading: 'Files',
  noFiles: 'The file list shows up once the service has the torrent.',
  askBody: (service: DebridService) => `${DEBRID_NAMES[service]} can fetch it for you, which uses one of your active downloads there. Or download it directly from people sharing it.`,
  chooseTitle: 'Choose files',
  chooseHint: 'Pick what to download. The rest stays on the service.',
  chooseStart: (count: number, bytes: string) => (count === 0 ? 'Select a file to start' : `Start download · ${bytes}`),
  allNone: { all: 'All', none: 'None' },
  copyMagnet: 'Copy magnet link',
  magnetCopied: 'Magnet link copied',
  magnetFailed: "Couldn't copy the magnet link",
  removeTitle: 'Remove this transfer?',
  removeAlso: (service: DebridService) => `It's also removed from ${DEBRID_NAMES[service]}.`,
  /** The torrent was already on the service before Maglev sent it, so Remove leaves that copy alone. */
  removeStays: (service: DebridService) => `It stays on ${DEBRID_NAMES[service]}, because it was there before you sent it.`,
  removeKeep: 'Remove (keep files)',
  removeDelete: 'Remove and delete files',
  stillOnService: (service: DebridService) => `It's still on ${DEBRID_NAMES[service]}.`,
  openService: (service: DebridService) => `Open ${DEBRID_NAMES[service]}`,
  archives: (n: number, ext: string) => `Saved as they came: ${n} ${ext} ${n === 1 ? 'file' : 'files'}.`,
  fileSkipped: 'Not downloading',
  fileWaiting: 'Waiting for a link',
  handedToMaglev: 'Downloading directly.',
  actionFailed: "Couldn't do that. Try again.",
  viaLine: (service: DebridService) => `via ${DEBRID_NAMES[service]}`,
};

/**
 * The line on the Remove sheet about the service's copy: a torrent Maglev put there comes off again (until the job is
 * over); one that was already there stays. Null when an older engine did not say, or nothing is left to say.
 */
export function debridRemoveNote(job: { service: DebridService; phase: string; addedByMaglev?: boolean }): string | null {
  if (job.addedByMaglev === true) return job.phase !== 'done' ? debridDetailCopy.removeAlso(job.service) : null;
  if (job.addedByMaglev === false) return debridDetailCopy.removeStays(job.service);
  return null;
}

/** Service sites the detail screen can open ("It's still on TorBox"). Plain pages, no account data. */
export const DEBRID_SITES: Record<DebridService, string> = {
  torbox: 'https://torbox.app',
  alldebrid: 'https://alldebrid.com',
  realdebrid: 'https://real-debrid.com',
  offcloud: 'https://offcloud.com',
};

/** What a failed call says: the error table's title for a debrid code, else the plain "couldn't do that". Never the engine's own text. */
export function debridFailText(code: string | undefined, service: DebridService): string {
  return code && isDebridCode(code) ? debridErrorCopy(code, service).title : debridDetailCopy.actionFailed;
}
