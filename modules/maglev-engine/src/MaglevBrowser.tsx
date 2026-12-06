import * as React from 'react';
import { Platform, requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';

/**
 * Binding for the native browser view `MaglevBrowserView` and the block list calls of the `MaglevEngine` module.
 * Native side: modules/maglev-engine/android/.../browser/.
 *
 * Where the native view does not exist (web, or a build without it) the component shows a plain message. It never
 * shows made-up pages or files (AGENTS.md, reality rules).
 */

export type FoundKind = 'video' | 'audio' | 'image' | 'document' | 'other';

export type FoundItem = {
  /** Stable hash of the normalized URL. */
  id: string;
  url: string;
  kind: FoundKind;
  mime: string | null;
  ext: string | null;
  name: string;
  size: number | null;
  width: number | null;
  height: number | null;
  /** `stream-sniff`: a playlist the page fetched, found by the type the server sent rather than by its address. */
  source: 'network' | 'page' | 'download' | 'stream-sniff';
  stream: null | 'hls' | 'dash';
  pageUrl: string;
  pageTitle: string;
  /** Referer header of the intercepted network request (e.g. an embedded player iframe), when captured. */
  referer?: string | null;
  /** User-Agent header of the intercepted network request (or the WebView's active UA), when captured. */
  userAgent?: string | null;
  /**
   * Every User-Agent worth trying for this item, best first, at most 3: the page's own, then the ones its requests
   * carried, then the WebView setting. `userAgent` is the first. Some hosts accept a stream link only with the UA
   * their player page was served to.
   */
  userAgents?: string[];
};

export type BrowserClearOptions = { cookies: boolean; cache: boolean };

export type BrowserRefusalReason = 'popup' | 'scheme' | 'ssl' | 'permission' | 'local' | 'notFound' | 'redirectNotFound';

export type BrowserPageEvent = {
  url: string;
  title: string;
  /** True while a video is fullscreen too, so Back leaves fullscreen first. */
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** 0 to 100. */
  progress: number;
  secure: boolean;
  /** The user agent the page sees. Send it with a download of a found file. */
  userAgent: string;
  /** "Reload without blocking" is on for this visit. Absent from builds before 1.4. */
  visitExempt?: boolean;
  /** The last main-frame load was refused for its certificate (the page shown is the one before it). */
  sslRefused?: boolean;
};

/**
 * A main-frame load the view didn't show. `list`: a filter list blocks the address as a page (`list` names it, or is
 * null when Maglev can't tell which). `couldntStart`: the first filter engine didn't come within two compile budgets.
 */
export type BrowserBlockedPageEvent = { url: string; reason: 'list' | 'couldntStart'; list: string | null };

export type BrowserFoundEvent = { items: FoundItem[] };
/** `page` is the count for this page load; `total` is the count since the browser opened. */
export type BrowserBlockedCountEvent = { page: number; total: number; view: string };
/** `tapped`: the user typed or tapped to get this file. A download the page starts on its own has `tapped: false` and only joins the Files list. */
export type BrowserDownloadRequestEvent = {
  tapped: boolean;
  url: string;
  mime: string | null;
  size: number | null;
  name: string | null;
  userAgent: string;
  referer: string | null;
  /** The page built this file itself (a blob or data link): `url` is a one-off address on this phone for the finished copy. */
  handed?: boolean;
  /** The file is an installer or script, so the save sheet warns. Set for page-built files only. */
  installer?: boolean;
};
export type BrowserMagnetEvent = { uri: string };
export type BrowserRefusedEvent = { url: string; reason: BrowserRefusalReason };
/**
 * `drm`: the page uses protected video. `blob`: the player streams in a way Maglev can't save.
 * `fileBusy`, `fileFailed`, `fileTooBig`, `fileNoSpace`: copying a file the page built itself (it is working, couldn't, is over the size limit, doesn't fit).
 */
export type BrowserNoteEvent = { note: 'drm' | 'blob' | 'fileBusy' | 'fileFailed' | 'fileTooBig' | 'fileNoSpace' };

export type PopupKind = 'window' | 'redirect' | 'app';
/** Open `url` in a new foreground tab with this tab as its opener. `gesture` is true for a tapped link or `window.open`. */
export type BrowserNewWindowEvent = { url: string; gesture: boolean };
/**
 * The policy is `ask` and something the user didn't tap for wants to run. Nothing has happened yet.
 * A window also carries `gesture` (the page's own tap flag). `blocked` is true when the policy refused a tapped window:
 * the screen opens it anyway for a sign-in tab and otherwise counts it as blocked, so nothing is asked.
 */
export type BrowserPopupRequestEvent = { url: string; kind: PopupKind; sourceUrl: string; gesture?: boolean; blocked?: boolean };
/**
 * Refused under `block`, by the block list, or by the always-refuse rules. Count it and log it; never show a notice here.
 * `sourceUrl` is the page that tried to open `url`. `url` is '' when the view could not learn it.
 */
export type BrowserPopupBlockedEvent = {
  url: string;
  kind: PopupKind;
  sourceUrl: string;
  /** Present when an opted-in site rule blocked the current-tab redirect. */
  siteRedirect?: { canOpenOnce: boolean };
};
/** A long press on a link or an image. `url` is an absolute http(s) address or `magnet:`; `imageUrl` an absolute http(s) address. */
export type BrowserLongPressEvent = {
  kind: 'link' | 'image' | 'imageLink';
  url: string | null;
  imageUrl: string | null;
  text: string | null;
};
/** A long press over a video the page script found. `json` is the payload; parse it with `parseMediaHit` (utils/browser/mediaHit.ts). */
export type BrowserMediaHitEvent = { json: string };
/** A reload started (pull, menu or command) or ended. One end per start. */
export type BrowserReloadStateEvent = { state: 'start' | 'end' };
/** `active` is 0-based. `total` is 0 when nothing matches. `done` is false while the page is still being counted. */
export type BrowserFindResultEvent = { active: number; total: number; done: boolean };
export type OpenAppResult = { opened: boolean; fallbackUrl: string | null; fallbackBlocked?: boolean };

export type MaglevBrowserProps = {
  url?: string;
  /**
   * Where `url` came from. 'typed': the address bar, loaded as typed (blocked and LAN hosts allowed).
   * 'link': a deep link or card, loaded through the link-tap refusals (LAN and blocked hosts refused, onRefused).
   */
  urlSource?: 'typed' | 'link';
  /**
   * The tab this view shows. When the view is destroyed it keeps the page's back/forward list and scroll
   * position in memory under this id; a later view with the same id restores it instead of loading `url`.
   */
  tabId?: string;
  /** False for a tab in the background: the view pauses its page and media. Default true. */
  active?: boolean;
  popupPolicy?: 'ask' | 'block' | 'allow';
  /** Sites allowed to open pop-ups and redirects, matched on the page host by suffix. */
  popupAllowHosts?: string[];
  /** Sites whose untapped pop-ups, redirects and app hand-offs are always refused. A tapped window still opens. */
  popupBlockHosts?: string[];
  /** Sites blocked from sending automatic redirects to other sites. */
  redirectBlockHosts?: string[];
  redirectAllowPairs?: [string, string][];
  adBlock?: boolean;
  allowAdsHosts?: string[];
  desktopMode?: boolean;
  /** Page text size in percent, 50 to 200. Default 100. Pinch zoom is separate. */
  textZoom?: number;
  /** Private browsing: the page cache is bypassed while true. */
  privateMode?: boolean;
  /** Pull down at the top of a page to reload it. Default true. */
  pullToRefresh?: boolean;
  /** Refuse third-party cookies ("Block cookies from other sites"). Default true. */
  blockThirdPartyCookies?: boolean;
  /** Try the https:// twin of an http:// address first ("Try https first"). Default true. */
  httpsFirst?: boolean;
  /** Send Global Privacy Control (the Sec-GPC header and navigator.globalPrivacyControl). Default true. */
  globalPrivacyControl?: boolean;
  /** Spinner colours for pull to reload (hex). */
  refreshColor?: string;
  refreshBackground?: string;
  /** Allow algorithmic darkening of light-only pages. The app passes true when Maglev is dark and "Dark pages" is on. */
  darkPages?: boolean;
  /** The script that finds media under a long press (`mediaHitScript()` in utils/browser/mediaHitScript.ts). */
  mediaHitScript?: string;
  style?: StyleProp<ViewStyle>;
  onPage?: (e: BrowserPageEvent) => void;
  onFound?: (e: BrowserFoundEvent) => void;
  onBlockedCount?: (e: BrowserBlockedCountEvent) => void;
  onDownloadRequest?: (e: BrowserDownloadRequestEvent) => void;
  onMagnet?: (e: BrowserMagnetEvent) => void;
  onRefused?: (e: BrowserRefusedEvent) => void;
  onCrashed?: () => void;
  onPageNote?: (e: BrowserNoteEvent) => void;
  onNewWindow?: (e: BrowserNewWindowEvent) => void;
  onPopupRequest?: (e: BrowserPopupRequestEvent) => void;
  onPopupBlocked?: (e: BrowserPopupBlockedEvent) => void;
  onLongPress?: (e: BrowserLongPressEvent) => void;
  onFindResult?: (e: BrowserFindResultEvent) => void;
  onMediaHit?: (e: BrowserMediaHitEvent) => void;
  onReloadState?: (e: BrowserReloadStateEvent) => void;
  onBlockedPage?: (e: BrowserBlockedPageEvent) => void;
};

export type MaglevBrowserRef = {
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  /** For a URL the user typed. Blocked hosts and local addresses may open when typed. */
  loadUrl(url: string): void;
  scan(): void;
  /** Forget the files this page reported and scan it again. Rejects with VIEW_GONE once the view is destroyed. */
  resetFound(): Promise<void>;
  /** Cookies and web storage (`cookies`), cache and form data (`cache`). History is not part of it. */
  clearData(options: BrowserClearOptions): void;
  /** Forget this screen's back/forward list. */
  clearHistoryList(): void;
  /** Loads a held redirect. Unlike `loadUrl` it doesn't count as typed, so the refusals still apply. */
  followRedirect(url: string): Promise<void>;
  /** Opens an intent:, market:, tel:, mailto: or custom-scheme address in another app. Call only after the user said yes. Never rejects. */
  openApp(url: string): Promise<OpenAppResult>;
  /** Highlights matches of `query` and reports them through onFindResult. Rejects with VIEW_GONE once the view is destroyed. */
  findInPage(query: string): Promise<void>;
  /** Moves to the next (`true`) or previous match. Rejects with VIEW_GONE once the view is destroyed. */
  findNext(forward: boolean): Promise<void>;
  /** Removes the highlights. Rejects with VIEW_GONE once the view is destroyed. */
  clearFind(): Promise<void>;
  /** Clears this page's localStorage and sessionStorage (main frame only). Reload afterwards. Rejects with VIEW_GONE once the view is destroyed. */
  clearSiteStorage(): Promise<void>;
  /** "Reload without blocking" (true) or "Reload with blocking" (false) for this tab's visit, then reloads. */
  setVisitExempt(on: boolean): void;
  /** The blocked page's Open anyway: loads `url` once without the page check. */
  openAnyway(url: string): void;
};

type NativeEvent<T> = { nativeEvent: T };
type NativeProps = {
  url?: string;
  urlSource?: 'typed' | 'link';
  tabId?: string;
  active?: boolean;
  popupPolicy?: 'ask' | 'block' | 'allow';
  popupAllowHosts?: string[];
  popupBlockHosts?: string[];
  redirectBlockHosts?: string[];
  redirectAllowPairs?: [string, string][];
  adBlock?: boolean;
  allowAdsHosts?: string[];
  desktopMode?: boolean;
  textZoom?: number;
  privateMode?: boolean;
  pullToRefresh?: boolean;
  blockThirdPartyCookies?: boolean;
  httpsFirst?: boolean;
  /** Send Global Privacy Control (the Sec-GPC header and navigator.globalPrivacyControl). Default true. */
  globalPrivacyControl?: boolean;
  refreshColor?: string;
  refreshBackground?: string;
  darkPages?: boolean;
  mediaHitScript?: string;
  style?: StyleProp<ViewStyle>;
  onPage?: (e: NativeEvent<BrowserPageEvent>) => void;
  onFound?: (e: NativeEvent<BrowserFoundEvent>) => void;
  onBlockedCount?: (e: NativeEvent<BrowserBlockedCountEvent>) => void;
  onDownloadRequest?: (e: NativeEvent<BrowserDownloadRequestEvent>) => void;
  onMagnet?: (e: NativeEvent<BrowserMagnetEvent>) => void;
  onRefused?: (e: NativeEvent<BrowserRefusedEvent>) => void;
  onCrashed?: (e: NativeEvent<object>) => void;
  onPageNote?: (e: NativeEvent<BrowserNoteEvent>) => void;
  onNewWindow?: (e: NativeEvent<BrowserNewWindowEvent>) => void;
  onPopupRequest?: (e: NativeEvent<BrowserPopupRequestEvent>) => void;
  onPopupBlocked?: (e: NativeEvent<BrowserPopupBlockedEvent>) => void;
  onLongPress?: (e: NativeEvent<BrowserLongPressEvent>) => void;
  onFindResult?: (e: NativeEvent<BrowserFindResultEvent>) => void;
  onMediaHit?: (e: NativeEvent<BrowserMediaHitEvent>) => void;
  onReloadState?: (e: NativeEvent<BrowserReloadStateEvent>) => void;
  onBlockedPage?: (e: NativeEvent<BrowserBlockedPageEvent>) => void;
};

let Native: any = null;
try {
  Native = Platform.OS === 'android' ? requireOptionalNativeModule('MaglevEngine') : null;
} catch {
  Native = null;
}

/** True when the native browser view can render (Android with the engine module). */
const browserAvailable: boolean = Native != null;

const NativeBrowser: React.ComponentType<NativeProps & React.RefAttributes<MaglevBrowserRef>> | null =
  browserAvailable ? requireNativeViewManager<NativeProps>('MaglevEngine', 'MaglevBrowserView') : null;

const NOT_AVAILABLE = "The browser isn't available in this build.";

export const MaglevBrowser = React.forwardRef<MaglevBrowserRef, MaglevBrowserProps>(function MaglevBrowser(
  { onPage, onFound, onBlockedCount, onDownloadRequest, onMagnet, onRefused, onCrashed, onPageNote, onNewWindow, onPopupRequest, onPopupBlocked, onLongPress, onFindResult, onMediaHit, onReloadState, onBlockedPage, ...rest },
  ref,
) {
  const nativeRef = React.useRef<MaglevBrowserRef | null>(null);
  React.useImperativeHandle(
    ref,
    () => ({
      goBack: () => nativeRef.current?.goBack(),
      goForward: () => nativeRef.current?.goForward(),
      reload: () => nativeRef.current?.reload(),
      stop: () => nativeRef.current?.stop(),
      loadUrl: (url: string) => nativeRef.current?.loadUrl(url),
      scan: () => nativeRef.current?.scan(),
      resetFound: () => nativeRef.current?.resetFound() ?? Promise.resolve(),
      clearData: (options: BrowserClearOptions) => nativeRef.current?.clearData(options),
      clearHistoryList: () => nativeRef.current?.clearHistoryList(),
      followRedirect: (url: string) => nativeRef.current?.followRedirect(url) ?? Promise.resolve(),
      findInPage: (query: string) => nativeRef.current?.findInPage(query) ?? Promise.resolve(),
      findNext: (forward: boolean) => nativeRef.current?.findNext(forward) ?? Promise.resolve(),
      clearFind: () => nativeRef.current?.clearFind() ?? Promise.resolve(),
      clearSiteStorage: () => nativeRef.current?.clearSiteStorage() ?? Promise.resolve(),
      setVisitExempt: (on: boolean) => nativeRef.current?.setVisitExempt(on),
      openAnyway: (url: string) => nativeRef.current?.openAnyway(url),
      openApp: async (url: string): Promise<OpenAppResult> => {
        try {
          return (await nativeRef.current?.openApp(url)) ?? { opened: false, fallbackUrl: null };
        } catch {
          return { opened: false, fallbackUrl: null };
        }
      },
    }),
    [],
  );

  if (!NativeBrowser) {
    return (
      <View style={[styles.fallback, rest.style]}>
        <Text style={styles.fallbackText}>{NOT_AVAILABLE}</Text>
      </View>
    );
  }
  return (
    <NativeBrowser
      {...rest}
      ref={nativeRef}
      onPage={onPage ? (e) => onPage(e.nativeEvent) : undefined}
      onFound={onFound ? (e) => onFound(e.nativeEvent) : undefined}
      onBlockedCount={onBlockedCount ? (e) => onBlockedCount(e.nativeEvent) : undefined}
      onDownloadRequest={onDownloadRequest ? (e) => onDownloadRequest(e.nativeEvent) : undefined}
      onMagnet={onMagnet ? (e) => onMagnet(e.nativeEvent) : undefined}
      onRefused={onRefused ? (e) => onRefused(e.nativeEvent) : undefined}
      onCrashed={onCrashed ? () => onCrashed() : undefined}
      onPageNote={onPageNote ? (e) => onPageNote(e.nativeEvent) : undefined}
      onNewWindow={onNewWindow ? (e) => onNewWindow(e.nativeEvent) : undefined}
      onPopupRequest={onPopupRequest ? (e) => onPopupRequest(e.nativeEvent) : undefined}
      onPopupBlocked={onPopupBlocked ? (e) => onPopupBlocked(e.nativeEvent) : undefined}
      onLongPress={onLongPress ? (e) => onLongPress(e.nativeEvent) : undefined}
      onFindResult={onFindResult ? (e) => onFindResult(e.nativeEvent) : undefined}
      onMediaHit={onMediaHit ? (e) => onMediaHit(e.nativeEvent) : undefined}
      onReloadState={onReloadState ? (e) => onReloadState(e.nativeEvent) : undefined}
      onBlockedPage={onBlockedPage ? (e) => onBlockedPage(e.nativeEvent) : undefined}
    />
  );
});

const styles = StyleSheet.create({
  fallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  fallbackText: { textAlign: 'center' },
});

// ---- filter list calls (MaglevEngine module; handbook/engine-boundary.md, "Browser filter lists") ----

export type FilterErrorCode =
  | 'NETWORK'
  | 'HTTP_STATUS'
  | 'LIST_TOO_LARGE'
  | 'LIST_INVALID'
  | 'LIST_CHANGED_TOO_MUCH'
  | 'BLOCKED'
  | 'INVALID_STATE'
  | 'INVALID_ARGUMENT'
  | 'ENGINE_UNAVAILABLE'
  | 'INTERNAL';

export type FilterResult<T> = ({ ok: true } & T) | { ok: false; code: FilterErrorCode; message: string };

export type FilterListState = {
  id: string;
  /** The address it updates from. */
  url: string | null;
  /** An address added before 1.4 (a hosts file), not one of Maglev's own lists. */
  custom: boolean;
  on: boolean;
  /** Its text is on the phone (the APK's lists always are; StevenBlack and added addresses once downloaded). */
  onPhone: boolean;
  /** Epoch ms of the text in use; moves only when an engine built from a new text goes live. */
  updatedAt: number | null;
  /** How many rules the text in use holds, or null before it is on the phone. */
  rules: number | null;
  /** Switched on and being fetched for the first time. */
  downloading: boolean;
  /** `waiting`: switched on, held back by Wi-Fi only, VPN only or "Update lists automatically"; fetched later. */
  failed: 'download' | 'refused' | 'update' | 'waiting' | null;
};

/** `upToDate`: every list answered 304. `stopped`: a switch gave the run up. */
export type FilterUpdateResult = { kind: 'upToDate' | 'updated' | 'failed' | 'refused' | 'stopped'; lists: string[]; hosts: string[] };

export type FilterStatus = {
  state: 'starting' | 'ready' | 'applying' | 'updating';
  lists: FilterListState[];
  /** A rebuild failed or ran out of time: these switches went back. `revertCount` tells one revert from the next. */
  reverted: string[] | null;
  revertCount: number;
  lastUpdate: FilterUpdateResult | null;
};

export type FilterConfig = {
  enabled: string[];
  custom: { id: string; url: string }[];
  /** The address and format of each switched-on list from uBlock Origin's catalog (`ubo:` ids). */
  catalog: { id: string; url: string; format: 'standard' | 'hosts' }[];
  /** Catalog lists Maglev switched on itself this session: a failed first download is retried, not switched back off. */
  quiet: string[];
};

const unavailable = (): { ok: false; code: FilterErrorCode; message: string } => ({
  ok: false,
  code: 'ENGINE_UNAVAILABLE',
  message: NOT_AVAILABLE,
});

async function call<T>(name: string, ...args: unknown[]): Promise<FilterResult<T>> {
  try {
    if (typeof Native?.[name] !== 'function') return unavailable();
    return (await Native[name](...args)) as FilterResult<T>;
  } catch (e: any) {
    return { ok: false, code: 'INTERNAL', message: String(e?.message ?? e) };
  }
}

/** The lists switched on and the addresses added before 1.4. Native applies them 500 ms after the last call. */
export const filtersConfigure = (config: FilterConfig) => call<FilterStatus>('filtersConfigure', config);
export const filtersStatus = () => call<FilterStatus>('filtersStatus');
/** Update now: every list that is on, the checks, one compile and the canaries. Resolves when it ends. */
export const filtersUpdateNow = () => call<{ result: FilterUpdateResult }>('filtersUpdateNow');

/** Every change of the filter engine's status. Returns the unsubscribe; a no-op without the native module. */
export function addFilterStatusListener(listener: (s: FilterStatus) => void): () => void {
  try {
    if (typeof Native?.addListener !== 'function') return () => {};
    const sub = Native.addListener('onFilterStatus', (p: FilterStatus) => listener(p));
    return () => sub?.remove?.();
  } catch {
    return () => {};
  }
}

/**
 * Clears the browser's cookies and web storage (`cookies`) and cache and form data (`cache`). History is cleared by
 * `clearHistoryRange('all')` in utils/history. Works without the browser screen open.
 */
export const clearBrowserData = (options: BrowserClearOptions = { cookies: true, cache: true }) => call<object>('clearBrowserData', options);

/**
 * Keeps the saved page states of these tabs only (every tab that still exists) and forgets the rest, so a
 * closed tab's state goes. Resolves quietly where there is no native module.
 */
export async function retainTabStates(ids: string[]): Promise<void> {
  try {
    if (typeof Native?.retainTabStates === 'function') await Native.retainTabStates(ids);
  } catch {
    // Nothing saved to drop.
  }
}

/** Forgets every saved page state (for example after the history is cleared). */
export async function clearTabStates(): Promise<void> {
  try {
    if (typeof Native?.clearTabStates === 'function') await Native.clearTabStates();
  } catch {
    // Nothing saved to drop.
  }
}

/** Tells native whether to empty the history when Maglev closes. Resolves quietly where there is no native module. */
export async function setHistoryWipeOnClose(enabled: boolean): Promise<void> {
  try {
    if (typeof Native?.setHistoryWipeOnClose === 'function') await Native.setHistoryWipeOnClose(enabled);
  } catch {
    // The JS cold-start wipe still runs.
  }
}

/**
 * How many times native emptied the history because Maglev closed. JS compares it with the last
 * count it saw to know the in-memory tabs are stale. 0 where there is no native module (the mock).
 */
export async function getHistoryWipeCount(): Promise<number> {
  try {
    if (typeof Native?.getHistoryWipeCount === 'function') {
      const n = Number(await Native.getHistoryWipeCount());
      return Number.isFinite(n) ? n : 0;
    }
  } catch {
    // Treated as no wipe.
  }
  return 0;
}
