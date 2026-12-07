import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, BackHandler, Keyboard, Share, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Pressable as GesturePressable } from 'react-native-gesture-handler';
import { withDebugPress } from '../components/ui/DebugPressable';
import * as Clipboard from 'expo-clipboard';
import {
  clearCookies,
  getCookies,
  nameFromUrl,
  retainTabStates,
  type BrowserDownloadRequestEvent,
  type BrowserLongPressEvent,
  type BrowserPageEvent,
  type BrowserRefusalReason,
  type FoundItem,
  maglevEngine,
  type MaglevBrowserRef,
} from 'maglev-engine';
import { useTheme } from '../context/ThemeContext';
import { useMaglevEngine } from '../context/EngineContext';
import { ThemeColors, radius, spacing, touch, type } from '../constants/theme';
import { haptic } from '../constants/haptics';
import { bookmarkCopy } from '../constants/bookmarkCopy';
import { addressCopy, banners, browserTabs, empty, findCopy, foundTray, historyCopy, notices, pageMenuCopy, RELINK, siteSheetCopy, torrentLinkCopy } from '../constants/copy';
import { PixelIcon } from '../components/PixelIcon';
import { Banner, Button, Dialog, EmptyBlock, IconActionRow, IconButton, ListRow, PressableScale, ProgressBar, Sheet, TextField, type TextFieldRef, Toggle } from '../components/ui';
import { FoundTray } from '../components/browser/FoundTray';
import { PageSlot, TabWebView, type PageSlotName, type TabHandlers } from '../components/browser/TabWebView';
import { TabPlaceholder } from '../components/browser/TabPlaceholder';
import { TabSwitcher } from '../components/browser/TabSwitcher';
import { AddressSwipe } from '../components/browser/AddressSwipe';
import { FindBar, type FindResult } from '../components/browser/FindBar';
import { SiteSettingsSheet } from '../components/browser/SiteSettingsSheet';
import { BlockedPage } from '../components/browser/BlockedPage';
import { LinkMenu } from '../components/browser/LinkMenu';
import { PopupCard } from '../components/browser/PopupCard';
import { isMainSignInTab, signInForTab, useTabs } from '../components/browser/useTabs';
import { SignInBar } from '../components/browser/SignInBar';
import { afterSheetCloses } from '../components/browser/FloatingSheet';
import { HistorySuggestions } from '../components/browser/HistorySuggestions';
import { StartPage } from '../components/browser/StartPage';
import { MediaMenu } from '../components/browser/MediaMenu';
import { addWithNotice } from '../components/browser/bookmarkActions';
import { BookmarkSheet } from '../components/browser/BookmarkSheet';
import { findBookmark, useBookmarks } from '../utils/browser/bookmarks';
import { StreamSheet } from '../components/browser/StreamSheet';
import { isSameUrl, playlistKind } from '../components/browser/defaultName';
import { isTorrentDownload } from '../components/browser/torrentLink';
import { fetchTorrentToCache, removeCachedTorrent } from '../components/browser/torrentFile';
import { FoundDownloadSheet, downloadHeaders, type DownloadTarget } from '../components/browser/FoundDownload';
import { useRelinkHandOff } from '../components/browser/useRelinkHandOff';
import { BatchSheet } from '../components/browser/BatchSheet';
import { runBatch } from '../components/browser/foundBatch';
import { startFound } from '../components/browser/startFound';
import { noteBlockedTotal } from '../utils/stats/blocker';
import { browserTag, statsOption } from '../utils/stats/tag';
import { fillPageTitle, isInstaller, isNewDocument, mergeFound, pruneToPage } from '../components/browser/foundFilter';
import { activeLabel, activeSummary, matchTransfers } from '../components/browser/foundTransfers';
import { dismissAllVisible, dismissIds, restoreIds, visibleFound } from '../components/browser/foundDismiss';
import { getBrowserPrefs, updateBrowserPrefs, useBrowserPrefs } from '../utils/prefs/browser';
import { beforeSiteChoice, endPrivateSiteChoices, keepHosts, privateSession } from '../utils/browser/privateSession';
import { hostsToWipe } from '../utils/browser/privateHosts';
import { buildMediaMenu, hasMenu, parseMediaHit, type MediaHit } from '../utils/browser/mediaHit';
import { flushTabs, recordVisit } from '../utils/history';
import { isVideoPageUrl, isVideoSiteUrl } from '../utils/videoSites';
import { activeTab, backTarget, getTab, isBlank, liveTabs, switcherOrder } from '../utils/browser/tabs';
import * as popupsApi from '../utils/browser/popups';
import { redirectSiteKey, setRedirectBlock } from '../utils/browser/siteRules';
import { appendBlockedRedirect, type BlockedRedirect } from '../utils/browser/blockedRedirects';
import { redirectPair } from '../utils/browser/redirects';
import {
  getPopups,
  getTabData,
  getViewOwner,
  initialUrls,
  notifyTabData,
  releaseViewOwner,
  setPopupsState,
  setViewOwner,
  subscribeTabData,
  tabData,
  tabDataVersion,
  type TabData,
} from '../utils/browser/tabData';
import { DOWNLOAD_HELD_ACTION, DOWNLOAD_HELD_NOTICE, FOUND_HINT_MS, foundHintDue, foundHintText, opensSaveSheet } from '../utils/browser/hardening';
import { hostAllowed, type PopupRequest, type PopupsState } from '../utils/browser/popups';
import { hostOf, isAllowedHost, noticeAllowed, siteKey, toBrowserUrl, toggleAllowedHost } from '../utils/browserUrl';
import { recordPopupBlockStored } from '../utils/browser/popupLog';
import { browserSettingsCopy } from '../constants/browserSettingsCopy';
/** The top bar's bare pressables report to the debug actions in pull request builds; elsewhere this is the plain Pressable. */
const Pressable = withDebugPress(GesturePressable);


/** The site's pop-up choice in the ⋮ menu: Ask (neither list), Allow (allow list), Block (block list). */
type PopupSiteMode = 'ask' | 'allow' | 'block';

/** A quiet notice for these, at most one every 5 seconds (the two missing-site notices are exempt). */
const QUIET_NOTICE: Partial<Record<BrowserRefusalReason, string>> = {
  popup: notices.browser.popup,
  scheme: notices.browser.scheme,
  permission: notices.browser.permission,
  notFound: notices.browser.notFound,
  redirectNotFound: notices.browser.redirectNotFound,
};

/** The words for a note the page view raised. An unknown note falls back to the player note. */
const PAGE_NOTE: Record<string, string> = {
  drm: notices.browser.drm,
  blob: notices.browser.blob,
  fileBusy: notices.browser.fileBusy,
  fileFailed: notices.browser.fileFailed,
  fileTooBig: notices.browser.fileTooBig,
  fileNoSpace: notices.browser.fileNoSpace,
};
const pageNoteMessage = (note: string): string => PAGE_NOTE[note] ?? notices.browser.blob;

/** How long the Undo row stays after Remove, Clear or closing tabs. */
const UNDO_MS = 5000;

/** Browser screens currently mounted (the Browse tab and the /browser route can both be). */
let mountedScreens = 0;

/** A bare lower-case site name such as `vimeo.com`, or null. The route can carry anything, so nothing else gets a sign-in tab. */
/** The Add screen tags a video as private (no site stored) when this goes along. */
function privateParam(): { private?: string } {
  return getBrowserPrefs().privateBrowsing ? { private: '1' } : {};
}

function normalSite(raw: string): string | null {
  const site = raw.trim().toLowerCase();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site) ? site : null;
}

/** inTab: shown inside the tab bar, which already pads for the system navigation area, so the bottom inset is skipped. */
export default function BrowserScreen({ inTab = false }: { inTab?: boolean }) {
  const { colors, dark } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const params = useLocalSearchParams<{ url?: string; open?: string; newTab?: string; source?: string; signInFor?: string; relink?: string; relinkResume?: string }>();
  const { showNotice, downloads, probeUrl, startDownload, resumeDownload } = useMaglevEngine();
  const [prefs] = useBrowserPrefs();
  const tabs = useTabs();
  const tabsState = tabs.state;
  const ready = tabsState != null;

  // The Browse tab and the /browser stack route can both exist and share one tab set. Only the focused
  // instance mounts native views (it takes the owner token on focus), and a blurred or backgrounded browser pauses them.
  const instanceId = useId();
  const focused = useIsFocused();
  const [appForeground, setAppForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setAppForeground(st === 'active'));
    return () => sub.remove();
  }, []);
  const isOwner = useSyncExternalStore(subscribeTabData, () => getViewOwner() === instanceId, () => false);
  useEffect(() => () => releaseViewOwner(instanceId), [instanceId]);
  // Shared per-tab data and pop-up prompts changed (any instance): render again.
  useSyncExternalStore(subscribeTabData, tabDataVersion, tabDataVersion);

  const inputRef = useRef<TextFieldRef>(null);
  // One view ref per live tab.
  const viewRefs = useRef(new Map<string, React.RefObject<MaglevBrowserRef | null>>());
  const registerView = useCallback((id: string, r: React.RefObject<MaglevBrowserRef | null> | null) => {
    if (r) viewRefs.current.set(id, r);
    else viewRefs.current.delete(id);
  }, []);
  // Per-tab state is shared by every instance (utils/browser/tabData.ts); `patch` changes it and asks every screen to render.
  const getData = getTabData;
  const patch = useCallback((id: string, fn: (d: TabData) => void) => {
    fn(getTabData(id));
    notifyTabData();
  }, []);

  useEffect(() => {
    let changed = false;
    for (const data of tabData.values()) {
      if (!data.blockedRedirects?.length) continue;
      const remaining = data.blockedRedirects.filter((attempt) =>
        prefs.redirectBlockHosts.includes(redirectSiteKey(attempt.sourceUrl)));
      if (remaining.length === data.blockedRedirects.length) continue;
      data.blockedRedirects = remaining;
      changed = true;
    }
    if (changed) notifyTabData();
  }, [prefs.redirectBlockHosts]);

  const tab = tabsState ? activeTab(tabsState) : null;
  const activeId = tab?.id ?? '';
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // One offset moves the header bar and the pages together. `pageWidth` is the width
  // the pages actually occupy (the body), measured on layout.
  const swipeX = useSharedValue(0);
  const pageWidth = useSharedValue(0);
  // The offset goes back to 0 in the same commit that makes the new tab active (the pages change slot in
  // their own layout effects in this commit too), so the new page is already in place and nothing flashes.
  useLayoutEffect(() => {
    swipeX.value = 0;
  }, [activeId, swipeX]);
  const strip = useMemo(() => (tabsState ? switcherOrder(tabsState) : []), [tabsState]);
  const stripIndex = strip.findIndex((t) => t.id === activeId);
  const prevTab = stripIndex > 0 ? strip[stripIndex - 1] : null;
  const nextTab = stripIndex >= 0 && stripIndex + 1 < strip.length ? strip[stripIndex + 1] : null;
  // Pages show only while this screen is focused and the app is in front, as before; the neighbours sit beside the active
  // page and appear only mid-swipe.
  const showPages = focused && appForeground;
  const slotOf = (id: string): PageSlotName =>
    !showPages ? 'hidden' : id === activeId ? 'active' : id === prevTab?.id ? 'prev' : id === nextTab?.id ? 'next' : 'hidden';
  const data = getData(activeId);
  const page = data.page;
  const hasPage = !!tab && !isBlank(tab);
  const view = useCallback((id?: string) => viewRefs.current.get(id ?? activeIdRef.current)?.current ?? null, []);
  // "Blocking on this site" reloads the page once the new Allowed sites have reached the view, so the reload runs
  // with the new switch. It also ends a "Reload without blocking" visit: the switch now says what you want.
  const reloadAfterSiteSwitch = useRef<{ id: string; exempt: boolean } | null>(null);
  useEffect(() => {
    const r = reloadAfterSiteSwitch.current;
    if (!r) return;
    reloadAfterSiteSwitch.current = null;
    if (r.exempt) view(r.id)?.setVisitExempt(false);
    else view(r.id)?.reload();
  }, [prefs.allowAdsHosts, view]);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  // What the clipboard held when the bar opened. Read once per open, only on that tap, and never stored or logged.
  const [copied, setCopied] = useState('');
  const clipSeq = useRef(0);
  const fullUrlRef = useRef('');
  fullUrlRef.current = page?.url || tab?.url || '';
  // The address TextInput is mounted only while editing, so Android can never hand it focus on its own.
  const startEditing = useCallback((url?: string) => {
    const full = url ?? fullUrlRef.current;
    setDraft(full);
    setSelection({ start: 0, end: full.length });
    setEditing(true);
    setTimeout(() => setSelection(undefined), 100);
    // Only an empty field or the page's own address offers the copied text; a caller that seeds other text does not.
    setCopied('');
    const mine = ++clipSeq.current;
    if (full.trim() !== '' && full !== fullUrlRef.current) return;
    void (async () => {
      try {
        if (!(await Clipboard.hasStringAsync())) return;
        const clip = (await Clipboard.getStringAsync()).trim();
        if (mine === clipSeq.current && clip && clip.length <= 2000 && clip !== fullUrlRef.current.trim()) setCopied(clip);
      } catch {
        // No clipboard access: show nothing.
      }
    })();
  }, []);
  // Editing ends only on Back, the Back arrow, submit, picking a row or a tab switch. Blur alone does not end it.
  const leaveEditing = useCallback(() => {
    setEditing(false);
    Keyboard.dismiss();
  }, []);
  // Puts an address in the field without opening it (the fill arrow, Edit): caret at the end, keyboard up.
  const fillAddress = useCallback((url: string) => {
    setDraft(url);
    setSelection({ start: url.length, end: url.length });
    inputRef.current?.focus();
    setTimeout(() => setSelection(undefined), 100);
  }, []);
  // A tab switch ends editing cleanly; a new tab (newTab) opens already editing and keeps it.
  const editTabRef = useRef(activeId);
  const keepEditingOnSwitch = useRef(false);
  useEffect(() => {
    if (editTabRef.current === activeId) return;
    editTabRef.current = activeId;
    if (keepEditingOnSwitch.current) keepEditingOnSwitch.current = false;
    else setEditing(false);
  }, [activeId]);
  // Tabs whose current load came from a deep link or the card (not typed). Read when the tab's view mounts (TabWebView urlSource).
  const linkTabs = useRef(new Set<string>());
  const [desktop, setDesktop] = useState(prefs.desktopMode);
  useEffect(() => {
    setDesktop(prefs.desktopMode);
  }, [prefs.desktopMode]);
  const blocked = data.blocked;
  const foundAll = data.found;
  const dismissed = data.dismissed;
  const [undo, setUndo] = useState<{ message: string; ids: string[] } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // On one video's page of a video site (a Reel, an X post, a YouTube watch page) the site often plays the video as a
  // stream the page scan can't see, so the list would hold only images. The page itself is the video: offer it first.
  // Picking it opens the add sheet with the page link (pickFile), which reads the qualities through Video sites.
  const scanUrl = page?.url ?? '';
  const scanTitle = page?.title ?? '';
  const found = useMemo(() => {
    const list = visibleFound(foundAll, dismissed);
    if (!isVideoPageUrl(scanUrl) || list.some((f) => f.kind === 'video')) return list;
    const id = `page-video:${scanUrl}`;
    if (dismissed.has(id)) return list;
    const own: FoundItem = { id, url: scanUrl, kind: 'video', mime: null, ext: null, name: scanTitle || 'Video on this page', size: null, width: null, height: null, source: 'page', stream: null, pageUrl: scanUrl, pageTitle: scanTitle };
    return [own, ...list];
  }, [foundAll, dismissed, scanUrl, scanTitle]);
  const [trayOpen, setTrayOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<any>(null);
  const bookmarks = useBookmarks();
  const [bookmarkEditOpen, setBookmarkEditOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Find in page acts on one tab's view: findTab is the tab it was opened on.
  const [findOpen, setFindOpen] = useState(false);
  const [findResult, setFindResult] = useState<FindResult | null>(null);
  const findTab = useRef<string | null>(null);
  const [siteOpen, setSiteOpen] = useState(false);
  const [linkTarget, setLinkTarget] = useState<BrowserLongPressEvent | null>(null);
  const [mediaHit, setMediaHit] = useState<MediaHit | null>(null);
  const [clearSiteOpen, setClearSiteOpen] = useState(false);
  const [target, setTarget] = useState<DownloadTarget | null>(null);
  const [batchItems, setBatchItems] = useState<FoundItem[] | null>(null);
  const [streamItem, setStreamItem] = useState<FoundItem | null>(null);
  // A one-line "Maglev found N files" note, once per page, until the tray opens or a few seconds pass.
  const [hintTab, setHintTab] = useState<string | null>(null);
  const hintShown = hintTab === activeId && data.hint === 'shown' && found.length > 0 && !trayOpen;
  useEffect(() => {
    if (!hasPage || !foundHintDue(found.length, data.hint, trayOpen)) return;
    patch(activeId, (d) => void (d.hint = 'shown'));
    setHintTab(activeId);
  }, [hasPage, found.length, data.hint, trayOpen, activeId, patch]);
  useEffect(() => {
    if (trayOpen && data.hint !== 'done') patch(activeId, (d) => void (d.hint = 'done'));
  }, [trayOpen, data.hint, activeId, patch]);
  useEffect(() => {
    if (!hintShown) return;
    const t = setTimeout(() => patch(activeId, (d) => void (d.hint = 'done')), FOUND_HINT_MS);
    return () => clearTimeout(t);
  }, [hintShown, activeId, patch]);
  const popups = getPopups();
  const setPopups = useCallback((fn: (p: PopupsState) => PopupsState) => setPopupsState(fn(getPopups())), []);
  const lastNoticeAt = useRef(0);
  // A refused page and a crash page are never recorded. Both clear when the next page starts loading (kept per tab in `crashed` and `refused`).

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  // Sign-in tabs: the tabs whose first finished page still needs a cookie note, and the note's token per site.
  const pendingBegin = useRef(new Set<string>());
  const signInTokens = useRef(new Map<string, string>());
  const [signInBusy, setSignInBusy] = useState(false);
  const activeSignInSite = signInForTab(activeId);

  // The cookie note for a sign-in tab: Kotlin keeps which cookies the site has now, so the tap can tell a sign-in from a visit.
  const beginSignInNote = useCallback((id: string) => {
    const site = signInForTab(id);
    if (!site || !isMainSignInTab(id)) return;
    maglevEngine
      .signInBeginTab(site)
      .then((r) => {
        if (r.ok) signInTokens.current.set(site, r.tabToken);
        else signInTokens.current.delete(site);
      })
      .catch(() => signInTokens.current.delete(site));
  }, []);

  // "Signed in? Back to the video": Kotlin records the sign-in only when a new cookie appeared. The tabs close and the
  // screen that opened this one reads again either way, so a failed call here just leaves it on the sign-in block.
  const finishSignIn = useCallback(
    async (site: string) => {
      if (signInBusy) return;
      setSignInBusy(true);
      const token = signInTokens.current.get(site) ?? null;
      signInTokens.current.delete(site);
      try {
        await maglevEngine.signInRecordTab(site, token);
      } catch {
        // Nothing is recorded; the opener still reads again.
      }
      tabs.closeSignIn(site);
      setSignInBusy(false);
      leave();
    },
    [signInBusy, tabs, leave],
  );

  // Leaving the screen any other way (swipe back, a link) must not leave a sign-in tab behind in the shared tab set.
  // closeSignIn never changes, so this runs on unmount only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => tabs.closeSignIn(null), []);

  // A tab that sleeps or closes loses its page state and any waiting pop-up (a waiting card counts as Blocked).
  useEffect(() => {
    if (!tabsState) return;
    const live = new Set(liveTabs(tabsState).map((t) => t.id));
    for (const id of [...tabData.keys()]) if (id && !live.has(id)) tabData.delete(id);
    for (const id of [...initialUrls.keys()]) if (!live.has(id)) initialUrls.delete(id);
    const ids = new Set([...Object.keys(getPopups().prompts), ...Object.keys(getPopups().blocked)]);
    for (const id of ids) if (!live.has(id)) setPopups((p) => popupsApi.drop(p, id, 'closed').state);
  }, [tabsState, setPopups]);

  // A slept tab's saved page state (kept in native memory) lives as long as the tab; a closed tab's is dropped.
  const tabIdsKey = tabsState ? tabsState.tabs.map((t) => t.id).join(' ') : null;
  useEffect(() => {
    if (tabIdsKey === null) return;
    void retainTabStates(tabIdsKey === '' ? [] : tabIdsKey.split(' '));
  }, [tabIdsKey]);

  // Switching tabs dismisses the long-press menu and the found list's Undo (they belong to the tab you left).
  useEffect(() => {
    setMediaHit(null);
    setClearSiteOpen(false);
    setLinkTarget(null);
    setUndo(null);
  }, [activeId]);

  // Removes the highlights and brings the address bar back. VIEW_GONE (the view is already gone) is ignored.
  const closeFind = useCallback(() => {
    const id = findTab.current;
    findTab.current = null;
    setFindOpen(false);
    setFindResult(null);
    if (id) view(id)?.clearFind().catch(() => {});
  }, [view]);

  // Switching tabs closes find on the tab you left.
  useEffect(() => {
    if (findTab.current && findTab.current !== activeId) closeFind();
  }, [activeId, closeFind]);

  const openFind = useCallback(() => {
    setMenuOpen(false);
    afterSheetCloses(() => {
      findTab.current = activeIdRef.current;
      setFindResult(null);
      setFindOpen(true);
    });
  }, []);

  const openTabChecked = useCallback(
    (opts: { url?: string; opener?: string | null; background?: boolean }) => {
      const r = tabs.open(opts);
      if (r.result === 'cap') showNotice({ message: browserTabs.capNotice }, 4000);
      return r;
    },
    [tabs, showNotice],
  );

  // Loads an address in the active tab. A blank tab has no view yet, so it gets the address and mounts one.
  // `fromLink` (a deep link or the card) only applies to a blank tab, which mounts its view with that source;
  // an address in a tab that already has a view is always typed (view.loadUrl).
  const open = useCallback(
    (url: string, fromLink = false) => {
      const id = activeIdRef.current;
      const cur = tabs.ref.current ? getTab(tabs.ref.current, id) : undefined;
      if (!cur) return;
      patch(id, (d) => {
        d.crashed = false;
        d.refused = null;
        d.blockedRedirects = undefined;
      });
      if (isBlank(cur)) {
        if (fromLink) linkTabs.current.add(id);
        else linkTabs.current.delete(id);
        tabs.update(id, { url });
      } else {
        linkTabs.current.delete(id);
        view(id)?.loadUrl(url);
      }
    },
    [tabs, patch, view],
  );

  const transfers = useMemo(() => matchTransfers(found, downloads), [found, downloads]);
  const active = useMemo(() => activeSummary(downloads), [downloads]);
  const openTransfers = useCallback(() => router.push('/'), [router]);
  const openTransfer = useCallback(
    (id: string) => {
      setTrayOpen(false);
      // "go to the download" opens its page.
      router.push({ pathname: '/download/[id]', params: { id } });
    },
    [router],
  );

  const toAddTorrent = useCallback(
    (uri: string) => router.push({ pathname: '/add-torrent', params: { source: uri } }),
    [router],
  );

  // A .torrent link goes to Add torrent (same screen as a magnet) instead of being saved. The file is read into the app's
  // cache with the page's cookie and referer; if that gives no torrent, the normal save sheet opens as before.
  const pendingTorrent = useRef<AbortController | null>(null);
  const openTarget = useCallback(
    (t: DownloadTarget) => {
      // A newer link replaces an older torrent read still loading, whatever kind it is: otherwise the old read could finish
      // later and open Add torrent over (or in place of) this link's save sheet.
      pendingTorrent.current?.abort();
      pendingTorrent.current = null;
      if (!isTorrentDownload(t)) {
        setTarget(t);
        return;
      }
      const ctl = new AbortController();
      pendingTorrent.current = ctl;
      showNotice({ message: torrentLinkCopy.opening }, 2500);
      void fetchTorrentToCache(t, getCookies, ctl.signal).then((path) => {
        if (pendingTorrent.current === ctl) pendingTorrent.current = null;
        // The user left the browser (or tapped another link) while this was loading: do not pull them back, and
        // do not leave the file behind.
        if (ctl.signal.aborted) {
          removeCachedTorrent(path);
          return;
        }
        if (!path) {
          setTarget(t);
          return;
        }
        router.push({ pathname: '/add-torrent', params: { source: path } });
      });
    },
    [router, showNotice],
  );

  const go = useCallback(
    (text: string) => {
      const t = toBrowserUrl(text, prefs.searchEngine, prefs.customEngines, prefs.httpsFirst);
      if (t.kind === 'empty') return;
      if (t.kind === 'magnet') return toAddTorrent(t.uri);
      open(t.url);
    },
    [prefs.searchEngine, prefs.customEngines, prefs.httpsFirst, open, toAddTorrent],
  );

  // `url` opens in a new active tab (the active one when it is blank). It comes from a deep link or the card
  // (`source=link`, never typed: the view applies the link-tap refusals) or from this app (Add download, bookmarks,
  // history, which keep the typed rules). Each deep link and each in-app open carries a fresh `open` nonce, so the
  // same address handed over twice loads twice.
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (typeof params.url !== 'string' || !params.url.trim()) return;
    const key = `${params.url}|${params.open ?? ''}`;
    if (key === handled.current) return;
    handled.current = key;
    const t = toBrowserUrl(params.url, prefs.searchEngine, prefs.customEngines, prefs.httpsFirst);
    if (t.kind === 'magnet') return toAddTorrent(t.uri);
    if (t.kind === 'empty') return;
    // The sign-in tab: its own tab for the site (never the blank one, never private), at the page the caller chose.
    const signInSite = typeof params.signInFor === 'string' ? normalSite(params.signInFor) : null;
    if (signInSite && t.kind === 'url') {
      const r = tabs.openSignIn(signInSite, t.url);
      if (r.result === 'cap') showNotice({ message: browserTabs.capNotice }, 4000);
      if (!r.id) return;
      // The note is taken after this page has loaded, so the cookies the page itself sets on a first visit don't count.
      signInTokens.current.delete(signInSite);
      pendingBegin.current.add(r.id);
      if (r.reused) view(r.id)?.loadUrl(t.url);
      return;
    }
    const fromLink = params.source === 'link';
    const cur = tabs.ref.current ? activeTab(tabs.ref.current) : null;
    if (cur && isBlank(cur) && params.newTab !== '1') {
      open(t.url, fromLink);
    } else {
      const r = openTabChecked({ url: t.url });
      if (fromLink && r.id) linkTabs.current.add(r.id);
    }
  }, [ready, params.url, params.open, params.source, params.newTab, params.signInFor, prefs.searchEngine, prefs.customEngines, prefs.httpsFirst, open, openTabChecked, toAddTorrent, tabs.ref, showNotice, view]);

  // "Get a new link from the page": the download waiting for a link from this page, in memory only.
  const relink = useRelinkHandOff({
    open: params.open,
    relinkId: params.relink,
    relinkResume: params.relinkResume,
    downloads,
    tabIds: tabsState ? tabsState.tabs.map((t) => t.id) : [],
    focused,
    resumeDownload,
  });

  // ---- tabs ----
  const closeWithUndo = useCallback(
    (ids: string[] | 'all') => {
      const u = ids === 'all' ? tabs.closeAll() : tabs.close(ids[0]);
      if (!u) return;
      showNotice(
        { message: ids === 'all' ? browserTabs.closedAll : browserTabs.closedTab, actionLabel: browserTabs.undo, onAction: () => tabs.undo(u) },
        UNDO_MS,
      );
    },
    [tabs, showNotice],
  );

  const newTab = useCallback(() => {
    const r = openTabChecked({});
    if (r.result !== 'ok') return;
    setSwitcherOpen(false);
    haptic('select');
    keepEditingOnSwitch.current = true;
    startEditing('');
  }, [openTabChecked, startEditing]);

  const selectTab = useCallback(
    (id: string) => {
      setSwitcherOpen(false);
      tabs.select(id);
    },
    [tabs],
  );
  // A swipe that lands on a tab that has gone meanwhile changes nothing, so the reset on activeId never runs: put the
  // pages back here instead.
  const selectFromSwipe = useCallback(
    (id: string) => {
      const cur = tabs.ref.current;
      if (!cur || id === activeIdRef.current || !getTab(cur, id)) swipeX.value = 0;
      selectTab(id);
    },
    [tabs, selectTab, swipeX],
  );

  // ---- pop-up card ----
  const prompt = popupsApi.promptFor(popups, activeId);
  const runRequest = useCallback(
    (id: string, req: PopupRequest) => {
      if (req.kind === 'window') {
        openTabChecked({ url: req.url, opener: id });
      } else if (req.kind === 'redirect') {
        view(id)?.followRedirect(req.url).catch(() => {});
      } else {
        view(id)
          ?.openApp(req.url)
          .then((r) => {
            if (r.opened || r.fallbackBlocked) return;
            if (r.fallbackUrl) view(id)?.followRedirect(r.fallbackUrl).catch(() => {});
            else showNotice({ message: browserTabs.popup.noApp }, 4000);
          });
      }
    },
    [openTabChecked, view, showNotice],
  );
  const popupOpen = useCallback(() => {
    const id = activeIdRef.current;
    const r = popupsApi.open(getPopups(), id);
    setPopups(() => r.state);
    if (r.request) runRequest(id, r.request);
  }, [setPopups, runRequest]);
  // Scrim and Back: block this once, remember nothing.
  const popupDismiss = useCallback(() => setPopups((p) => popupsApi.dismiss(p, activeIdRef.current)), [setPopups]);
  // Block: this request and the site's later ones are refused, and the site joins the block list.
  const popupBlock = useCallback(() => {
    const id = activeIdRef.current;
    const cur = popupsApi.promptFor(getPopups(), id);
    const bp = getBrowserPrefs();
    const r = popupsApi.blockForSite(getPopups(), id, bp.popupBlockHosts);
    setPopups(() => r.state);
    if (cur) {
      recordPopupBlockStored(
        { sourceUrl: cur.first.sourceUrl, url: cur.first.url, kind: cur.first.kind, at: Date.now() },
        bp.privateBrowsing,
      );
    }
    const host = r.host;
    if (!host) return;
    beforeSiteChoice(host, bp.privateBrowsing);
    updateBrowserPrefs((p) => ({ popupBlockHosts: popupsApi.addSiteHost(p.popupBlockHosts, host) }));
    showNotice(
      {
        message: browserSettingsCopy.popupCard.blockedOn(host),
        actionLabel: browserSettingsCopy.popupCard.undo,
        onAction: () => updateBrowserPrefs((p) => ({ popupBlockHosts: popupsApi.undoBlockForSite(p.popupBlockHosts, host) })),
      },
      5000,
    );
  }, [setPopups, showNotice]);
  const popupAlways = useCallback(() => {
    const id = activeIdRef.current;
    const r = popupsApi.allowForSite(getPopups(), id, prefs.popupAllowHosts);
    setPopups(() => r.state);
    if (r.host) {
      const host = r.host;
      // In a private tab the site's lists are recorded first, so leaving private browsing can put them back.
      beforeSiteChoice(host, prefs.privateBrowsing);
      // Never in both lists: allowing a site takes it off the block list.
      updateBrowserPrefs((p) => ({ popupAllowHosts: r.allowHosts, popupBlockHosts: popupsApi.removeSiteHost(p.popupBlockHosts, host) }));
    }
    if (r.request) runRequest(id, r.request);
  }, [setPopups, runRequest, prefs.popupAllowHosts, prefs.privateBrowsing]);

  // ---- back ----
  // Android back: leave a fullscreen video (the view reports canGoBack while one is up), then close the address bar,
  // find in page, the switcher, the long-press menu or the pop-up card, then go back in the page, then close a tab that has an opener, then leave.
  const handleBack = useCallback((): boolean => {
    if (editing) {
      // The keyboard takes the first Back by itself; this runs when it is already down (or hidden by a scroll).
      leaveEditing();
      return true;
    }
    if (findOpen) {
      closeFind();
      return true;
    }
    if (switcherOpen) {
      setSwitcherOpen(false);
      return true;
    }
    if (linkTarget) {
      setLinkTarget(null);
      return true;
    }
    if (mediaHit) {
      setMediaHit(null);
      return true;
    }
    if (prompt) {
      popupDismiss();
      return true;
    }
    const cur = tabs.ref.current;
    if (!cur) return false;
    const next = backTarget(cur, activeId, !!page?.canGoBack);
    if (next === 'goBack') {
      patch(activeId, (d) => { d.blockedRedirects = undefined; });
      view()?.goBack();
      return true;
    }
    if (next === 'leave') {
      // Leaving from a sign-in tab closes it without recording a sign-in.
      const site = signInForTab(activeId);
      if (site) tabs.closeSignIn(site);
      return false;
    }
    tabs.close(activeId);
    return true;
  }, [editing, leaveEditing, findOpen, closeFind, switcherOpen, linkTarget, mediaHit, prompt, popupDismiss, tabs, activeId, page?.canGoBack, view, patch]);
  useFocusEffect(
    useCallback(() => {
      setViewOwner(instanceId);
      const sub = BackHandler.addEventListener('hardwareBackPress', handleBack);
      return () => {
        sub.remove();
        void flushTabs();
      };
    }, [handleBack, instanceId]),
  );
  // Leaving the browser (or closing it) drops a .torrent that is still loading.
  useFocusEffect(
    useCallback(
      () => () => {
        pendingTorrent.current?.abort();
        pendingTorrent.current = null;
      },
      [],
    ),
  );

  // Private browsing: turning Private browsing off wipes private cookies and cache immediately, even while the Browse tab stays mounted.
  const prevPrivateRef = useRef(prefs.privateBrowsing);
  useEffect(() => {
    if (prevPrivateRef.current && !prefs.privateBrowsing) {
      void privateSession.wipe();
      endPrivateSiteChoices();
    }
    prevPrivateRef.current = prefs.privateBrowsing;
  }, [prefs.privateBrowsing]);

  // Private browsing: really leaving the browser wipes the cookies of the hosts seen. Moving between the Browse tab and
  // other tabs is not leaving (the tab screen stays mounted and its private tabs stay open), so this runs on unmount
  // only, and only when no other browser screen is still mounted after a short wait (the Browse tab and the /browser
  // route share one tab set). A session that is never left this way is wiped at the next app start (_layout.tsx).
  useEffect(() => {
    mountedScreens += 1;
    return () => {
      mountedScreens -= 1;
      setTimeout(() => {
        if (mountedScreens === 0) {
          void privateSession.wipe();
          endPrivateSiteChoices();
        }
      }, 300);
    };
  }, []);

  // ---- found list (per active tab) ----
  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  const offerUndo = useCallback((message: string, ids: string[]) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    if (ids.length === 0) return setUndo(null);
    setUndo({ message, ids });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }, []);

  const removeOne = useCallback(
    (item: FoundItem) => {
      const r = dismissIds(dismissed, found, [item.id]);
      patch(activeIdRef.current, (d) => {
        d.dismissed = r.next;
      });
      offerUndo(foundTray.removed(item.name), r.added);
    },
    [dismissed, found, offerUndo, patch],
  );

  const clearAll = useCallback(() => {
    const r = dismissAllVisible(dismissed, found);
    patch(activeIdRef.current, (d) => {
      d.dismissed = r.next;
    });
    offerUndo(foundTray.cleared(r.added.length), r.added);
  }, [dismissed, found, offerUndo, patch]);

  const undoDismiss = useCallback(() => {
    if (!undo) return;
    patch(activeIdRef.current, (d) => {
      d.dismissed = restoreIds(d.dismissed, undo.ids);
    });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
  }, [undo, patch]);

  // Empties what the screen hid and what it listed, then asks the view to report the page again.
  // VIEW_GONE means the view is already gone (the screen is closing), so a rejection is ignored.
  const scanAgain = useCallback(() => {
    patch(activeIdRef.current, (d) => {
      d.dismissed = new Set();
      d.found = [];
    });
    setUndo(null);
    haptic('select');
    view()?.resetFound().catch(() => {});
  }, [patch, view]);

  // A missing-site notice that arrived while this tab was in the background shows now.
  useEffect(() => {
    const d = activeId ? getData(activeId) : null;
    if (!d?.missing) return;
    const message = d.missing;
    patch(activeId, (x) => void (x.missing = undefined));
    showNotice({ message }, 3000);
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- events from each tab's view (the id is the tab that raised it) ----
  const impl: TabHandlers = {
    onPage: (id, e) => {
      let skipRecord = false;
      let newDocument = false;
      patch(id, (d) => {
        d.page = e;
        if (e.loading) {
          d.crashed = false;
          // A certificate refusal belongs to the load that failed, not to every later progress event, so it follows
          // the view's own flag below instead of clearing here.
          if (d.refused !== 'ssl') d.refused = null;
        }
        if (e.sslRefused) d.refused = 'ssl';
        else if (e.sslRefused === false && d.refused === 'ssl') d.refused = null;
        // The blocked page stays over the empty page it replaced, and goes once the tab is somewhere else.
        if (d.blockedPage && e.url && e.url !== d.blockedPage.url) d.blockedPage = null;
        // A blocked page is the empty page Maglev put in its place: what you were kept from doesn't belong in History.
        skipRecord = d.crashed || d.refused != null || d.blockedPage != null;
        if (e.url !== d.lastUrl) {
          const movedDocument = isNewDocument(d.lastUrl, e.url);
          if (d.lastUrl && e.url.split('#', 1)[0] !== d.lastUrl.split('#', 1)[0]) {
            d.blockedRedirects = undefined;
          }
          newDocument = true;
          // The page went somewhere else, so a notice kept for the failed one no longer applies.
          d.missing = undefined;
          d.lastUrl = e.url;
          d.notes.clear();
          d.hint = 'idle';
          // A new document starts a new list. Files already tagged with it (found before this event) stay.
          d.found = pruneToPage(d.found, e.url);
          // Only a real move forgets what was cleared. A #fragment change (a player that rewrites it) is the same page.
          if (movedDocument) d.dismissed = new Set();
        }
        // A title that arrives after a file was found names that file's page, never another one.
        if (e.loading === false && e.title) d.found = fillPageTitle(d.found, e.url, e.title);
      });
      // A new document drops the highlights with it, so the find bar closes.
      if (newDocument && id === findTab.current) closeFind();
      // Private browsing: remember the host so its cookies are wiped when the browser is left (privateHosts.ts).
      if (getBrowserPrefs().privateBrowsing && !signInForTab(id)) privateSession.note(e.url);
      if (e.loading === false && e.url && pendingBegin.current.delete(id)) beginSignInNote(id);
      // A sign-in tab's pages (a login form, a consent screen) are not browsing history.
      if (signInForTab(id)) skipRecord = true;
      // Only a finished load is recorded. The store skips non-web addresses, repeats and the off setting.
      if (e.loading === false && !skipRecord) {
        recordVisit({ url: e.url, title: e.title ?? '' }).catch(() => {});
      }
      const cur = tabs.ref.current ? getTab(tabs.ref.current, id) : undefined;
      if (cur && e.url && (cur.url !== e.url || cur.title !== (e.title ?? ''))) {
        tabs.update(id, { url: e.url, title: e.title ?? '' });
        if (cur.url !== e.url) {
          setPopups((p) => popupsApi.drop(p, id, 'navigated').state);
          if (id === activeIdRef.current) setUndo(null);
        }
      }
    },
    onFound: (id, e) => {
      if (getBrowserPrefs().privateBrowsing && !signInForTab(id)) for (const it of e.items) privateSession.note(it.url);
      patch(id, (d) => void (d.found = mergeFound(d.found, e.items)));
    },
    onBlockedCount: (id, e) => {
      // Private browsing is checked on the pref, not per tab: a block made while it was on is never counted later.
      noteBlockedTotal(id, e.view, e.total, getBrowserPrefs().privateBrowsing);
      patch(id, (d) => void (d.blocked = e.page));
    },
    onBlockedPage: (id, e) => patch(id, (d) => void (d.blockedPage = e)),
    onReloadState: (id, e) => {
      if (e.state === 'start' && getData(id).blockedRedirects?.length) {
        patch(id, (d) => { d.blockedRedirects = undefined; });
      }
    },
    onDownloadRequest: (id, e) => {
      if (getBrowserPrefs().privateBrowsing && !signInForTab(id)) privateSession.note(e.url);
      const d = getData(id);
      // The navigation became a download: the page is not loading any more.
      patch(id, (x) => void (x.page = x.page && x.page.loading ? { ...x.page, loading: false } : x.page));
      // A download the page started without a tap only joins the Files list (the view already added it).
      if (!opensSaveSheet(e.tapped)) {
        // A held download is never silent; the notice opens the Files tray where it was listed.
        if (id === activeIdRef.current) {
          showNotice({ message: DOWNLOAD_HELD_NOTICE, actionLabel: DOWNLOAD_HELD_ACTION, onAction: () => setTrayOpen(true) }, 6000);
        }
        return;
      }
      // A playlist is a video, not a text file: it goes to the stream sheet.
      const streamKind = e.handed ? null : playlistKind(e.mime, e.url);
      if (streamKind) {
        openStreamFor(e.url, streamKind, { pageUrl: e.referer || d.page?.url || '', pageTitle: d.page?.title ?? '', referer: e.referer, userAgent: e.userAgent || d.page?.userAgent || '' });
        return;
      }
      openTarget({
        url: e.url,
        name: e.name || nameFromUrl(e.url),
        size: e.size,
        mime: e.mime,
        pageUrl: e.referer || d.page?.url || '',
        // The page's title names the file only when the page is the file itself, not a page that links to it.
        pageTitle: isSameUrl(e.url, d.page?.url) ? d.page?.title ?? '' : '',
        userAgent: e.userAgent || d.page?.userAgent || '',
        ...(e.handed ? { fromPage: true, installer: e.installer === true } : {}),
      });
    },
    onMagnet: (_id, e) => toAddTorrent(e.uri),
    onRefused: (id, e) => {
      if (e.reason === 'ssl' || e.reason === 'local') {
        patch(id, (d) => void (d.refused = e.reason as 'ssl' | 'local'));
        return;
      }
      const message = QUIET_NOTICE[e.reason];
      const now = Date.now();
      // A missing site is the page's only explanation, so it is never dropped by the limit that quiets pop-up notices.
      const explainsFailure = e.reason === 'notFound' || e.reason === 'redirectNotFound';
      // A background tab keeps its explanation until you open it, since nothing else on the page says why it is empty.
      if (explainsFailure && message && id !== activeIdRef.current) {
        patch(id, (d) => void (d.missing = message));
        return;
      }
      if (id !== activeIdRef.current || !message || (!explainsFailure && !noticeAllowed(lastNoticeAt.current, now))) return;
      if (!explainsFailure) lastNoticeAt.current = now;
      showNotice({ message }, 3000);
    },
    onCrashed: (id) => patch(id, (d) => void (d.crashed = true)),
    onPageNote: (id, e) => {
      const d = getData(id);
      // The two notes about the player show once per tab; a file the user just asked for always says how it went.
      const once = e.note === 'drm' || e.note === 'blob';
      if (id !== activeIdRef.current || (once && d.notes.has(e.note))) return;
      if (once) d.notes.add(e.note);
      showNotice({ message: pageNoteMessage(e.note) }, 5000);
    },
    onNewWindow: (id, e) => {
      // A window a sign-in tab opened on a tap ("Continue with Google") keeps the sign-in bar. Without a tap it is an
      // ordinary tab, as before.
      if (e.gesture && signInForTab(id)) {
        const r = tabs.openFromTab(id, e.url);
        if (r.result === 'cap') showNotice({ message: browserTabs.capNotice }, 4000);
        return;
      }
      void openTabChecked({ url: e.url, opener: id });
    },
    onPopupRequest: (id, e) => {
      // A tapped pop-up from a sign-in tab opens as a child tab with the bar, with no prompt, whatever the pop-up policy.
      if (e.kind === 'window' && e.gesture && signInForTab(id)) {
        const r = tabs.openFromTab(id, e.url);
        if (r.result === 'cap') showNotice({ message: browserTabs.capNotice }, 4000);
        return;
      }
      if (e.blocked) {
        implRef.current.onPopupBlocked(id, { url: e.url, kind: e.kind, sourceUrl: e.sourceUrl });
        return;
      }
      setPopups((p) => popupsApi.request(p, id, { url: e.url, kind: e.kind, sourceUrl: e.sourceUrl }));
    },
    onPopupBlocked: (id, e) => {
      setPopups((p) => popupsApi.noteBlocked(p, id));
      // The link and its source site go to the blocked pop-ups log (never in Private browsing). A pop-up refused
      // past the capture cap has no address yet: it is counted, but a row with no link would be useless.
      if (e.url) {
        if (e.siteRedirect) {
          const { url, sourceUrl, siteRedirect } = e;
          if (getBrowserPrefs().redirectBlockHosts.includes(redirectSiteKey(sourceUrl))) {
            const previous = getData(id).blockedRedirects;
            const attempts = appendBlockedRedirect(previous ?? [], { url, sourceUrl, canOpenOnce: siteRedirect.canOpenOnce });
            if (attempts !== previous) patch(id, (d) => { d.blockedRedirects = attempts; });
          }
        }
        recordPopupBlockStored({ sourceUrl: e.sourceUrl, url: e.url, kind: e.kind, at: Date.now() }, getBrowserPrefs().privateBrowsing);
      }
    },
    onLongPress: (id, e) => {
      if (id === activeIdRef.current) setLinkTarget(e);
    },
    onFindResult: (id, e) => {
      if (id === findTab.current) setFindResult(e);
    },
    // A long press over a video. The payload is checked in parseMediaHit; images stay on the link menu.
    onMediaHit: (id, e) => {
      if (id !== activeIdRef.current) return;
      const hit = parseMediaHit(e.json);
      if (hit && hit.kind === 'video' && hasMenu(buildMediaMenu(hit))) setMediaHit(hit);
    },
  };
  const implRef = useRef(impl);
  implRef.current = impl;
  // The views get one stable object that always calls the latest handlers.
  const handlers = useMemo<TabHandlers>(() => {
    const keys = Object.keys(impl) as (keyof TabHandlers)[];
    return Object.fromEntries(keys.map((k) => [k, (...a: unknown[]) => (implRef.current[k] as (...x: unknown[]) => void)(...a)])) as unknown as TabHandlers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- link menu actions ----
  const openLinkInTab = useCallback(
    (url: string, background: boolean) => {
      const r = openTabChecked({ url, opener: activeIdRef.current, background });
      const id = r.id;
      if (background && id) {
        afterSheetCloses(() => showNotice({ message: browserTabs.openedInNewTab, actionLabel: browserTabs.switchTo, onAction: () => tabs.select(id) }, 5000));
      }
    },
    [openTabChecked, showNotice, tabs],
  );
  const downloadLink = useCallback(
    (url: string) => {
      const d = getData(activeIdRef.current);
      openTarget({ url, name: nameFromUrl(url), size: null, pageUrl: d.page?.url ?? '', userAgent: d.page?.userAgent ?? '' });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openTarget],
  );
  const notify = useCallback((message: string) => showNotice({ message }, 2500), [showNotice]);
  // A video manifest from the media menu goes through the same stream sheet as a found one.
  // The request's referer (an iframe player) and user agent go with it: the host may check them, as the first probe did.
  const openStreamFor = useCallback((url: string, kind: 'hls' | 'dash', from: { pageUrl: string; pageTitle: string; referer?: string | null; userAgent?: string }) => {
    setStreamItem({
      id: `media:${url}`, url, kind: 'video', mime: null, ext: kind === 'hls' ? 'm3u8' : 'mpd', name: nameFromUrl(url), size: null,
      width: null, height: null, source: 'page', stream: kind, pageUrl: from.pageUrl, pageTitle: from.pageTitle,
      ...(from.referer ? { referer: from.referer } : {}), ...(from.userAgent ? { userAgent: from.userAgent } : {}),
    });
  }, []);
  const streamFromHit = useCallback((hit: MediaHit, url: string, kind: 'hls' | 'dash') => {
    const d = getData(activeIdRef.current);
    setStreamItem({
      id: `media:${url}`,
      url,
      kind: 'video',
      mime: null,
      ext: null,
      name: nameFromUrl(url),
      size: null,
      width: null,
      height: null,
      source: 'page',
      stream: kind,
      pageUrl: hit.pageUrl || d.page?.url || '',
      pageTitle: d.page?.title ?? '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Clear this site's data". Cookies of the host and its parent domains (Search's hosts are left alone), then
  // local and session storage in the page, then a reload.
  const clearSiteData = useCallback(async () => {
    setClearSiteOpen(false);
    const id = activeIdRef.current;
    const url = getData(id).page?.url ?? '';
    const targets = hostsToWipe([url], keepHosts()).map((h) => `https://${h}/`);
    try {
      if (targets.length > 0) await clearCookies(targets);
    } catch {
      // Best effort: storage and reload still run.
    }
    try {
      await view(id)?.clearSiteStorage();
    } catch {
      // VIEW_GONE: the page is already closed.
    }
    view(id)?.reload();
    haptic('done');
    showNotice({ message: browserTabs.thisPage.clearSiteDone }, 3000);
  }, [view, showNotice]);

  // Each file goes through the single-download path. One failure never stops the rest; Retry runs the failed ones.
  const runBatchFor = useCallback(
    async (items: FoundItem[]) => {
      const deps = { headersFor: downloadHeaders, probeUrl, startDownload };
      const userAgent = page?.userAgent ?? '';
      const result = await runBatch(items, (item) =>
        startFound(deps, { url: item.url, pageUrl: item.pageUrl || page?.url || '', userAgent: item.userAgent || userAgent, referer: item.referer }, statsOption(browserTag(getBrowserPrefs().privateBrowsing))),
      );
      haptic(result.failed.length === 0 ? 'commit' : 'fail');
      showNotice(
        {
          message: notices.browser.batchDone(result.added, result.duplicate, result.failed.length),
          ...(result.failed.length > 0 ? { actionLabel: 'Retry', onAction: () => void runBatchFor(result.failed) } : {}),
        },
        result.failed.length > 0 ? 8000 : 5000,
      );
    },
    [page?.url, page?.userAgent, probeUrl, startDownload, showNotice],
  );

  const pickFile = (item: FoundItem) => {
    setTrayOpen(false);
    // A found stream (HLS or DASH) always opens the stream sheet, whatever site the page is on. Sending it back to a read
    // of the page would loop: a site that only streams answers that read with "Save this one from Maglev's browser".
    if (item.stream) {
      setStreamItem(item);
      return;
    }
    // A video found on a video site (YouTube, X, Instagram): its address is the page or a stream the site guards, not
    // a file. The add sheet reads the page through Video sites and lists qualities, like long-press does (mediaHit.ts).
    const sitePage = isVideoSiteUrl(item.url) ? item.url : isVideoSiteUrl(item.pageUrl || page?.url || '') ? item.pageUrl || page?.url || '' : '';
    if (item.kind === 'video' && sitePage) {
      router.push({ pathname: '/add-download', params: { url: sitePage, ...privateParam() } });
      return;
    }
    openTarget({
      url: item.url,
      name: item.name,
      size: item.size,
      pageUrl: item.pageUrl || page?.url || '',
      // A video belongs to the page it plays on; any other file only when the page is the file itself.
      pageTitle: item.kind === 'video' || isSameUrl(item.url, item.pageUrl || page?.url) ? item.pageTitle || (isSameUrl(item.pageUrl, page?.url) ? page?.title ?? '' : '') : '',
      mime: item.mime,
      referer: item.referer,
      userAgent: item.userAgent || page?.userAgent || '',
      installer: isInstaller(item),
    });
  };

  const copy = async (text: string) => {
    try {
      await Clipboard.setStringAsync(text);
      haptic('done');
      showNotice({ message: notices.browser.linkCopied }, 2500);
    } catch {
      haptic('fail');
      showNotice({ message: notices.browser.linkCopyFailed });
    }
  };

  // The address bar's copy button shows its own check, so no toast.
  const copyQuiet = async (text: string): Promise<boolean> => {
    try {
      await Clipboard.setStringAsync(text);
      haptic('done');
      return true;
    } catch {
      haptic('fail');
      showNotice({ message: notices.browser.linkCopyFailed });
      return false;
    }
  };

  const pageHost = page ? hostOf(page.url) : tab?.url ? hostOf(tab.url) : '';
  const idleText = page?.url || tab?.url ? pageHost : '';
  const allowedHere = isAllowedHost(prefs.allowAdsHosts, pageHost);
  const redirectHost = redirectSiteKey(pageHost);
  const redirectsBlockedHere = prefs.redirectBlockHosts.includes(redirectHost);
  const currentRedirects = data.crashed || data.refused ? [] : (data.blockedRedirects ?? []).filter((attempt) =>
    prefs.redirectBlockHosts.includes(redirectSiteKey(attempt.sourceUrl)));
  const hasBlockedRedirect = currentRedirects.length > 0;
  const openRedirect = (attempt: BlockedRedirect, save = false) => {
    const current = getData(activeId);
    if (activeIdRef.current !== activeId || current.crashed || current.refused ||
        !attempt.canOpenOnce || !hostOf(attempt.url) || !current.blockedRedirects?.includes(attempt) ||
        !getBrowserPrefs().redirectBlockHosts.includes(redirectSiteKey(attempt.sourceUrl))) return;
    const nativeView = view(activeId);
    if (!nativeView) return;
    if (save) {
      const pair = redirectPair(attempt.sourceUrl, attempt.url);
      if (!pair || getBrowserPrefs().privateBrowsing) return;
      updateBrowserPrefs((p) => ({ redirectAllowPairs: [...p.redirectAllowPairs, pair] }));
    }
    patch(activeId, (d) => { d.blockedRedirects = undefined; });
    setSiteOpen(false);
    void nativeView.followRedirect(attempt.url).catch(() => {});
  };
  const popupsAllowedHere = hostAllowed(pageHost, prefs.popupAllowHosts);
  const popupsBlockedAtSite = hostAllowed(pageHost, prefs.popupBlockHosts);
  const popupsBlockedHere = popupsApi.blockedOnPage(popups, activeId);
  const loading = !!page?.loading;
  const tabCount = tabsState?.tabs.length ?? 1;

  // The page menu's Reload row, which shows Stop while the page loads.
  const reloadOrStop = () => {
    haptic('tap');
    if (loading) {
      view()?.stop();
      patch(activeId, (d) => void (d.page = d.page ? { ...d.page, loading: false } : d.page));
    } else view()?.reload();
  };

  // "Reload without blocking" for this visit only; the view ends it when the tab goes to another site.
  const visitExempt = !!page?.visitExempt;
  const setVisitExempt = (on: boolean) => {
    haptic('select');
    setMenuOpen(false);
    view()?.setVisitExempt(on);
  };

  // The blocked page's ways out. Go back returns to the page before, or to the start page when there is none.
  const blockedPage = data.blockedPage;
  const leaveBlockedPage = () => {
    haptic('tap');
    const id = activeIdRef.current;
    patch(id, (d) => void (d.blockedPage = null));
    if (page?.canGoBack) view()?.goBack();
    else tabs.update(id, { url: '', title: '' });
  };
  const openBlockedAnyway = () => {
    if (!blockedPage) return;
    haptic('tap');
    patch(activeIdRef.current, (d) => void (d.blockedPage = null));
    view()?.openAnyway(blockedPage.url);
  };
  const retryBlockedPage = () => {
    haptic('tap');
    patch(activeIdRef.current, (d) => void (d.blockedPage = null));
    view()?.reload();
  };

  const toggleAds = () => {
    const key = siteKey(pageHost);
    const nowAllowed = !allowedHere;
    reloadAfterSiteSwitch.current = { id: activeIdRef.current, exempt: visitExempt };
    beforeSiteChoice(pageHost, prefs.privateBrowsing);
    updateBrowserPrefs((p) => ({ allowAdsHosts: toggleAllowedHost(p.allowAdsHosts, pageHost) }));
    haptic('select');
    setMenuOpen(false);
    setSiteOpen(false);
    showNotice({ message: nowAllowed ? notices.browser.adsAllowed(key) : notices.browser.adsBlocked(key) }, 3000);
  };

  const setRedirectsBlocked = (blocked: boolean) => {
    if (!redirectHost) return;
    // Like the pop-up and ad switches: a private tab's choice is put back when the private session ends.
    beforeSiteChoice(redirectHost, prefs.privateBrowsing);
    updateBrowserPrefs((p) => ({
      redirectBlockHosts: setRedirectBlock(p.redirectBlockHosts, redirectHost, blocked),
    }));
  };

  // The site's pop-up choice. A site is in at most one of the two lists.
  const popupSiteMode: PopupSiteMode = popupsBlockedAtSite ? 'block' : popupsAllowedHere ? 'allow' : 'ask';
  const effectivePopupMode = popupSiteMode === 'ask' ? prefs.popupPolicy : popupSiteMode;
  const pageUrl = page?.url ?? tab?.url ?? '';
  const pageTitle = page?.title ?? tab?.title ?? '';
  const isWebPage = /^https?:\/\//i.test(page?.url ?? '');
  const savedHere = pageUrl ? findBookmark(bookmarks, pageUrl) : undefined;
  // The Site settings row's live summary: "Ads blocked · Pop-ups: Ask · 3 blocked here".
  const blockedHereTotal = blocked + popupsBlockedHere;
  const siteSummary = [
    prefs.adBlock ? (allowedHere || visitExempt ? pageMenuCopy.adsAllowed : pageMenuCopy.adsBlocked) : null,
    pageMenuCopy.popupsSummary(effectivePopupMode === 'allow' ? 'Allow' : effectivePopupMode === 'block' ? 'Block' : 'Ask'),
    blockedHereTotal > 0 ? pageMenuCopy.blockedHere(blockedHereTotal) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const setPopupSite = (mode: PopupSiteMode) => {
    if (mode === popupSiteMode || !pageHost) return;
    // Drop every entry that covers this page (a parent site too), then add this site to the chosen list.
    const elsewhere = (list: string[]) => list.filter((e) => !popupsApi.hostAllowed(pageHost, [e]));
    beforeSiteChoice(pageHost, prefs.privateBrowsing);
    updateBrowserPrefs((p) => ({
      popupAllowHosts: mode === 'allow' ? popupsApi.addSiteHost(elsewhere(p.popupAllowHosts), pageHost) : elsewhere(p.popupAllowHosts),
      popupBlockHosts: mode === 'block' ? popupsApi.addSiteHost(elsewhere(p.popupBlockHosts), pageHost) : elsewhere(p.popupBlockHosts),
    }));
    haptic('select');
  };

  return (
    <SafeAreaView style={styles.root} edges={inTab ? ['top', 'left', 'right'] : ['top', 'left', 'right', 'bottom']}>
      {findOpen ? (
        <FindBar
          result={findResult}
          onSearch={(q) => {
            setFindResult(null);
            const id = findTab.current;
            if (id) view(id)?.findInPage(q).catch(() => {});
          }}
          onStep={(forward) => {
            const id = findTab.current;
            if (id) view(id)?.findNext(forward).catch(() => {});
          }}
          onClose={closeFind}
        />
      ) : editing ? (
      <View style={styles.editBar}>
        <IconButton icon="back" size={24} color={colors.text} accessibilityLabel={addressCopy.back} onPress={leaveEditing} />
        <View style={[styles.address, styles.addressEditing]}>
          {prefs.privateBrowsing ? (
            <PixelIcon name="shield" size={16} color={colors.accent} accessibilityLabel={historyCopy.settings.privateIndicator} />
          ) : null}
          <View style={styles.addressInput}>
            <TextField
              bare
              mono
              autoFocus
              ref={inputRef}
              value={draft}
              onChangeText={(t) => {
                setSelection(undefined);
                setDraft(t);
              }}
              onSubmitEditing={() => {
                haptic('tap');
                leaveEditing();
                go(draft);
              }}
              selection={selection}
              selectTextOnFocus
              returnKeyType="go"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              placeholder="Search or type an address"
              style={styles.input}
              numberOfLines={1}
              accessibilityLabel="Address"
            />
          </View>
          {draft !== '' ? (
            <Pressable
              onPress={() => {
                setDraft('');
                inputRef.current?.focus();
              }}
              accessibilityRole="button"
              accessibilityLabel={addressCopy.clear}
              hitSlop={{ top: 0, bottom: 0, left: 8, right: 8 }}
              style={styles.clearButton}
            >
              <PixelIcon name="close" size={20} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>
      ) : (
      <AddressSwipe
        strip={strip}
        activeId={activeId}
        enabled={ready}
        canFocusAddress={ready}
        onFocusAddress={() => startEditing()}
        onSelect={selectFromSwipe}
        offset={swipeX}
        pageWidth={pageWidth}
        onOpenSwitcher={() => setSwitcherOpen(true)}
        trailing={
          <>
            <Pressable
              onPress={() => {
                haptic('select');
                setSwitcherOpen(true);
              }}
              onLongPress={newTab}
              accessibilityRole="button"
              accessibilityLabel={browserTabs.tabButtonLabel(tabCount)}
              disabled={!ready}
              style={styles.tabButton}
            >
              <View style={styles.tabBox}>
                <Text style={styles.tabCount} numberOfLines={1}>
                  {tabCount > 99 ? browserTabs.tabButtonMany : tabCount}
                </Text>
              </View>
            </Pressable>
            <Pressable
              ref={menuRef}
              onPress={() => setMenuOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="More"
              disabled={!ready}
              style={styles.tabButton}
            >
              <PixelIcon name="more" size={20} color={colors.text} />
            </Pressable>
          </>
        }>
        <View style={styles.address}>
          {prefs.privateBrowsing ? (
            <PixelIcon name="shield" size={16} color={colors.accent} accessibilityLabel={historyCopy.settings.privateIndicator} />
          ) : null}
          {page?.url && findBookmark(bookmarks, page.url) ? (
            <PressableScale
              onPress={() => {
                haptic('select');
                setBookmarkEditOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={bookmarkCopy.savedIndicator}
              hitSlop={14}
              style={styles.savedIcon}
            >
              <PixelIcon name="bookmark" size={16} color={colors.accent} />
            </PressableScale>
          ) : null}
          {/* A still tap opens Site settings. Like the tab count and ⋮, it is a gesture-handler press, so a swipe that starts here still switches tabs. */}
          {page?.url || hasBlockedRedirect ? (
            <Pressable
              onPress={() => {
                haptic('select');
                setSiteOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={[
                siteSheetCopy.padlockLabel,
                page?.url ? (page.secure ? siteSheetCopy.secure : siteSheetCopy.notSecure) : null,
                hasBlockedRedirect ? siteSheetCopy.redirectBlocked : null,
              ].filter(Boolean).join(', ')}
              hitSlop={{ top: 0, bottom: 0, left: 10, right: 10 }}
              style={[styles.padlock, hasBlockedRedirect && styles.redirectControl]}
            >
              <PixelIcon
                name={page?.url ? (page.secure ? 'lock' : 'warning') : 'shield'}
                size={16}
                color={page?.url && !page.secure ? colors.warning : colors.textMuted}
              />
              {hasBlockedRedirect ? <Text style={styles.redirectLabel}>{siteSheetCopy.redirectBlocked}</Text> : null}
            </Pressable>
          ) : null}
          {/* Idle, the address is a plain label that can never take focus. AddressSwipe's tap calls startEditing. */}
          <View pointerEvents="none" style={styles.addressInput}>
            <Text
              style={[styles.idleLabel, !idleText && styles.idlePlaceholder]}
              numberOfLines={1}
              accessibilityRole="button"
              accessibilityLabel="Address"
              accessibilityHint="Double tap to type an address"
            >
              {idleText || 'Search or type an address'}
            </Text>
          </View>
        </View>
        </AddressSwipe>
      )}
      <View style={styles.progress}>{loading ? <ProgressBar progress={(page?.progress ?? 0) / 100} indeterminate={!page || page.progress <= 0} /> : null}</View>

      {/* "Get a new link from the page": says what to tap, and Cancel puts the download back as it was. It sits above the
          page in the column, not over it: a page's own heading would draw on top of an overlay. */}
      {relink.target ? (
        <View style={styles.relinkBanner}>
          <Banner tone="info" title={RELINK.waitingBanner(relink.target.download.name)} actionLabel="Cancel" onAction={() => relink.end(false)} testID="relink-banner" />
        </View>
      ) : null}
      <View style={styles.body} onLayout={(e: LayoutChangeEvent) => (pageWidth.value = e.nativeEvent.layout.width)}>
        {tabsState && isOwner
          ? liveTabs(tabsState)
              .filter((t) => !isBlank(t))
              .map((t) => {
                if (!initialUrls.has(t.id)) initialUrls.set(t.id, t.url);
                return (
                  <TabWebView
                    key={t.id}
                    id={t.id}
                    url={initialUrls.get(t.id) ?? t.url}
                    urlSource={linkTabs.current.has(t.id) ? 'link' : 'typed'}
                    active={focused && appForeground && t.id === activeId}
                    slot={slotOf(t.id)}
                    offset={swipeX}
                    pageWidth={pageWidth}
                    adBlock={prefs.adBlock}
                    allowAdsHosts={prefs.allowAdsHosts}
                    desktopMode={desktop}
                    textZoom={prefs.browserTextZoom}
                    privateMode={prefs.privateBrowsing && !signInForTab(t.id)}
                    popupPolicy={prefs.popupPolicy}
                    popupAllowHosts={prefs.popupAllowHosts}
                    popupBlockHosts={prefs.popupBlockHosts}
                    redirectBlockHosts={prefs.redirectBlockHosts}
                    redirectAllowPairs={prefs.redirectAllowPairs}
                    blockThirdPartyCookies={prefs.blockThirdPartyCookies}
                    httpsFirst={prefs.httpsFirst}
                    globalPrivacyControl={prefs.globalPrivacyControl}
                    pullToRefresh
                    refreshColor={colors.accent}
                    refreshBackground={dark ? colors.surfaceRaised : colors.surface}
                    darkPages={prefs.darkPages && dark}
                    handlers={handlers}
                    register={registerView}
                  />
                );
              })
          : null}
        {/* A neighbour that is asleep or blank has no page to show mid-swipe, so a placeholder stands in. */}
        {isOwner
          ? [prevTab, nextTab].map((t) =>
              t && (t.state !== 'live' || isBlank(t)) ? (
                <TabPlaceholder key={`placeholder-${t.id}`} tab={t} slot={slotOf(t.id)} offset={swipeX} pageWidth={pageWidth} />
              ) : null,
            )
          : null}
        {/* A blank tab's page is the start page; it moves with the swipe like any other page. The slot stays mounted so
            it changes in the same commit as the tab views; without a start page it is hidden and takes no touches. */}
        <PageSlot slot={hasPage ? 'hidden' : 'active'} offset={swipeX} pageWidth={pageWidth} pointerEvents={hasPage ? 'none' : 'auto'}>
          {!hasPage ? (
            <StartPage
              privateMode={prefs.privateBrowsing}
              onOpen={(url, o) => {
                haptic('tap');
                if (o?.newTab) openTabChecked({ url });
                else go(url);
              }}
            />
          ) : null}
        </PageSlot>
        {data.refused ? (
          <View style={styles.floating}>
            <Banner
              tone="warning"
              title={data.refused === 'ssl' ? banners.browser.sslRefused.title : banners.browser.localRefused.title}
              body={data.refused === 'ssl' ? banners.browser.sslRefused.body : banners.browser.localRefused.body}
              onDismiss={() => patch(activeId, (d) => void (d.refused = null))}
              floating
            />
          </View>
        ) : null}
        {blockedPage && hasPage ? (
          <BlockedPage
            url={blockedPage.url}
            reason={blockedPage.reason}
            list={blockedPage.list}
            onGoBack={leaveBlockedPage}
            onOpenAnyway={openBlockedAnyway}
            onTryAgain={retryBlockedPage}
          />
        ) : null}
        {visitExempt && hasPage && !blockedPage ? (
          <View style={styles.visitNote}>
            <Banner tone="neutral" title={pageMenuCopy.visitOff} actionLabel={pageMenuCopy.visitOn} onAction={() => setVisitExempt(false)} />
          </View>
        ) : null}
        {data.crashed ? (
          <View style={styles.crashed}>
            <EmptyBlock
              icon="warning"
              error
              title={empty.browser.crashed.title}
              body={empty.browser.crashed.body}
              primary={{
                label: 'Reload',
                onPress: () => {
                  haptic('tap');
                  patch(activeId, (d) => void (d.crashed = false));
                  view()?.reload();
                },
              }}
            />
          </View>
        ) : null}
        {hasPage ? (
          <View style={styles.overlay} pointerEvents="box-none">
            {active ? (
              <PressableScale
                onPress={() => {
                  haptic('select');
                  openTransfers();
                }}
                accessibilityRole="button"
                accessibilityLabel={foundTray.downloadingLabel(activeLabel(active))}
                style={styles.activeChip}
              >
                <Text style={styles.activeText} numberOfLines={1}>
                  {activeLabel(active)}
                </Text>
              </PressableScale>
            ) : null}
            <Button
              label={`Files · ${found.length}`}
              icon="file"
              variant="secondary"
              accessibilityLabel={`Files, ${found.length} found`}
              onPress={() => {
                haptic('select');
                setTrayOpen(true);
              }}
            />
          </View>
        ) : null}
        {hintShown ? (
          <View style={styles.hint} pointerEvents="none" accessibilityLiveRegion="polite">
            <Text style={styles.hintText}>{foundHintText(found.length)}</Text>
          </View>
        ) : null}
        {editing ? (
          <HistorySuggestions
            text={draft}
            skip={page?.url || tab?.url || ''}
            pageTitle={page?.title}
            pageUrl={hasPage ? page?.url || tab?.url || '' : ''}
            copied={copied}
            onPick={(u) => {
              haptic('tap');
              leaveEditing();
              go(u);
            }}
            onFill={fillAddress}
            onCopy={copyQuiet}
            onShare={(u) => {
              Share.share({ message: u }).catch(() => {});
            }}
            onEdit={() => fillAddress(fullUrlRef.current)}
          />
        ) : null}
      </View>

      {isOwner && activeSignInSite ? <SignInBar privateOn={prefs.privateBrowsing} busy={signInBusy} onDone={() => void finishSignIn(activeSignInSite)} /> : null}

      <FoundTray visible={trayOpen} items={found} userAgent={page?.userAgent ?? ''} onRemove={removeOne} onClear={clearAll} transfers={transfers} onOpenTransfer={openTransfer} onScanAgain={scanAgain} onDownloadSelected={(items) => { setTrayOpen(false); setBatchItems(items); }} undo={undo} onUndo={undoDismiss} onClose={() => setTrayOpen(false)} onPick={pickFile} onPickStream={(item) => { setTrayOpen(false); setStreamItem(item); }} />
      <BatchSheet items={batchItems} onClose={() => setBatchItems(null)} onStart={(items) => void runBatchFor(items)} />
      <FoundDownloadSheet target={target} onClose={() => setTarget(null)} onStream={(t, kind) => { setTarget(null); openStreamFor(t.url, kind, { pageUrl: t.pageUrl, pageTitle: t.pageTitle ?? '', referer: t.referer, userAgent: t.userAgent }); }} onView={openTransfer} relink={relink.target} onRelinkDone={relink.end} />

      <StreamSheet
        item={streamItem}
        pageTitle={page?.title}
        pageUrl={page?.url}
        userAgent={page?.userAgent}
        onClose={() => setStreamItem(null)}
        onCopyLink={copyQuiet}
      />

      <LinkMenu target={linkTarget} onClose={() => setLinkTarget(null)} openInTab={openLinkInTab} download={downloadLink} addTorrent={toAddTorrent} notify={notify} />
      <MediaMenu
        hit={mediaHit}
        onClose={() => setMediaHit(null)}
        onSave={(_h, u) => afterSheetCloses(() => downloadLink(u))}
        onStream={streamFromHit}
        onOpenNewTab={(u) => openLinkInTab(u, false)}
        onCopy={(u) => afterSheetCloses(() => void copy(u))}
        onShare={(u) => {
          Share.share({ message: u }).catch(() => {});
        }}
        onShowFound={() => setTrayOpen(true)}
        onDownloadPage={(u) => router.push({ pathname: '/add-download', params: { url: u, ...privateParam() } })}
        onLinkOptions={(href) => afterSheetCloses(() => setLinkTarget({ kind: 'link', url: href, imageUrl: null, text: null }))}
      />
      <PopupCard prompt={prompt} onAllowOnce={popupOpen} onBlock={popupBlock} onAlwaysAllow={popupAlways} onDismiss={popupDismiss} />

      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)} title={hasPage ? historyCopy.menuTitlePage : historyCopy.menuTitleBlank} hideTitle returnFocusRef={menuRef}>
        <IconActionRow
          actions={[
            {
              key: 'back',
              icon: 'back',
              label: pageMenuCopy.back,
              disabled: !page?.canGoBack,
              onPress: () => {
                setMenuOpen(false);
                if (!handleBack()) leave();
              },
            },
            {
              key: 'bookmark',
              icon: 'bookmark',
              label: pageMenuCopy.bookmark,
              active: !!savedHere,
              disabled: !isWebPage,
              // Unsaved: save it. Saved: open the edit sheet (rename, move, remove). A long press does the same.
              onPress: () => {
                haptic('select');
                setMenuOpen(false);
                if (savedHere) afterSheetCloses(() => setBookmarkEditOpen(true));
                else addWithNotice(pageUrl, pageTitle, showNotice);
              },
              onLongPress: () => {
                if (!savedHere) return;
                haptic('select');
                setMenuOpen(false);
                afterSheetCloses(() => setBookmarkEditOpen(true));
              },
            },
            {
              key: 'reload',
              icon: loading ? 'stop' : 'retry',
              label: loading ? pageMenuCopy.stop : pageMenuCopy.reload,
              disabled: !hasPage,
              onPress: () => {
                setMenuOpen(false);
                reloadOrStop();
              },
            },
            {
              key: 'share',
              icon: 'share',
              label: pageMenuCopy.share,
              disabled: !isWebPage,
              onPress: () => {
                setMenuOpen(false);
                Share.share({ message: pageUrl, title: pageTitle }).catch(() => {});
              },
            },
            {
              key: 'forward',
              icon: 'forward',
              label: pageMenuCopy.forward,
              disabled: !page?.canGoForward,
              onPress: () => {
                setMenuOpen(false);
                patch(activeId, (d) => { d.blockedRedirects = undefined; });
                view()?.goForward();
              },
            },
          ]}
        />
        {hasPage ? (
          <>
            <ListRow icon="search" title={findCopy.menuRow} onPress={openFind} />
            <ListRow
              icon="interface"
              title={pageMenuCopy.desktopSite}
              accessory={<Toggle value={desktop} onValueChange={setDesktop} accessibilityLabel={pageMenuCopy.desktopSite} />}
            />
            {pageHost && isWebPage && prefs.adBlock && !allowedHere ? (
              <ListRow
                icon="shield"
                title={visitExempt ? pageMenuCopy.reloadWith : pageMenuCopy.reloadWithout}
                subtitle={visitExempt ? pageMenuCopy.reloadWithLine : pageMenuCopy.reloadWithoutLine}
                onPress={() => setVisitExempt(!visitExempt)}
              />
            ) : null}
            {pageHost ? (
              <ListRow
                icon="lock"
                title={pageMenuCopy.siteSettings}
                subtitle={siteSummary}
                onPress={() => {
                  setMenuOpen(false);
                  afterSheetCloses(() => setSiteOpen(true));
                }}
              />
            ) : null}
          </>
        ) : null}
        <ListRow
          icon="bookmark"
          title={bookmarkCopy.menuRow}
          onPress={() => {
            setMenuOpen(false);
            router.push('/browser-bookmarks');
          }}
        />
        <ListRow
          icon="clock"
          title={historyCopy.menuRow}
          onPress={() => {
            setMenuOpen(false);
            router.push('/browser-history');
          }}
        />
        <ListRow
          icon="settings"
          title={pageMenuCopy.browserSettings}
          onPress={() => {
            setMenuOpen(false);
            router.push('/settings/browser');
          }}
        />
        {/* Opened on top of the tabs, the browser has no tab bar to leave by; in the Browser tab another tab does it. */}
        {inTab ? null : (
          <ListRow
            icon="close"
            title={pageMenuCopy.closeBrowser}
            onPress={() => {
              setMenuOpen(false);
              leave();
            }}
          />
        )}
      </Sheet>

      <SiteSettingsSheet
        visible={siteOpen}
        onClose={() => setSiteOpen(false)}
        host={pageHost || hostOf(currentRedirects[0]?.sourceUrl ?? '')}
        secure={page?.url ? !!page.secure : undefined}
        tabId={activeId}
        blockedRedirects={currentRedirects}
        onOpenRedirect={openRedirect}
        onAllowRedirect={prefs.privateBrowsing ? undefined : (attempt) => openRedirect(attempt, true)}
        adBlockOn={prefs.adBlock}
        adsAllowed={allowedHere}
        adsBlockedCount={blocked}
        onToggleAds={toggleAds}
        popupMode={popupSiteMode}
        onPopupMode={setPopupSite}
        popupsBlockedCount={popupsBlockedHere}
        redirectsBlocked={redirectsBlockedHere}
        onToggleRedirects={redirectHost ? setRedirectsBlocked : undefined}
        onClear={
          isWebPage
            ? () => {
                setSiteOpen(false);
                afterSheetCloses(() => setClearSiteOpen(true));
              }
            : undefined
        }
      />

      <Dialog
        visible={clearSiteOpen}
        onClose={() => setClearSiteOpen(false)}
        title={browserTabs.thisPage.clearSiteTitle}
        actions={
          <>
            <Button label={browserTabs.thisPage.clearSiteAction} variant="danger" fullWidth onPress={() => void clearSiteData()} />
            <Button label="Cancel" variant="secondary" fullWidth onPress={() => setClearSiteOpen(false)} />
          </>
        }
      >
        <Text style={styles.dialogBody}>{browserTabs.thisPage.clearSiteBody(pageHost)}</Text>
      </Dialog>

      {switcherOpen && tabsState ? (
        <TabSwitcher
          tabs={switcherOrder(tabsState)}
          activeId={activeId}
          onSelect={selectTab}
          onClose={(id) => closeWithUndo([id])}
          onNewTab={newTab}
          onCloseAll={() => {
            setSwitcherOpen(false);
            closeWithUndo('all');
          }}
          onDismiss={() => setSwitcherOpen(false)}
        />
      ) : null}
      <BookmarkSheet visible={bookmarkEditOpen} onClose={() => setBookmarkEditOpen(false)} url={page?.url ?? ''} title={page?.title ?? ''} />
    </SafeAreaView>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    // The header bar itself lives in AddressSwipe. This is the text field's wrapper, which takes touches only while editing.
    addressInput: { flex: 1, minWidth: 0, flexDirection: 'row' },
    address: {
      flex: 1,
      minWidth: touch.min,
      height: touch.min,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
    },
    // A fixed 16×16 box centred in the bar, so the tappable icon lines up with the shield and lock beside it.
    padlock: { width: 24, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    redirectControl: { width: 'auto', flexDirection: 'row', gap: spacing.xs, paddingHorizontal: spacing.xs },
    redirectLabel: { ...type.body, fontSize: type.size.xs, color: c.warning },
    savedIcon: { width: 16, height: 16, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
    addressEditing: { borderColor: c.borderStrong },
    // While editing the bar is Back arrow, field, Clear: no tab count, no menu.
    editBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xs, paddingRight: spacing.md, minHeight: 56 },
    clearButton: { width: touch.min, height: touch.min, marginRight: -spacing.md, alignItems: 'center', justifyContent: 'center' },
    input: { fontSize: type.size.md, paddingVertical: 0 },
    idleLabel: { ...type.mono, flex: 1, minWidth: 0, color: c.text, fontSize: type.size.md, paddingVertical: 0 },
    idlePlaceholder: { color: c.textFaint },
    tabButton: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    tabBox: {
      paddingHorizontal: 6, // design-exception: count pill inside the 44 px tab glyph
      paddingVertical: 2,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      borderWidth: 2,
      borderColor: c.textMuted,
    },
    tabCount: { ...type.monoBold, fontSize: type.size.xs, lineHeight: 16, color: c.text },
    progress: { height: 3, overflow: 'hidden' },
    dialogBody: { ...type.body, color: c.textMuted },
    body: { flex: 1 },
    web: { flex: 1 },
    floating: { position: 'absolute', left: spacing.md, right: spacing.md, top: spacing.md },
    // "Blocking is off for this visit": above the Files button, which sits at the bottom right.
    visitNote: { position: 'absolute', left: spacing.md, right: spacing.md, bottom: spacing.md + touch.min + spacing.sm },
    crashed: { ...StyleSheet.absoluteFill, backgroundColor: c.bg, justifyContent: 'center' },
    // Floats over the page, bottom-right. The body already ends at the tab bar and the safe area, so 12 px from the edges is enough.
    overlay: {
      position: 'absolute',
      left: spacing.md,
      right: spacing.md,
      bottom: spacing.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: spacing.sm,
    },
    activeChip: {
      minHeight: touch.min,
      paddingHorizontal: spacing.md,
      justifyContent: 'center',
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.download,
      backgroundColor: c.surface,
      flexShrink: 1,
    },
    activeText: { ...type.mono, fontSize: type.size.sm, color: c.download },
    // A one-line note above the Files button, bottom-right: 12 px edge + 44 px button + 8 px gap.
    hint: {
      position: 'absolute',
      right: spacing.md,
      bottom: spacing.md + touch.min + spacing.sm,
      maxWidth: '80%',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    relinkBanner: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
    hintText: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
  });
