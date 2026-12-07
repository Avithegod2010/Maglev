import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { noteMagnetSource } from '../utils/search/addedFrom';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File as FsFile } from 'expo-file-system';
import { getCookies, maglevEngine, isDownloadLink, infoHashToMagnet, parseSource, type DebridService, type FilePriority, type FreeSpace, type Metadata } from 'maglev-engine';
import { useTheme } from '../context/ThemeContext';
import { useMaglevEngine } from '../context/EngineContext';
import { ThemeColors, radius, spacing, touch, type } from '../constants/theme';
import { formatBytes } from '../constants/format';
import { haptic } from '../constants/haptics';
import { Banner, Button, Chip, EmptyBlock, MorphButton, Screen, TextField, useMorphSettle, type TextFieldRef } from '../components/ui';
import { ResolveProgress } from '../components/add/ResolveProgress';
import { AddFileRow } from '../components/add/AddFileRow';
import { deselectVisibleFiles, filterTorrentFiles, selectVisibleFiles, visibleSelectionFlags } from '../components/add/fileFilter';
import { SelectionCard } from '../components/add/SelectionCard';
import { DebridChoice, type DebridStatus } from '../components/add/DebridChoice';
import { Card } from '../components/settings/SettingsParts';
import { PrioritySheet } from '../components/detail/PrioritySheet';
import { fileExt } from '../components/detail/torrentLabels';
import { admissionFree, admit, pendingNeedOf, type AdmissionOutcome } from '../utils/admission';
import { fitsWithoutFile, roomBytes, untickBiggestUntilFits } from '../utils/addSpace';
import { takePrefetchedMetadata } from '../components/search/metadataCache';
import { buildDownloadHeaders } from '../components/browser/downloadHeaders';
import { pageUrlOption } from '../components/browser/pageUrlOption';
import { cachedTorrentSource, removeCachedTorrent } from '../components/browser/torrentFile';
import { torrentLinkCopy, addMenu, addTorrentFilterCopy, banners, linkBatchCopy, empty, mobileDataLine, notices, recognisedCopy, watchCopy } from '../constants/copy';
import { recognisedLink } from '../utils/linkRecognised';
import { providerMap } from '../components/search/meta';
import { getSearchPrefs } from '../utils/prefs/search';
import { statsOption } from '../utils/stats/tag';
import { riskyNotice } from '../utils/watch/logic';
import { pickFolderForThisDownload } from '../utils/downloadFolder';
import { buildSavePreview, categoryIdForFolder, largestSelectedFileName } from '../utils/sortDestination';
import { sortByTypeCopy } from '../constants/copy';
import { useSettings } from '../context/SettingsContext';
import { fileKind } from '../utils/fileKind';
import { MAX_TEXT_BYTES, extractLinks } from '../utils/linkBatch';
import { putLinkBatch } from '../utils/linkBatchHandoff';
import { SubtitlesAutoRow, useSubtitlesAuto } from '../components/search/SubtitlesAutoRow';
import { askSubtitles, markNotThisOne } from '../utils/subtitles/requests';
import { buildAsk } from '../utils/addedTray';
import { useKeyboardInset } from '../components/assistant/useKeyboardInset';
import { START_ENGINE_LABEL, engineStoppedBody, isEngineStopped } from '../utils/addErrorNotice';
import { debridAddCopy as debridCopy } from '../constants/debridAddCopy';
import { DEBRID_NAMES, debridErrorCopy, isDebridCode } from '../utils/debridCopy';
import { DEBRID_SERVICES, isFreeTorBox, sheetSubtitle, useDebridAccounts, usableServices } from '../utils/debridAccounts';
import { checkOutcome, debridOn as debridSwitchOn, effectiveDefault, magnetName, magnetWaitsOn, metadataFromCheck, onlyFilesFor, startingChoice, unusableDefault, type DownloadChoice } from '../utils/debridAdd';

const fileFilterCopy = addTorrentFilterCopy;

/** The add flow states. */
type Phase = 'input' | 'validating' | 'invalid' | 'resolving' | 'timeout' | 'error' | 'duplicate' | 'preview' | 'adding' | 'added' | 'debrid';

/** What a debrid service said about the magnet on this screen. `ready` with a file list shows the usual preview. */
interface DebridView {
  service: DebridService;
  /** `blocked`: the saved default service can't be used now, and the magnet waits for the user's pick. */
  state: 'checking' | 'ready' | 'notThere' | 'failed' | 'willCheck' | 'fileOnly' | 'blocked';
}

const RESOLVE_TIMEOUT_MS = 60_000;
const INVALID_TEXT = "That isn't a link, magnet link or torrent file.";
/** Android hands VIEW intents over as file:// or content:// URIs; Kotlin reads both. */
const LOCAL_SOURCE = /^(file|content):\/\//i;
/** The same file with its scheme stripped on the way in: an absolute path ending in .torrent. */
const BARE_TORRENT_PATH = /^\/[^?#]*\.torrent$/i;

interface Folder {
  uri: string;
  label: string;
}

/** Last two path segments ("Download/Maglev"), so long storage paths stay on one line. */
function friendlyFolder(path: string): string {
  const parts = path.replace(/^[a-z]+:\/\//i, '').split(/[\/:]/).filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join('/') : parts.join('/') || path;
}

export default function AddTorrentScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Edge-to-edge Android does not resize for the keyboard, so lift the action bar by what the keyboard covers.
  const { ref: kbRef, inset: kbInset } = useKeyboardInset();
  const params = useLocalSearchParams<{ source?: string; uri?: string; magnet?: string; risky?: string; multiple?: string; from?: string }>();
  const { telemetry, downloads, defaultStoragePath, storageStatus, startDownload, showNotice, onMeteredNetwork, restartEngine } = useMaglevEngine();
  const { settings } = useSettings();
  const risky = useMemo(() => (params.risky ? riskyNotice(params.risky, providerMap(getSearchPrefs())) : null), [params.risky]);

  const [text, setText] = useState('');
  const [phase, setPhase] = useState<Phase>('input');
  const [message, setMessage] = useState<string | null>(null);
  const [meta, setMeta] = useState<Metadata | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [dupId, setDupId] = useState<string | null>(null);
  /** The duplicate is a job already on a service, not a torrent in Maglev. */
  const [dupIsJob, setDupIsJob] = useState(false);
  const [folder, setFolder] = useState<Folder | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  /** The add failed because the engine is stopped: the banner offers "Start engine" and retries `lastAdd`. */
  const [addStopped, setAddStopped] = useState(false);
  const lastAdd = useRef<(() => void) | null>(null);
  const [freeSpace, setFreeSpace] = useState<FreeSpace | null>(null);
  const [previewFolder, setPreviewFolder] = useState<string | null>(null);
  /** Files marked "Download first". Skip is an unchecked file. */
  const [firsts, setFirsts] = useState<Set<number>>(new Set());
  const [prioIndex, setPrioIndex] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [fileQuery, setFileQuery] = useState('');
  const deferredFileQuery = useDeferredValue(fileQuery);
  // The Subtitles row, for a torrent with a video among the chosen files.
  const videoFiles = useMemo(
    () => (meta ? meta.files.filter((f) => selected.has(f.index) && fileKind(f.path) === 'video') : []),
    [meta, selected],
  );
  const subs = useSubtitlesAuto(videoFiles.length > 0);

  // "Download with": the services that can be chosen, what was chosen, and what the service said about this magnet.
  const { accounts, loaded: accountsLoaded, failed: accountsFailed, reload: reloadAccounts } = useDebridAccounts();
  // With "Use debrid" off nothing is offered and the default reads as direct, so this screen is the one it always was.
  const debridEnabled = debridSwitchOn(settings.debrid);
  const defaultWith = effectiveDefault(settings.debrid);
  const usable = useMemo(() => (debridEnabled ? usableServices(accounts) : []), [accounts, debridEnabled]);
  const sheetSubs = useMemo(() => {
    const out: Partial<Record<DebridService, string>> = {};
    for (const a of accounts) out[a.service] = sheetSubtitle(a);
    return out;
  }, [accounts]);
  /**
   * The saved default names a service that can't be used now (signed out, or the accounts could not be read). A magnet is
   * then never read from peers on the user's behalf: the screen says why and waits for "Sign in" or "Download directly".
   */
  const blocked = accountsLoaded ? unusableDefault(defaultWith, accounts, accountsFailed, DEBRID_SERVICES) : null;
  /** The user picked where this downloads (a chip, or "Download directly"): from then on their pick stands. */
  const pickedRef = useRef(false);
  /** A submit made before the accounts were known, run once they are. */
  const pendingRef = useRef<{ raw: string; fromFile: boolean } | null>(null);
  const [choice, setChoice] = useState<DownloadChoice>('maglev');
  /** The setting is applied once, when the accounts are known; after that only the user changes the choice. */
  const [choiceReady, setChoiceReady] = useState(false);
  const [debridView, setDebridView] = useState<DebridView | null>(null);
  /** True while the file list is the service's: its sizes may be missing. */
  const [sizesKnown, setSizesKnown] = useState(true);
  const [sending, setSending] = useState(false);
  const settleMorph = useMorphSettle();
  // autoFocus runs while the screen is still sliding in, and Android then focuses the field without raising the
  // keyboard. Focus by ref once the transition ends; the timer covers a transition that reports no end.
  const linkRef = useRef<TextFieldRef>(null);
  const navigation = useNavigation();
  const focusOnArrival = !!params.multiple;
  useEffect(() => {
    if (!focusOnArrival) return;
    const focus = () => linkRef.current?.focus();
    const off = navigation.addListener('transitionEnd' as never, focus);
    const timer = setTimeout(focus, 450);
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [navigation, focusOnArrival]);
  // Set once the person leaves, so a finished button settle does not navigate afterwards.
  const leftRef = useRef(false);
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);
  // A choice that is no longer possible (signed out, disconnected) reads as Maglev.
  const effChoice: DownloadChoice = choice !== 'maglev' && !usable.includes(choice) ? 'maglev' : choice;
  const chosenService: DebridService | null = effChoice && effChoice !== 'maglev' ? effChoice : null;
  // Read again whenever the screen is in front: coming back from signing in must see the new state.
  useFocusEffect(
    useCallback(() => {
      void reloadAccounts();
    }, [reloadAccounts]),
  );
  useEffect(() => {
    if (!accountsLoaded || choiceReady) return;
    setChoice(startingChoice(defaultWith, usable));
    setChoiceReady(true);
  }, [accountsLoaded, choiceReady, defaultWith, usable]);

  /** The string handed to the engine: a magnet, a URL, or a cached .torrent path. */
  const sourceRef = useRef<string>('');
  const fromFileRef = useRef(false);
  const token = useRef(0);

  // A .torrent the browser read into the cache is only there for this screen: removed when it closes, added or not.
  // Only files the browser itself made are kept here (removeCachedTorrent refuses any other path), so a link from
  // outside the app cannot get a file deleted.
  const tempTorrents = useRef<Set<string>>(new Set());
  const rawSource = params.source ? cachedTorrentSource(params.source) : undefined;
  if (params.source && rawSource) tempTorrents.current.add(params.source);
  // Opened by Android's share or open-with and still on the link that came in: Stats files it under "Shared to Maglev".
  const shareStats = () =>
    params.from === 'share' && sourceRef.current === (params.source || params.uri || params.magnet || '').trim() ? statsOption({ via: 'share' }) : {};
  useEffect(
    () => () => {
      tempTorrents.current.forEach((p) => removeCachedTorrent(p));
    },
    [],
  );
  const [savingRaw, setSavingRaw] = useState(false);
  const canSaveRaw = !!rawSource;
  /** Keeps the .torrent itself: the browser's link goes to Transfers as a plain download. */
  const saveRawTorrent = async () => {
    if (!rawSource || savingRaw) return;
    haptic('tap');
    setSavingRaw(true);
    try {
      const headers = await buildDownloadHeaders(
        rawSource,
        getCookies,
      );
      const res = await startDownload(rawSource.url, { headers, ...pageUrlOption(rawSource.pageUrl) });
      if (res.ok) {
        haptic('commit');
        showNotice({ message: torrentLinkCopy.saved }, 4000);
      } else if (res.code === 'DUPLICATE') {
        showNotice({ message: torrentLinkCopy.alreadySaved }, 4000);
      } else {
        haptic('fail');
        showNotice({ message: torrentLinkCopy.saveFailed }, 4000);
      }
    } catch {
      showNotice({ message: torrentLinkCopy.saveFailed }, 4000);
    } finally {
      setSavingRaw(false);
    }
  };

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  const finishAdded = useCallback(
    (id: string) => {
      setPhase('added');
      haptic('commit');
      router.replace({ pathname: '/torrent/[id]', params: { id } });
    },
    [router],
  );

  const showDuplicate = useCallback((id: string | null, isJob = false) => {
    setDupId(id);
    setDupIsJob(isJob);
    setPhase('duplicate');
  }, []);

  /** Sends the magnet to the service and closes. A refusal stays on screen with a way out. */
  const sendDebrid = useCallback(
    async (source: string, service: DebridService, approved: boolean, onlyFiles?: string[]) => {
      lastAdd.current = () => void sendDebrid(source, service, approved, onlyFiles);
      setAddError(null);
      setAddStopped(false);
      setSending(true);
      let res;
      try {
        res = await maglevEngine.addDebridTorrent(source, {
          service,
          approved,
          ...(onlyFiles ? { onlyFiles } : {}),
          ...(folder ? { folder: folder.uri } : {}),
        });
      } catch {
        setSending(false);
        setAddError(debridCopy.sendFailed(DEBRID_NAMES[service]));
        return;
      }
      if (!res.ok) setSending(false);
      if (res.ok) {
        haptic('commit');
        // The button has become the bar: let it finish before the screen goes.
        await settleMorph();
        if (leftRef.current) return;
        setSending(false);
        showNotice({ message: debridCopy.sent(DEBRID_NAMES[service]) }, 6000);
        router.replace('/');
        return;
      }
      if (res.code === 'DUPLICATE') {
        // The engine names a torrent by its hash and a job by its own id.
        const hash = parseSource(source)?.infoHash.toLowerCase();
        showDuplicate(res.id ?? null, !!res.id && res.id.toLowerCase() !== hash);
        return;
      }
      haptic('fail');
      if (isDebridCode(res.code)) {
        if (res.code === 'DEBRID_SIGN_IN') void reloadAccounts();
        const c = debridErrorCopy(res.code, service);
        setAddError(`${c.title}. ${c.body}`);
        return;
      }
      setAddError(failAdd(res) || debridCopy.sendFailed(DEBRID_NAMES[service]));
    },
    // `failAdd` and `showDuplicate` are stable enough for a screen that closes when this works.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [folder, router, showNotice, showDuplicate, reloadAccounts, settleMorph],
  );

  const resolve = useCallback(
    async (source: string) => {
      const mine = ++token.current;
      sourceRef.current = source;
      setMessage(null);
      setAddStopped(false);
      setAddError(null);
      setPhase('resolving');
      let res;
      const began = Date.now();
      try {
        // Search may have read this magnet's file list already (or be reading it): use that read.
        const early = takePrefetchedMetadata(source);
        res = early ? await early : await maglevEngine.resolveMetadata(source, RESOLVE_TIMEOUT_MS);
        // The background read gives up sooner than this screen; keep looking for the rest of the wait.
        if (early && !res.ok && res.code === 'METADATA_TIMEOUT' && mine === token.current) {
          res = await maglevEngine.resolveMetadata(source, Math.max(1_000, RESOLVE_TIMEOUT_MS - (Date.now() - began)));
        }
      } catch (e) {
        if (mine !== token.current) return;
        setMessage(e instanceof Error ? e.message : notices.addTorrent.addFailed);
        setPhase('error');
        return;
      }
      if (mine !== token.current) return;
      if (res.ok) {
        if (telemetry.torrents.some((t) => t.id === res.infoHash)) {
          showDuplicate(res.infoHash);
          return;
        }
        setMeta(res);
        setSelected(new Set(res.files.map((f) => f.index)));
        setFirsts(new Set());
        setFileQuery('');
        setPhase('preview');
        return;
      }
      switch (res.code) {
        case 'CANCELLED':
          // The user chose Start now or Cancel; the screen already moved on.
          break;
        case 'DUPLICATE':
          showDuplicate(res.id ?? null);
          break;
        case 'INVALID_SOURCE':
          setMessage(INVALID_TEXT);
          setPhase('invalid');
          break;
        case 'METADATA_TIMEOUT':
          setPhase('timeout');
          break;
        default:
          setAddStopped(isEngineStopped(res));
          setMessage(isEngineStopped(res) ? engineStoppedBody(res) : res.debugMessage || notices.addTorrent.addFailed);
          setPhase('error');
      }
    },
    [showDuplicate, telemetry.torrents],
  );

  /** Asks the service about a magnet before anything else: peers are never contacted on this path. */
  const runDebrid = useCallback(
    async (source: string, service: DebridService) => {
      const mine = ++token.current;
      sourceRef.current = source;
      fromFileRef.current = false;
      setMessage(null);
      setAddError(null);
      setAddStopped(false);
      setMeta(null);
      setDebridView({ service, state: 'checking' });
      setPhase('debrid');
      let res;
      try {
        res = await maglevEngine.debridCheck(service, source);
      } catch {
        res = { ok: false as const };
      }
      if (mine !== token.current) return;
      if (!res.ok && 'code' in res && res.code === 'DEBRID_SIGN_IN') void reloadAccounts();
      const out = checkOutcome(service, res);
      if (out.kind === 'ready') {
        const hash = parseSource(source)?.infoHash ?? '';
        if (out.files && out.files.length > 0) {
          const built = metadataFromCheck(hash, magnetName(source), out.files);
          setMeta(built.meta);
          setSizesKnown(built.sizesKnown);
          setSelected(new Set(built.meta.files.map((f) => f.index)));
          setFirsts(new Set());
          setFileQuery('');
          setDebridView({ service, state: 'ready' });
          setPhase('preview');
        } else {
          setDebridView({ service, state: 'ready' });
        }
        return;
      }
      if (out.kind === 'notThere') {
        const how = settings.debrid.notCached;
        if (how === 'fetch') {
          setDebridView({ service, state: 'notThere' });
          void sendDebrid(source, service, true);
          return;
        }
        if (how === 'maglev') {
          showNotice({ message: debridCopy.useMaglev(DEBRID_NAMES[service]) }, 6000);
          setChoice('maglev');
          setDebridView(null);
          void resolve(source);
          return;
        }
        setDebridView({ service, state: 'notThere' });
        return;
      }
      setDebridView({ service, state: out.kind === 'willCheck' ? 'willCheck' : 'failed' });
    },
    [settings.debrid.notCached, showNotice, reloadAccounts, sendDebrid, resolve],
  );

  const submit = useCallback(
    (raw: string, fromFile = false, as: DownloadChoice = choice) => {
      const input = raw.trim();
      // A pasted magnet may name its .torrent (xs): remembered so a stuck add can offer it.
      if (/^magnet:/i.test(input)) noteMagnetSource(input);
      // Only a service that can take it now. One that can't is not turned into Direct: the magnet asks first (below).
      const service = as && as !== 'maglev' && usable.includes(as) ? as : null;
      // Until the accounts are known the screen can't tell whether this magnet may go to peers: hold it.
      if (!choiceReady && defaultWith !== 'maglev') {
        pendingRef.current = { raw, fromFile };
        return;
      }
      setDebridView(null);
      setSending(false);
      setPhase('validating');
      // A .torrent file is read on this phone, but the engine only sends magnets to a service for now: the choice stays,
      // a line says why, Send is off, and Maglev can download the file instead.
      const fileOnly = (source: string) => {
        if (!service) return false;
        sourceRef.current = source;
        fromFileRef.current = true;
        setMessage(null);
        setDebridView({ service, state: 'fileOnly' });
        setPhase('debrid');
        return true;
      };
      if (fromFile) {
        if (fileOnly(input)) return;
        fromFileRef.current = true;
        void resolve(input);
        return;
      }
      fromFileRef.current = false;
      if (LOCAL_SOURCE.test(input) || BARE_TORRENT_PATH.test(input)) {
        const local = BARE_TORRENT_PATH.test(input) ? `file://${input}` : input;
        if (fileOnly(local)) return;
        // A .torrent handed over by another app. The engine reads the path or content URI itself.
        fromFileRef.current = true;
        void resolve(local);
        return;
      }
      // A plain web link (not a .torrent) is a download from a link: hand it to that flow. The marker lets that
      // screen run Get info at once, so the user doesn't tap it twice (an outside maglev:// link can't send it).
      if (isDownloadLink(input)) {
        router.replace({ pathname: '/add-download', params: { url: input, from: 'add-torrent' } });
        return;
      }
      const parsed = parseSource(input);
      if (!parsed) {
        setMessage(INVALID_TEXT);
        setPhase('invalid');
        return;
      }
      if (parsed.kind === 'magnet' && telemetry.torrents.some((t) => t.id === parsed.infoHash)) {
        showDuplicate(parsed.infoHash);
        return;
      }
      if (parsed.kind !== 'magnet' && fileOnly(input)) return;
      // A bare info hash goes to the engine as the magnet it means.
      const source = infoHashToMagnet(input) ?? input;
      if (service && parsed.kind === 'magnet') {
        void runDebrid(source, service);
        return;
      }
      const ask = magnetWaitsOn(as, usable, debridEnabled, pickedRef.current, blocked);
      if (parsed.kind === 'magnet' && ask) {
        sourceRef.current = source;
        setMessage(null);
        setDebridView({ service: ask, state: 'blocked' });
        setPhase('debrid');
        return;
      }
      void resolve(source);
    },
    [choice, usable, debridEnabled, resolve, runDebrid, router, showDuplicate, telemetry.torrents, choiceReady, defaultWith, blocked],
  );

  // A submit held while the accounts loaded runs now.
  useEffect(() => {
    if (!choiceReady || !pendingRef.current) return;
    const p = pendingRef.current;
    pendingRef.current = null;
    submit(p.raw, p.fromFile);
  }, [choiceReady, submit]);

  // Signed in again while the magnet waited: it goes to the service it waited on (the user's pick, or the setting's).
  useEffect(() => {
    if (debridView?.state !== 'blocked') return;
    const service = debridView.service;
    if (!usable.includes(service)) return;
    setChoice(service);
    submit(sourceRef.current, false, service);
  }, [debridView, usable, submit]);

  // The `source` param prefills the input and resolves. A new value (a second intent while this
  // screen is open) discards the old state and starts over.
  const lastIncoming = useRef<string | null>(null);
  useEffect(() => {
    const raw = params.source || params.uri || params.magnet;
    const incoming = typeof raw === 'string' ? raw.trim() : '';
    // Wait until the accounts are known: with a service chosen the magnet must never be read from peers first.
    if (!choiceReady || !incoming || incoming === lastIncoming.current) return;
    lastIncoming.current = incoming;
    token.current++;
    // A pick of Direct was for the magnet before. The new one gets the saved default's question again; a service
    // picked here stays chosen, and asks if its account can't be used.
    pickedRef.current = false;
    setMeta(null);
    setDebridView(null);
    setSelected(new Set());
    setFirsts(new Set());
    setFileQuery('');
    setFreeSpace(null);
    setDupId(null);
    setAddError(null);
    setMessage(null);
    setText(incoming);
    submit(incoming);
  }, [params.source, params.uri, params.magnet, submit, choiceReady]);

  // Free space refreshes when the preview opens and whenever the folder changes.
  const previewHash = meta?.infoHash;
  useEffect(() => {
    if (!previewHash) return;
    let alive = true;
    maglevEngine
      .getFreeSpace()
      .then((res) => {
        if (alive) setFreeSpace(res.ok ? res : null);
      })
      .catch(() => {
        if (alive) setFreeSpace(null);
      });
    return () => {
      alive = false;
    };
  }, [previewHash, folder?.uri]);

  const onChangeText = (next: string) => {
    token.current++;
    fromFileRef.current = false;
    setText(next);
    setMessage(null);
    setMeta(null);
    setDebridView(null);
    setFileQuery('');
    setPhase('input');
  };

  /** The one-line choice. Picking again on a screen that already has an answer starts over for the new choice. */
  const pickChoice = (next: DownloadChoice) => {
    haptic('select');
    pickedRef.current = true;
    setChoice(next);
    setAddError(null);
    const again = phase === 'preview' || phase === 'debrid' || phase === 'timeout' || phase === 'error';
    if (again && sourceRef.current && !sending) {
      submit(sourceRef.current, fromFileRef.current, next);
    }
  };

  // Two or more different links in the field turn Get info into Review. One link keeps today's flow.
  const deferredText = useDeferredValue(text);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const found = useMemo(() => (deferredText.length > MAX_TEXT_BYTES ? [] : extractLinks(deferredText)), [deferredText]);
  const manyLinks = found.length >= 2;
  const review = (links = found) => {
    haptic('tap');
    // The service chosen here (or the saved one) goes with the list: magnets never fall back to peers behind it.
    const via = pickedRef.current || effChoice !== 'maglev' ? effChoice : undefined;
    router.push({ pathname: '/add-links', params: via ? { batch: putLinkBatch(links), via } : { batch: putLinkBatch(links) } });
  };

  const handleImportTxt = async () => {
    haptic('tap');
    setFileNote(null);
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['text/plain'], copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      if ((asset.size ?? 0) > MAX_TEXT_BYTES) {
        setFileNote(linkBatchCopy.fileTooBig);
        return;
      }
      const body = await new FsFile(asset.uri).text();
      if (body.length > MAX_TEXT_BYTES) {
        setFileNote(linkBatchCopy.fileTooBig);
        return;
      }
      const links = extractLinks(body);
      if (!links.length) {
        setFileNote(linkBatchCopy.noneFound);
        return;
      }
      setFileNote(linkBatchCopy.foundInFile(asset.name, links.length));
      review(links);
    } catch {
      setFileNote(linkBatchCopy.fileUnreadable);
    }
  };

  const handlePaste = async () => {
    haptic('tap');
    let clip = '';
    try {
      clip = (await Clipboard.getStringAsync()).trim();
    } catch {
      clip = '';
    }
    if (!clip) {
      setMessage(notices.inline.clipboardEmpty);
      setPhase('invalid');
      return;
    }
    setText(clip);
    // Several links wait for Review; only one goes straight on, as before.
    if (extractLinks(clip).length >= 2) {
      setPhase('input');
      return;
    }
    submit(clip);
  };

  const handlePickFile = async () => {
    haptic('tap');
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/x-bittorrent', 'application/octet-stream', '*/*'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) return;
      const asset = res.assets[0];
      setText(asset.name);
      if (!/\.torrent$/i.test(asset.name)) {
        setMessage(INVALID_TEXT);
        setPhase('invalid');
        return;
      }
      // The engine reads an absolute path; the picker already copied the file into the cache.
      submit(decodeURI(asset.uri.replace(/^file:\/\//, '')), true);
    } catch {
      setMessage(notices.inline.openFileFailed);
      setPhase('invalid');
    }
  };

  const handleChangeFolder = async () => {
    haptic('tap');
    try {
      // This download only: the default folder is untouched.
      const res = await pickFolderForThisDownload(() => maglevEngine.pickFolder());
      if (res.kind === 'cancelled') return;
      if (res.kind === 'unsupported') {
        setAddError(notices.inline.folderNotDirect);
        return;
      }
      setFolder({ uri: res.path, label: res.label });
    } catch {
      setAddError(notices.inline.folderPickerFailed);
    }
  };

  /** Message for a failed add result. Marks a stopped engine so the banner can offer "Start engine". */
  const failAdd = (res: { code?: string; debugMessage?: string }): string | undefined => {
    const stopped = isEngineStopped(res);
    setAddStopped(stopped);
    return stopped ? engineStoppedBody(res) : res.debugMessage;
  };

  const startEngineAndRetry = async () => {
    if (await restartEngine()) {
      setAddError(null);
      setAddStopped(false);
      lastAdd.current?.();
    }
  };

  const doAdd = async (onlyAll: boolean, paused = false) => {
    lastAdd.current = () => void doAdd(onlyAll, paused);
    setAddError(null);
    setAddStopped(false);
    setPhase('adding');
    const onlyFiles = !onlyAll && meta && selected.size < meta.files.length ? [...selected].sort((a, b) => a - b) : null;
    const filePriorities =
      !onlyAll && meta && [...firsts].some((i) => selected.has(i))
        ? meta.files.map((f) => ({
            index: f.index,
            priority: (!selected.has(f.index) ? 'skip' : firsts.has(f.index) ? 'first' : 'normal') as FilePriority,
          }))
        : null;
    let res;
    const categoryId =
      !folder && settings.storage.sortByType.enabled
        ? categoryIdForFolder(settings.storage.sortByType.folders, previewFolder)
        : null;
    try {
      res = await maglevEngine.addTorrent(sourceRef.current, {
        onlyFiles,
        filePriorities,
        paused,
        outputFolder: folder?.uri ?? null /* null: the default folder; a picked folder is this download only */,
        sort: !folder && settings.storage.sortByType.enabled,
        ...(categoryId ? { category: categoryId } : {}),
        ...shareStats(),
      });
    } catch (e) {
      setAddError(e instanceof Error ? e.message : notices.addTorrent.addFailed);
      setPhase(meta ? 'preview' : 'timeout');
      return;
    }
    if (res.ok) {
      if (meta && subs.show && videoFiles.length > 0) {
        const ask = buildAsk({ infoHash: meta.infoHash, name: meta.name, sizeBytes: meta.totalBytes, videoCount: videoFiles.length });
        // Settings auto is on and this screen's switch is off: "not this one", so automatic mode leaves it alone.
        if (subs.on) askSubtitles([ask], { auto: true });
        else if (subs.settingsOn) markNotThisOne([ask]);
      }
      await settleMorph();
      if (leftRef.current) return;
      finishAdded(res.id);
      return;
    }
    if (res.code === 'DUPLICATE') {
      showDuplicate(res.id ?? null);
      return;
    }
    setAddError(failAdd(res) || notices.addTorrent.addFailed);
    haptic('fail');
    setPhase(meta ? 'preview' : 'timeout');
  };

  /** Stop the wait, add the magnet with every file, and let Transfers show it. */
  const startNow = async () => {
    lastAdd.current = () => void startNow();
    const source = sourceRef.current;
    const hash = parseSource(source)?.infoHash;
    if (!hash || starting) return;
    setStarting(true);
    try {
      await maglevEngine.cancelResolve(hash);
    } catch {
      // The resolve may already have ended; adding still works.
    }
    token.current++; // the pending resolveMetadata result (CANCELLED) is ignored
    let res;
    try {
      res = await maglevEngine.addTorrent(source, {
        onlyFiles: null,
        filePriorities: null,
        outputFolder: folder?.uri ?? null,
        sort: !folder && settings.storage.sortByType.enabled,
        ...shareStats(),
      });
    } catch (e) {
      setStarting(false);
      setAddError(e instanceof Error ? e.message : notices.addTorrent.addFailed);
      setPhase('timeout');
      return;
    }
    setStarting(false);
    if (res.ok) {
      haptic('commit');
      showNotice({ message: notices.addTorrent.addedWaiting }, 6000);
      router.replace('/');
      return;
    }
    if (res.code === 'DUPLICATE') {
      showDuplicate(res.id ?? null);
      return;
    }
    setAddError(failAdd(res) || notices.addTorrent.addFailed);
    haptic('fail');
    setPhase('timeout');
  };

  const toggleFile = useCallback((index: number, next: boolean) => {
    haptic('select');
    setSelected((prev) => {
      const s = new Set(prev);
      if (next) s.add(index);
      else s.delete(index);
      return s;
    });
  }, []);

  const applyPriority = (index: number, p: FilePriority) => {
    haptic('select');
    setSelected((prev) => {
      const next = new Set(prev);
      if (p === 'skip') next.delete(index);
      else next.add(index);
      return next;
    });
    setFirsts((prev) => {
      const next = new Set(prev);
      if (p === 'first') next.add(index);
      else next.delete(index);
      return next;
    });
    setPrioIndex(null);
  };

  const isMagnetSource = !fromFileRef.current && /^magnet:/i.test(sourceRef.current);
  // A watch's Download for a copy only risky sources list carries `risky=<source ids>` in its route, so the warning
  // Search shows reaches this screen too. It stays with that link only: a different link typed here has no banner.
  const riskyHere = risky && sourceRef.current === (params.source ?? '').trim() ? risky : null;
  const riskyBanner = riskyHere ? (
    <Banner tone="warning" title={watchCopy.riskyBanner(riskyHere.names.join(', '))} body={riskyHere.reason} />
  ) : null;
  const sortEnabled = settings.storage.sortByType.enabled;
  const sortFolders = settings.storage.sortByType.folders;

  useEffect(() => {
    if ((phase !== 'preview' && phase !== 'adding') || !meta || folder || !sortEnabled || debridView?.state === 'ready') {
      setPreviewFolder(null);
      return;
    }
    const chosen = meta.files
      .filter((f) => selected.has(f.index))
      .map((f) => ({ path: f.path, length: f.length }));
    if (chosen.length === 0) {
      setPreviewFolder(null);
      return;
    }
    let alive = true;
    maglevEngine
      .sortPreview({ files: chosen })
      .then((r) => {
        if (alive) setPreviewFolder(r.known ? r.folder : null);
      })
      .catch(() => {
        if (alive) setPreviewFolder(null);
      });
    return () => {
      alive = false;
    };
  }, [phase, meta, selected, folder, sortEnabled, sortFolders, debridView?.state]);

  const largestFile = useMemo(
    () => (meta ? largestSelectedFileName(meta.files, selected, (i) => meta.files[i].index) : null),
    [meta, selected],
  );
  const exts = useMemo(() => {
    const map = new Map<string, number[]>();
    if (!meta) return map;
    for (const f of meta.files) {
      const e = fileExt(f.path);
      let list = map.get(e);
      if (!list) {
        list = [];
        map.set(e, list);
      }
      list.push(f.index);
    }
    return map;
  }, [meta]);
  const selectedBytes = useMemo(
    () => (meta ? meta.files.reduce((n, f) => (selected.has(f.index) ? n + f.length : n), 0) : 0),
    [meta, selected],
  );
  const visibleFiles = useMemo(
    () => (meta ? filterTorrentFiles(meta.files, deferredFileQuery) : []),
    [meta, deferredFileQuery],
  );
  const hasFileQuery = deferredFileQuery.trim().length > 0;
  // The file list has just arrived: its first rows slide in one after another. Rows that mount later (scrolling) do not.
  const arrivedAt = useRef<number | null>(null);
  if (meta && (phase === 'preview' || phase === 'adding')) arrivedAt.current ??= Date.now();
  else arrivedAt.current = null;
  const fresh = arrivedAt.current !== null && Date.now() - arrivedAt.current < 1000;
  const handleFileLongPress = useCallback((i: number) => {
    haptic('tap');
    setPrioIndex(i);
  }, []);
  const selectAllVisible = useCallback(() => {
    haptic('select');
    setSelected((prev) => selectVisibleFiles(prev, visibleFiles));
  }, [visibleFiles]);
  const selectNoneVisible = useCallback(() => {
    haptic('select');
    setSelected((prev) => deselectVisibleFiles(prev, visibleFiles));
  }, [visibleFiles]);
  const clearFileQuery = useCallback(() => setFileQuery(''), []);

  const rootDisplay = settings.downloadFolder?.displayName ?? storageStatus?.path ?? defaultStoragePath;
  const savePreview = buildSavePreview({
    sortEnabled,
    customFolderLabel: folder ? friendlyFolder(folder.label) : null,
    isStagingRoot: settings.downloadFolder?.mode === 'staging',
    previewFolder,
    storageStatus,
    rootDisplay,
    torrentSubfolder: meta && meta.files.length > 1 ? meta.name : null,
    largestFileName: largestFile,
  });

  // The one-line choice and the line under it, for every screen that shows them.
  const debridStatus: DebridStatus = debridView
    ? { checking: 'checking', ready: 'ready', failed: 'checkFailed', willCheck: 'willCheck', notThere: null, fileOnly: 'fileOnly', blocked: null }[debridView.state] as DebridStatus
    : null;
  const choiceNode =
    usable.length > 0 ? (
      <DebridChoice
        services={usable}
        value={effChoice}
        onChange={pickChoice}
        subtitles={sheetSubs}
        status={debridStatus}
        service={debridView?.service ?? chosenService}
      />
    ) : null;
  /** The preview shows the service's own file list: no priorities, no subtitles, no peers. */
  const debridOn = debridView?.state === 'ready';
  const debridName = debridView ? DEBRID_NAMES[debridView.service] : '';
  /** A failed send keeps its words on screen, with the way out every stopped job has. */
  const sendError = addError && debridView ? (
    <>
      <Banner tone="danger" title={banners.addTorrent.addFailed.title} body={addError} />
      <Button label={debridCopy.downloadDirectly} variant="secondary" onPress={() => pickChoice('maglev')} />
    </>
  ) : null;

  // ---------- Preview ----------
  if ((phase === 'preview' || phase === 'adding') && meta) {
    const adding = phase === 'adding' || sending;
    const { allVisibleSelected, anyVisibleSelected } = visibleSelectionFlags(selected, visibleFiles);
    // Writes land in the free-space path; in staging mode the SAF target must fit it too. Less the storage reserve.
    const freeBytes = freeSpace ? admissionFree(freeSpace) : null;
    const pendingNeed = pendingNeedOf(telemetry.torrents, downloads);
    const stagingFactor = freeSpace?.mode === 'staging' ? 2 : 1;
    const admission: AdmissionOutcome | null =
      // A TorBox file list without sizes has nothing to measure against free space.
      freeBytes !== null && selectedBytes > 0 && !(debridOn && !sizesKnown)
        ? admit({
            freeBytes,
            pendingNeed,
            stagingFactor,
            selectionBytes: selectedBytes,
          })
        : null;
    const doesntFit = admission?.result === 'DoesntFit';
    const room = admission ? roomBytes(admission, stagingFactor) : 0;
    const biggestFirst = () => {
      haptic('select');
      setSelected((prev) => untickBiggestUntilFits(meta.files, prev, room));
    };
    const mobileNote = mobileDataLine(onMeteredNetwork, settings.network.wifiOnly, selectedBytes);
    const prioFile = prioIndex === null ? null : meta.files.find((f) => f.index === prioIndex) ?? null;

    const header = (
      <View style={styles.previewHeader}>
        {choiceNode}
        <Text style={styles.name} numberOfLines={3}>{meta.name}</Text>
        <Text style={styles.meta}>
          {formatBytes(meta.totalBytes)} · {meta.files.length} {meta.files.length === 1 ? 'file' : 'files'}
        </Text>
        {riskyBanner}
        {exts.size > 1 ? (
          <View style={styles.chips}>
            {[...exts.entries()].map(([ext, idx]) => (
              <Chip
                key={ext}
                label={ext}
                count={idx.length}
                selected={idx.every((i) => selected.has(i))}
                onPress={() => {
                  const all = idx.every((i) => selected.has(i));
                  setSelected((prev) => {
                    const s = new Set(prev);
                    idx.forEach((i) => (all ? s.delete(i) : s.add(i)));
                    return s;
                  });
                }}
              />
            ))}
          </View>
        ) : null}
        {meta.files.length > 1 ? (
          <TextField
            leadingIcon="search"
            clearable
            clearLabel={fileFilterCopy.clear}
            size="lg"
            mono
            value={fileQuery}
            onChangeText={setFileQuery}
            placeholder={fileFilterCopy.placeholder}
            returnKeyType="search"
            accessibilityLabel={fileFilterCopy.label}
            testID="add-torrent-file-filter"
          />
        ) : null}
        <SelectionCard
          selectedCount={selected.size}
          fileCount={meta.files.length}
          selectedBytes={selectedBytes}
          totalBytes={meta.totalBytes}
          admission={admission}
          pendingNeed={pendingNeed}
          stagingFactor={stagingFactor}
          free={freeSpace}
          hasFileQuery={hasFileQuery}
          matchCount={visibleFiles.length}
          allDisabled={allVisibleSelected}
          noneDisabled={!anyVisibleSelected}
          onAll={selectAllVisible}
          onNone={selectNoneVisible}
          onBiggestFirst={biggestFirst}
        />
        {debridOn && !sizesKnown ? <Text style={styles.meta}>{debridCopy.sizeUnknown(debridName)}</Text> : null}
      </View>
    );

    const footer = (
      <View style={styles.footer}>
        <View style={styles.destRow}>
          <View style={styles.destText}>
            <Text style={styles.meta}>Save to</Text>
            <Text style={styles.dest} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={`Save to ${savePreview.destination}`}>{savePreview.destination}</Text>
            {savePreview.note ? <Text style={styles.meta}>{savePreview.note}</Text> : null}
          </View>
          <Button label="Change" variant="secondary" disabled={adding} onPress={handleChangeFolder} />
        </View>
        {canSaveRaw ? <Button label={torrentLinkCopy.saveFile} icon="download" variant="secondary" fullWidth loading={savingRaw} disabled={adding} onPress={() => void saveRawTorrent()} /> : null}
        {subs.show && !debridOn ? <SubtitlesAutoRow on={subs.on} onChange={subs.setOn} disabled={adding} /> : null}
        {debridOn ? null : subs.node}
        {mobileNote ? <Banner tone="info" title={mobileNote} /> : null}
        {sendError}
        {addError && !debridView ? (
          addStopped ? (
            <Banner tone="danger" title={empty.engineStopped.title} body={addError} actionLabel={START_ENGINE_LABEL} onAction={() => void startEngineAndRetry()} />
          ) : (
            <Banner tone="danger" title={banners.addTorrent.addFailed.title} body={addError} />
          )
        ) : null}
      </View>
    );

    return (
      <Screen title="Add torrent" onBack={close}>
        <View ref={kbRef} style={{ flex: 1, paddingBottom: kbInset }}>
        <FlatList
          data={visibleFiles}
          keyExtractor={(f) => String(f.index)}
          renderItem={({ item, index }) => (
            <AddFileRow
              file={item}
              arrivalIndex={fresh ? index : undefined}
              checked={selected.has(item.index)}
              first={firsts.has(item.index)}
              fitsIfUnticked={doesntFit && selected.has(item.index) && fitsWithoutFile(selectedBytes, item.length, room, selected.size)}
              onToggle={toggleFile}
              onLongPress={debridOn ? noop : handleFileLongPress}
            />
          )}
          ListHeaderComponent={header}
          ListFooterComponent={footer}
          ListEmptyComponent={
            debridOn ? undefined : hasFileQuery ? (
              <EmptyBlock
                icon="search"
                title={empty.addTorrent.noMatchingFiles.title}
                body={empty.addTorrent.noMatchingFiles.body}
                secondary={{ label: fileFilterCopy.clearButton, onPress: clearFileQuery }}
              />
            ) : (
              <EmptyBlock icon="file" title={empty.addTorrent.noFiles.title} body={empty.addTorrent.noFiles.body} />
            )
          }
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.listContent}
          initialNumToRender={14}
          windowSize={7}
        />
        <View style={[styles.bar, { paddingBottom: kbInset > 0 ? spacing.md : Math.max(insets.bottom, spacing.md) }]}>
          <MorphButton
            morphed={adding}
            label={
              selected.size === 0
                ? 'Select a file to start'
                : debridOn
                  ? sizesKnown
                    ? debridCopy.startDownload(formatBytes(selectedBytes))
                    : debridCopy.download
                  : doesntFit
                    ? 'Add paused'
                    : `Start download · ${formatBytes(selectedBytes)}`
            }
            disabled={selected.size === 0}
            onPress={() =>
              debridOn && debridView
                ? void sendDebrid(sourceRef.current, debridView.service, false, onlyFilesFor(meta, selected))
                : doAdd(false, doesntFit)
            }
          />
        </View>
        </View>
        <PrioritySheet
          visible={!!prioFile}
          onClose={() => setPrioIndex(null)}
          title="File priority"
          subtitle={prioFile?.path.split('/').pop()}
          current={prioFile ? (!selected.has(prioFile.index) ? 'skip' : firsts.has(prioFile.index) ? 'first' : 'normal') : null}
          skipBytes={prioFile?.length}
          onSelect={(p) => prioFile && applyPriority(prioFile.index, p)}
        />
      </Screen>
    );
  }

  // ---------- Asking a service (no peers) ----------
  if (phase === 'debrid' && debridView) {
    const view = debridView;
    const name = DEBRID_NAMES[view.service];
    // Signing in again does not help a plan the service refuses to apps: say that instead.
    const waitingAccount = accounts.find((a) => a.service === view.service);
    const freePlan = view.state === 'blocked' && waitingAccount && isFreeTorBox(waitingAccount) ? debridErrorCopy('DEBRID_PLAN_NO_APPS', view.service) : null;
    return (
      <Screen title="Add torrent" onBack={close} scroll contentStyle={styles.inputContent}>
        {riskyBanner}
        <Text style={styles.name} numberOfLines={3}>
          {view.state === 'fileOnly' ? text || 'Torrent file' : magnetName(sourceRef.current)}
        </Text>
        {choiceNode}
        {view.state === 'fileOnly' ? (
          <>
            <Button label={debridCopy.sendTo(name)} size="lg" fullWidth disabled />
            <Button label={debridCopy.downloadDirectly} variant="secondary" onPress={() => pickChoice('maglev')} />
          </>
        ) : null}
        {view.state === 'blocked' ? (
          <Card>
            <View style={styles.askCard}>
              <Text style={styles.askTitle}>
                {accountsFailed ? debridCopy.unreadableTitle(name) : freePlan ? freePlan.title : debridCopy.signInAgainTitle(name)}
              </Text>
              <Text style={styles.meta}>{freePlan ? freePlan.body : debridCopy.blockedBody(name)}</Text>
              <View style={styles.actions}>
                <Button label={debridCopy.signIn} onPress={() => router.push('/settings/debrid')} />
                <Button label={debridCopy.downloadDirectly} variant="secondary" onPress={() => pickChoice('maglev')} />
              </View>
            </View>
          </Card>
        ) : null}
        {view.state === 'notThere' ? (
          <Card>
            <View style={styles.askCard}>
              <Text style={styles.askTitle}>{debridCopy.notThereTitle(name)}</Text>
              <Text style={styles.meta}>{debridCopy.notThereBody(name)}</Text>
              <View style={styles.actions}>
                <Button
                  label={debridCopy.fetchIt(name)}
                  loading={sending}
                  disabled={sending}
                  onPress={() => void sendDebrid(sourceRef.current, view.service, true)}
                />
                <Button label={debridCopy.downloadDirectly} variant="secondary" disabled={sending} onPress={() => pickChoice('maglev')} />
              </View>
            </View>
          </Card>
        ) : null}
        {view.state === 'failed' || view.state === 'willCheck' || view.state === 'ready' ? (
          <MorphButton
            label={view.state === 'ready' ? debridCopy.download : debridCopy.sendTo(name)}
            morphed={sending}
            onPress={() =>
              void sendDebrid(sourceRef.current, view.service, view.state === 'failed' ? settings.debrid.notCached === 'fetch' : false)
            }
          />
        ) : null}
        {sendError}
      </Screen>
    );
  }

  // ---------- Resolving ----------
  if (phase === 'resolving' || phase === 'validating') {
    return (
      <Screen title="Add torrent" onBack={close}>
        {riskyBanner ? <View style={styles.riskTop}>{riskyBanner}</View> : null}
        <ResolveProgress
          infoHash={isMagnetSource ? parseSource(sourceRef.current)?.infoHash ?? null : null}
          starting={starting}
          onStartNow={startNow}
          sortNote={sortEnabled && !folder ? sortByTypeCopy.preview.pickedWhenItStarts : null}
          onCancel={() => {
            token.current++;
            setPhase('input');
          }}
        />
      </Screen>
    );
  }

  // ---------- Terminal states with their own block ----------
  if (phase === 'duplicate') {
    return (
      <Screen title="Add torrent" onBack={close}>
        <EmptyBlock
          icon="check"
          title={empty.addTorrent.duplicate.title}
          body={empty.addTorrent.duplicate.body}
          primary={{
            label: 'Open it',
            // A copy already sent to a service is not a torrent here: its row is in Transfers.
            onPress: () =>
              dupId && !dupIsJob
                ? router.replace({ pathname: '/torrent/[id]', params: { id: dupId } })
                : router.replace('/'),
          }}
          secondary={{ label: 'Back', onPress: () => setPhase('input') }}
        />
      </Screen>
    );
  }

  if (phase === 'timeout') {
    return (
      <Screen title="Add torrent" onBack={close}>
        {riskyBanner ? <View style={styles.riskTop}>{riskyBanner}</View> : null}
        <EmptyBlock
          icon="clock"
          title={addStopped ? empty.engineStopped.title : empty.addTorrent.timedOut.title}
          body={
            addError ??
            (isMagnetSource
              ? empty.addTorrent.timedOutMagnet
              : empty.addTorrent.timedOutFile)
          }
          primary={
            addStopped
              ? { label: START_ENGINE_LABEL, onPress: () => void startEngineAndRetry() }
              : { label: 'Retry', onPress: () => resolve(sourceRef.current) }
          }
          secondary={isMagnetSource ? { label: 'Add anyway', onPress: () => doAdd(true) } : { label: 'Back', onPress: () => setPhase('input') }}
        />
      </Screen>
    );
  }

  if (phase === 'error') {
    return (
      <Screen title="Add torrent" onBack={close}>
        <EmptyBlock
          icon="warning"
          error
          title={addStopped ? empty.engineStopped.title : empty.addTorrent.readFailed.title}
          body={message ?? undefined}
          primary={
            addStopped
              ? { label: START_ENGINE_LABEL, onPress: async () => { if (await restartEngine()) { setAddStopped(false); resolve(sourceRef.current); } } }
              : { label: 'Retry', onPress: () => resolve(sourceRef.current) }
          }
          secondary={{ label: 'Back', onPress: () => setPhase('input') }}
        />
      </Screen>
    );
  }

  // ---------- Input (and Invalid, Added) ----------
  const canSubmit = text.trim().length > 0 && phase !== 'added';
  const recognised = recognisedLink(text);
  return (
    <Screen title={params.multiple ? addMenu.multipleTitle : 'Add a link'} onBack={close} scroll contentStyle={styles.inputContent}>
      <TextField
        ref={linkRef}
        label="Link"
        value={text}
        onChangeText={onChangeText}
        placeholder="Paste a link"
        mono
        multiline
        minLines={3}
        returnKeyType="go"
        onSubmitEditing={() => canSubmit && !manyLinks && submit(text)}
        help={params.multiple ? 'One link on each line, or a block of text with links in it' : recognised ? recognisedCopy.line(recognised) : 'A video, web page, file, magnet or .torrent link'}
        error={phase === 'invalid' && message ? message : undefined}
        accessibilityLabel="Link"
      />

      <View style={styles.actions}>
        <Button label="Paste" icon="clipboard" variant="secondary" onPress={handlePaste} />
        <Button label="Open .torrent file" icon="file" variant="secondary" onPress={handlePickFile} />
        <Button label={linkBatchCopy.importTxt} icon="file" variant="secondary" onPress={() => void handleImportTxt()} />
      </View>
      {manyLinks || fileNote ? (
        <Text style={styles.found} accessibilityLiveRegion="polite">
          {fileNote ?? linkBatchCopy.found(found.length)}
        </Text>
      ) : null}

      {choiceNode}

      <View style={styles.gap}>
        {manyLinks ? (
          <Button label={linkBatchCopy.review(found.length)} size="lg" fullWidth onPress={() => review()} />
        ) : (
          <Button label="Get info" size="lg" fullWidth disabled={!canSubmit} onPress={() => submit(text)} />
        )}
      </View>
    </Screen>
  );
}

const noop = () => {};

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    inputContent: { padding: spacing.lg, gap: spacing.md },
    riskTop: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    found: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    askCard: { padding: spacing.md, gap: spacing.sm },
    askTitle: { ...type.bodyStrong, fontSize: type.size.lg, color: c.text },
    gap: { marginTop: spacing.sm },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, paddingHorizontal: spacing.xxxl },
    heading: { ...type.bodyStrong, fontSize: type.size.xl, color: c.text, textAlign: 'center' },
    loadingBar: { width: '70%' },
    metaCenter: { ...type.body, fontSize: type.size.md, color: c.textMuted, textAlign: 'center' },
    listContent: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
    previewHeader: { marginBottom: spacing.md, gap: spacing.sm },
    name: { ...type.mono, fontSize: type.size.lg, color: c.text },
    meta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    footer: { marginTop: spacing.sm, gap: spacing.md },
    destRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      padding: spacing.md,
      minHeight: touch.min,
    },
    destText: { flex: 1 },
    dest: { ...type.mono, fontSize: type.size.md, color: c.text, marginTop: 2 },
    bar: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      borderTopWidth: 1,
      borderTopColor: c.border,
      backgroundColor: c.bg,
    },
  });
