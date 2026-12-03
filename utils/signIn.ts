// Sign-in for video sites: what the error block offers, where the sign-in tab opens, and the words for a site's status.
// Pure helpers (plain node can import this file). The screens draw the block; every word comes from `signInCopy`
// and the error's code, never from an engine message.
import { notices, signInCopy } from '../constants/copy.ts';
import type { SignInStatus, SignInStatusWord } from '../modules/maglev-engine/src/MaglevEngine.types.ts';
import { videoSiteErrorMessage, type VideoSiteErrorDetails } from './videoSites.ts';

/** The five places a sign-in block can send the person (each button's `id`). */
export type SignInButtonId =
  | 'signIn' // open the sign-in tab (Sign in to {site})
  | 'tryWithAccount' // read again with `signIn: 'on'` and `fresh: true`
  | 'anotherAccount' // open the sign-in tab (Sign in with another account)
  | 'otherWays' // Settings → Sites that use your account, Other ways to sign in open
  | 'openCookiesFile' // the same page; for a file that has nothing for the site, or can't be read
  | 'openSettings' // Settings → Browser → Privacy and site data
  | 'retry' // read again with the same account (`signIn: 'auto'`, `fresh: true`)
  | 'close';

export interface SignInButton {
  id: SignInButtonId;
  label: string;
  /** The first button of a block is filled. */
  primary: boolean;
  /** Small text under the button (only Sign in to {site} and Other ways to sign in have one). */
  caption?: string;
}

export type SignInIcon = 'lock' | 'clock' | 'warning';

/** What the error block draws. `a11yLabel` is built from the same words as the visible text (never an engine message). */
export interface SignInBlockModel {
  icon: SignInIcon;
  title: string;
  body: string;
  /** "Signed in to {site}", shown between the body and the buttons when Maglev knows you're signed in. */
  signedInLine: string | null;
  buttons: SignInButton[];
  /**
   * The `signIn` button, or Sign in with another account, opens the "Private browsing is on" dialog first (a fallback
   * phone with private browsing on): `signInCopy.privateSignInTitle` and `privateSignInBody`, with Close and Open settings.
   */
  askPrivateFirst: boolean;
  a11yLabel: string;
}

/** True for the codes that carry sign-in rules. */
export function isSignInCode(code: string | null | undefined): boolean {
  switch (code) {
    case 'SITE_NEEDS_LOGIN':
    case 'SITE_SIGN_IN_REFUSED':
    case 'SITE_BLOCKED_WITH_SIGN_IN':
    case 'SITE_RATE_LIMITED':
    case 'SIGN_IN_PRIVATE':
    case 'SIGN_IN_BROWSER_UNSUPPORTED':
    case 'SIGN_IN_MISSING':
    case 'SIGN_IN_FILE_UNREADABLE':
    case 'SIGN_IN_UNAVAILABLE':
      return true;
    default:
      return false;
  }
}

/**
 * The line for a download that failed to start: a sign-in or video-site code gets its code copy, everything else one fixed
 * line. The engine's own text is never shown here.
 */
export function startFailureText(res: { code?: string; details?: VideoSiteErrorDetails | null }): string {
  return isSignInCode(res.code) ? videoSiteErrorMessage(res.code, res.details) : notices.inline.startDownloadFailed;
}

export interface SignInBlockInput {
  code: string;
  /** `EngineResult.details`: the site, and for `SIGN_IN_MISSING` where the account would have come from. */
  details?: VideoSiteErrorDetails | null;
  /** `signInStatus(details.site)`, or null when it couldn't be read (the block then assumes a phone that can sign in). */
  status: Pick<SignInStatus, 'known' | 'browser' | 'file'> | null;
  /**
   * Private browsing is on and the phone has no private profiles (`browserPrivateIsolation().profiles` false). The only
   * place TS reads the setting; every read decision is Kotlin's marker.
   */
  privateOnFallback?: boolean;
}

/** The title a screen shows for a sign-in code. `SIGN_IN_MISSING` from the file names the file. */
export function signInTitle(code: string, details?: VideoSiteErrorDetails | null): string {
  if (code === 'SIGN_IN_MISSING' && details?.source === 'file') return signInCopy.notInCookiesFile;
  return (signInCopy.titles as Record<string, string | undefined>)[code] ?? signInCopy.needsTitle;
}

function iconFor(code: string): SignInIcon {
  if (code === 'SITE_RATE_LIMITED' || code === 'SITE_BLOCKED_WITH_SIGN_IN') return 'clock';
  if (code === 'SIGN_IN_BROWSER_UNSUPPORTED') return 'warning';
  return 'lock';
}

/** Buttons for a video that needs your account (steps 2, 3 and 6 of "A video needs your account"). */
function needsAccountButtons(site: string, status: SignInBlockInput['status']): { line: string | null; buttons: SignInButton[] } {
  const canSignIn = status ? status.browser.available : true;
  const known = !!status?.known;
  const fileCovers = !!status?.file.covers;
  const signIn: SignInButton = { id: 'signIn', label: signInCopy.signInTo(site), primary: true, caption: signInCopy.signInToCaption };
  const tryWith = (primary: boolean): SignInButton => ({ id: 'tryWithAccount', label: signInCopy.tryWithAccount, primary });
  if (!canSignIn) {
    // No way to share the browser's sign-in on this phone: the cookies file is the way, and Try again only when it covers the site.
    const other: SignInButton = { id: 'otherWays', label: signInCopy.otherWays, primary: true, caption: signInCopy.otherWaysCaption };
    return { line: null, buttons: fileCovers ? [other, tryWith(false)] : [other] };
  }
  if (known) {
    return {
      line: signInCopy.signedInTo(site),
      buttons: [tryWith(true), { id: 'anotherAccount', label: signInCopy.anotherAccount, primary: false }],
    };
  }
  return { line: null, buttons: [signIn, tryWith(false)] };
}

/**
 * The error block for a read that ended on a sign-in code: icon, title, body and buttons in the order shown (the first
 * is filled). The words come from the code and `details` only. The card and the notification follow the same rules in
 * `QuickShareText` and `VideoErrorSteps`.
 */
export function signInBlock(input: SignInBlockInput): SignInBlockModel {
  const { code, details, status } = input;
  const site = details?.site?.trim() || 'this site';
  const title = signInTitle(code, details);
  const body = videoSiteErrorMessage(code, details);
  let line: string | null = null;
  let buttons: SignInButton[];
  let askPrivateFirst = false;
  const close = (primary: boolean): SignInButton => ({ id: 'close', label: signInCopy.close, primary });
  switch (code) {
    case 'SITE_NEEDS_LOGIN':
    case 'SIGN_IN_MISSING':
      if (code === 'SIGN_IN_MISSING' && details?.source === 'file') {
        buttons = [{ id: 'openCookiesFile', label: signInCopy.openCookiesFile, primary: true }, close(false)];
      } else {
        // A missing browser sign-in reads like a plain "needs your account": `known` is false for it.
        ({ line, buttons } = needsAccountButtons(site, code === 'SIGN_IN_MISSING' && status ? { ...status, known: false } : status));
        askPrivateFirst = !!input.privateOnFallback && buttons.some((b) => b.id === 'signIn' || b.id === 'anotherAccount');
      }
      break;
    case 'SITE_SIGN_IN_REFUSED': {
      const canSignIn = status ? status.browser.available : true;
      buttons = [close(true), canSignIn
        ? { id: 'anotherAccount', label: signInCopy.anotherAccount, primary: false }
        : { id: 'otherWays', label: signInCopy.otherWays, primary: false }];
      askPrivateFirst = !!input.privateOnFallback && canSignIn;
      break;
    }
    case 'SITE_BLOCKED_WITH_SIGN_IN':
      buttons = [close(true), { id: 'retry', label: signInCopy.tryAgain, primary: false }];
      break;
    case 'SITE_RATE_LIMITED':
      buttons = [close(true)];
      break;
    case 'SIGN_IN_PRIVATE':
      buttons = [{ id: 'openSettings', label: signInCopy.openSettings, primary: true }, close(false)];
      break;
    case 'SIGN_IN_BROWSER_UNSUPPORTED':
      buttons = [{ id: 'otherWays', label: signInCopy.otherWays, primary: true }, close(false)];
      break;
    case 'SIGN_IN_FILE_UNREADABLE':
      buttons = [{ id: 'openCookiesFile', label: signInCopy.openCookiesFile, primary: true }, close(false)];
      break;
    case 'SIGN_IN_UNAVAILABLE':
    default:
      buttons = [{ id: 'retry', label: signInCopy.tryAgain, primary: true }, close(false)];
      break;
  }
  const a11yLabel = [title, body, line].filter(Boolean).join('. ').replace(/\.\./g, '.');
  return { icon: iconFor(code), title, body, signedInLine: line, buttons, askPrivateFirst, a11yLabel };
}

/** The word for a site's status in Settings (`SignInStatusWord`). */
export function signInStatusLabel(word: SignInStatusWord): string {
  return signInCopy.status[word];
}

/** The page the sign-in tab opens first: YouTube's own, else the video's page when it belongs to the site, else the site's home. */
export const YOUTUBE_SIGN_IN_PAGE = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F';

export function signInPageFor(site: string, pageUrl?: string | null): string {
  if (site === 'youtube.com') return YOUTUBE_SIGN_IN_PAGE;
  if (pageUrl) {
    try {
      const host = new URL(pageUrl).hostname.toLowerCase();
      if (/^https?:/i.test(pageUrl) && (host === site || host.endsWith(`.${site}`))) return pageUrl;
    } catch {
      // Not a page address: the home page is used.
    }
  }
  return `https://${site}/`;
}

/** The route of Maglev's browser with the sign-in tab for `site` on top. `openSignInTab` pushes it. */
export function signInTabRoute(site: string, pageUrl?: string | null): { pathname: '/browser'; params: { url: string; signInFor: string } } {
  return { pathname: '/browser', params: { url: signInPageFor(site, pageUrl), signInFor: site } };
}

/**
 * Opens the sign-in tab on top of the screen that asked. Always the `/browser` stack screen, even with the Browse tab
 * on, so Back to the video returns to that screen. The tab is always a normal one (never private).
 */
export function openSignInTab(router: { push: (href: any) => void }, site: string, pageUrl?: string | null): void {
  router.push(signInTabRoute(site, pageUrl));
}

function decodeKey(k: string): string {
  try {
    return decodeURIComponent(k.replace(/\+/g, ' '));
  } catch {
    return k;
  }
}

/**
 * Drops every `signIn…` query parameter from a route or URL that came from outside, except `signInTicket` (a ticket only
 * Kotlin can issue: a web page can send a `maglev://` link but can't make one, so it can't open the sign-in tab).
 * Keys are compared after decoding, so `%73ignInFor` goes too.
 */
export function stripSignInParams(path: string): string {
  const s = path ?? '';
  const q = s.indexOf('?');
  if (q < 0) return s;
  const hashAt = s.indexOf('#', q);
  const query = s.slice(q + 1, hashAt < 0 ? undefined : hashAt);
  const tail = hashAt < 0 ? '' : s.slice(hashAt);
  const kept = query.split('&').filter((p) => {
    if (p === '') return false;
    const key = decodeKey(p.split('=')[0]).trim();
    return !/^signin/i.test(key) || key === 'signInTicket';
  });
  return s.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '') + tail;
}
