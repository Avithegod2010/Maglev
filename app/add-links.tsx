import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { maglevEngine } from 'maglev-engine';
import { useTheme } from '../context/ThemeContext';
import { useSettings } from '../context/SettingsContext';
import { effectiveDefault } from '../utils/debridAdd';
import { useMaglevEngine } from '../context/EngineContext';
import { ThemeColors, radius, spacing, touch, type } from '../constants/theme';
import { haptic } from '../constants/haptics';
import { PLAYLIST_COPY, empty, linkBatchCopy as C, mobileDataCountLine, notices } from '../constants/copy';
import { ArrivalSlide, useArrival } from '../components/ui/ArrivalSlide';
import { Banner, Button, Chip, EmptyBlock, MorphButton, PressableScale, Screen, Sheet, useMorphSettle } from '../components/ui';
import { ChipGroup } from '../components/settings/SettingsParts';
import { useBrowserPrefs } from '../utils/prefs/browser';
import { PLAYLIST_QUALITIES, defaultPlaylistQuality, type PlaylistQuality } from '../utils/videoPlaylist';
import { pickFolderForThisDownload } from '../utils/downloadFolder';
import { START_ENGINE_LABEL, engineStoppedBody, isEngineStopped } from '../utils/addErrorNotice';
import { refreshBatchUndoTimeout } from '../utils/batchUndoNative';
import { PixelIcon, type PixelIconName } from '../components/PixelIcon';
import { Checkbox } from '../components/detail/Checkbox';
import { MAX_LINKS, MAX_TEXT_BYTES, buildQueueEntries, extractLinks, isSafeShareId, matchTransfers, type FoundKind, type FoundLink } from '../utils/linkBatch';
import { takeLinkBatch } from '../utils/linkBatchHandoff';
import { useDebugControls } from '../utils/debug/debugControls';

type Filter = 'all' | 'ticked' | 'notTicked';

const ICONS: Record<FoundKind, PixelIconName> = {
  torrent: 'magnet',
  hash: 'magnet',
  torrent_file: 'magnet',
  video: 'file-video',
  stream: 'stream',
  file: 'file',
  link: 'link',
  playlist: 'queue',
  own_network: 'network',
  unsupported: 'warning',
};

const QUALITY_OPTIONS = PLAYLIST_QUALITIES.map((q) => ({ value: q, label: PLAYLIST_COPY.qualities[q] }));
const WHEN_OPTIONS = [
  { value: 'now', label: C.options.startNow },
  { value: 'paused', label: C.options.addPaused },
] as const;

/** Every kind that would join the torrent network: a magnet, a bare hash, and a .torrent link alike. */
const TORRENT_KINDS: ReadonlySet<FoundKind> = new Set(['torrent', 'hash', 'torrent_file']);
/** Kinds that can never be ticked. */
const NEVER: ReadonlySet<FoundKind> = new Set(['playlist', 'own_network', 'unsupported']);

function hostOf(url: string): string {
  return /^[a-z]+:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url)?.[1]?.replace(/^www\./i, '') ?? '';
}

/** The name a row shows: what the link carries, else a plain word for its kind. */
function nameOf(l: FoundLink): string {
  if (l.name) return l.name;
  if (l.kind === 'hash') return C.lines.hashName;
  if (l.kind === 'torrent') return C.lines.torrent;
  return l.url.replace(/^[a-z]+:\/\/(?:www\.)?/i, '');
}

function lineOf(l: FoundLink, have: boolean, serviceOn: boolean): string {
  if (have) return C.lines.inTransfers;
  if (serviceOn && TORRENT_KINDS.has(l.kind)) return C.lines.serviceOn;
  const host = hostOf(l.url);
  switch (l.kind) {
    case 'torrent': return C.lines.torrent;
    case 'hash': return C.lines.hash;
    case 'torrent_file': return C.lines.torrentFile(host);
    case 'playlist': return C.lines.playlist;
    case 'own_network': return C.lines.ownNetwork;
    case 'unsupported': return C.lines.unsupported;
    case 'video': return C.lines.video(host);
    case 'stream': return C.lines.stream(host);
    case 'file': return C.lines.file(host);
    default: return C.lines.later;
  }
}

interface Row {
  link: FoundLink;
  have: boolean;
  /** Can be ticked at all. */
  canTick: boolean;
  line: string;
}

/**
 * Review links. The text was already read into a list of links; the person ticks what to add. Add hands the ticked
 * links to the batch queue in the engine, which keeps going when this screen is gone.
 */
export default function AddLinksScreen() {
  const params = useLocalSearchParams<{ batch?: string; via?: string; file?: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { telemetry, downloads, showNotice, onMeteredNetwork, restartEngine, defaultStoragePath, storageStatus } = useMaglevEngine();
  const [prefs] = useBrowserPrefs();
  const { settings } = useSettings();
  // A download service is a privacy choice made for magnets: this list never sends one to peers behind it. The
  // choice made on the paste screen wins; without one, the saved setting decides.
  const via = typeof params.via === 'string' && params.via ? params.via : null;
  const serviceOn = via ? via !== 'maglev' : effectiveDefault(settings.debrid) !== 'maglev';
  const [links, setLinks] = useState<FoundLink[] | null>(null);
  // Why the list is empty, when the reason isn't "no links in it" (a shared list that is gone or too big).
  const [emptyWhy, setEmptyWhy] = useState<string | null>(null);
  // The list last taken, by its one-time id. A second share while this screen is open arrives as new params on the
  // same screen; it must replace the list (and be read, so its file is not left behind), not be ignored.
  const taken = useRef<string | null>(null);
  const optionsRowRef = useRef<any>(null);
  useEffect(() => {
    const file = typeof params.file === 'string' ? params.file : '';
    const token = `${file}|${typeof params.batch === 'string' ? params.batch : ''}`;
    if (taken.current === token) return;
    const first = taken.current === null;
    taken.current = token;
    if (!first) {
      setLinks(null);
      setEmptyWhy(null);
      setTicked(null);
      setFilter('all');
      setAddError(null);
      setAddStopped(false);
    }
    if (!file) {
      setLinks(takeLinkBatch(typeof params.batch === 'string' ? params.batch : '') ?? []);
      return;
    }
    // A share leaves its text in a file under a one-time id; the native side reads it once and deletes it.
    void (async () => {
      const res = isSafeShareId(file) ? await maglevEngine.linkShareTake(file) : null;
      // A newer share arrived while this one was read: the newer list wins.
      if (taken.current !== token) return;
      if (!res || !res.ok) {
        setEmptyWhy(C.shareGone);
        setLinks([]);
      } else if (res.text.length > MAX_TEXT_BYTES) {
        setEmptyWhy(C.fileTooBig);
        setLinks([]);
      } else {
        setLinks(extractLinks(res.text));
      }
    })();
  }, [params.batch, params.file]);
  useEffect(() => {
    void refreshBatchUndoTimeout();
  }, []);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.dismissTo('/');
  }, [router]);

  const haveKeys = useMemo(
    () => matchTransfers(links ?? [], telemetry.torrents.map((t) => t.id), downloads),
    [links, telemetry.torrents, downloads],
  );
  const rows: Row[] = useMemo(
    () =>
      (links ?? []).map((link) => {
        const have = haveKeys.has(link.key);
        const magnet = TORRENT_KINDS.has(link.kind);
        const canTick = !NEVER.has(link.kind) && !(serviceOn && magnet);
        return { link, have, canTick, line: lineOf(link, have, serviceOn) };
      }),
    [links, haveKeys, serviceOn],
  );

  // What was ticked by hand is kept when the Transfers marks change; the first look ticks every plain row.
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const tickedNow = useMemo(() => {
    if (ticked) return ticked;
    const first = new Set<string>();
    for (const r of rows) if (r.canTick && r.link.ticked && !r.have && first.size < MAX_LINKS) first.add(r.link.key);
    return first;
  }, [ticked, rows]);

  const [filter, setFilter] = useState<Filter>('all');
  const [adding, setAdding] = useState(false);
  const settleMorph = useMorphSettle();
  // Set once the person leaves, so a finished button settle does not navigate afterwards.
  const leftRef = useRef(false);
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);
  const [addError, setAddError] = useState<string | null>(null);
  const [addStopped, setAddStopped] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [folder, setFolder] = useState<{ path: string; label: string } | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [quality, setQuality] = useState<PlaylistQuality | null>(null);
  const [paused, setPaused] = useState(false);

  const toggle = useCallback(
    (key: string, on: boolean) => {
      haptic('select');
      const next = new Set(tickedNow);
      if (on && next.size >= MAX_LINKS) return;
      if (on) next.add(key);
      else next.delete(key);
      setTicked(next);
    },
    [tickedNow],
  );
  const selectAll = () => {
    haptic('select');
    const next = new Set<string>();
    for (const r of rows) if (r.canTick && !r.have && r.link.kind !== 'hash' && next.size < MAX_LINKS) next.add(r.link.key);
    setTicked(next);
  };
  const clear = () => {
    haptic('select');
    setTicked(new Set());
  };

  // The rows slide in as the list arrives, like the files of a torrent.
  const arriving = useArrival(rows.length > 0);
  const cantAdd = rows.filter((r) => !r.canTick).length;
  const inTransfers = rows.filter((r) => r.have).length;
  const shown = rows.filter((r) => (filter === 'all' ? true : filter === 'ticked' ? tickedNow.has(r.link.key) : !tickedNow.has(r.link.key)));
  const n = tickedNow.size;

  const pickedRows = useMemo(() => rows.filter((r) => tickedNow.has(r.link.key)), [rows, tickedNow]);
  // Quality only matters when a ticked row is read by a video tool; the default follows Settings, as Choose videos does.
  const hasVideo = pickedRows.some((r) => r.link.kind === 'video' || r.link.kind === 'stream');
  const chosen: PlaylistQuality = quality ?? defaultPlaylistQuality(prefs.streamQuality, prefs.videoType);
  const rootDisplay = settings.downloadFolder?.displayName ?? storageStatus?.path ?? defaultStoragePath;
  const folderLabel = folder?.label ?? rootDisplay ?? '';
  const optionsLine = C.options.row(folderLabel, hasVideo ? `Videos ${PLAYLIST_COPY.qualities[chosen]}` : null, paused);
  const mobileNote = mobileDataCountLine(onMeteredNetwork, settings.network.wifiOnly, n);

  const changeFolder = async () => {
    haptic('tap');
    setFolderError(null);
    try {
      // This batch only: the default folder is untouched.
      const res = await pickFolderForThisDownload(() => maglevEngine.pickFolder());
      if (res.kind === 'cancelled') return;
      if (res.kind === 'unsupported') {
        setFolderError(notices.inline.folderNotDirect);
        return;
      }
      setFolder({ path: res.path, label: res.label });
    } catch {
      setFolderError(notices.inline.folderPickerFailed);
    }
  };

  const add = useCallback(async () => {
    if (adding || !pickedRows.length) return;
    setAdding(true);
    setAddError(null);
    setAddStopped(false);
    const entries = buildQueueEntries(pickedRows.map((r) => r.link), nameOf);
    let res;
    try {
      res = await maglevEngine.linkQueueStart({
        title: C.detailsTitle,
        entries,
        quality: chosen,
        // Snapshotted now, so a change in Settings mid-batch doesn't change later videos.
        ...(chosen === 'audio' ? { audio: { audioFormat: prefs.audioFormat, audioQuality: prefs.audioQuality, mp3Bitrate: prefs.mp3Bitrate } } : {}),
        folder: folder?.path ?? null,
        paused,
      });
    } catch {
      res = null;
    }
    if (!res || !res.ok) {
      setAdding(false);
      haptic('fail');
      if (res && isEngineStopped(res)) {
        setAddStopped(true);
        setAddError(engineStoppedBody(res));
      } else {
        setAddError(C.saveFailed);
      }
      return;
    }
    haptic('commit');
    // The button has become the bar: let it finish before the screen goes.
    await settleMorph();
    if (leftRef.current) return;
    router.dismissTo('/');
    // No Undo here: the batch's line in Transfers has the one Undo, and it stays for the whole window.
    showNotice({ message: C.notices.adding(entries.length) }, 4000);
  }, [adding, pickedRows, chosen, prefs.audioFormat, prefs.audioQuality, prefs.mp3Bitrate, folder, paused, router, showNotice, settleMorph]);

  const renderItem = useCallback(
    ({ item, index }: { item: Row; index: number }) => {
      const on = tickedNow.has(item.link.key);
      const label = `${nameOf(item.link)}, ${item.line}`;
      return (
        <ArrivalSlide index={arriving ? index : undefined}>
        <View style={[styles.row, !item.canTick && styles.rowDim]} accessible={!item.canTick} accessibilityLabel={!item.canTick ? label : undefined}>
          <View style={styles.tick}>
            {item.canTick ? <Checkbox checked={on} onChange={(v) => toggle(item.link.key, v)} accessibilityLabel={label} /> : null}
          </View>
          <View style={styles.icon}>
            <PixelIcon name={ICONS[item.link.kind]} size={20} color={colors.textMuted} />
          </View>
          <View style={styles.text}>
            <Text style={styles.name} numberOfLines={1} ellipsizeMode="middle">
              {nameOf(item.link)}
              {item.link.times > 1 ? `  ${item.link.times}×` : ''}
            </Text>
            <Text style={styles.line}>{item.line}</Text>
          </View>
        </View>
        </ArrivalSlide>
      );
    },
    [tickedNow, toggle, styles, colors.textMuted, arriving],
  );

  // The debug actions (pull request builds only) drive this screen through its own setters and its own Add.
  useDebugControls('add-links', {
    ready: links !== null,
    count: links?.length ?? 0,
    pickedCount: pickedRows.length,
    adding,
    failure: addError,
    setQuality: (q: PlaylistQuality) => setQuality(q),
    setPaused: (p: boolean) => setPaused(p),
    add: () => void add(),
  });

  if (links === null) return <Screen title={C.title} onBack={close} />;
  if (!links.length) {
    return (
      <Screen title={C.title} onBack={close}>
        <EmptyBlock icon="link" title={emptyWhy ?? C.noneFound} />
      </Screen>
    );
  }
  return (
    <Screen title={C.title} onBack={close} edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.sum}>
        <Text style={styles.counts}>
          {[C.counts.found(rows.length), C.counts.ticked(n), inTransfers ? C.counts.inTransfers(inTransfers) : null, cantAdd ? C.counts.cantAdd(cantAdd) : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <View style={styles.chips}>
          <Chip label={C.filters.all} selected={filter === 'all'} onPress={() => setFilter('all')} />
          <Chip label={C.filters.ticked} selected={filter === 'ticked'} onPress={() => setFilter('ticked')} />
          <Chip label={C.filters.notTicked} selected={filter === 'notTicked'} onPress={() => setFilter('notTicked')} />
          <Chip label={C.filters.selectAll} onPress={selectAll} />
          <Chip label={C.filters.clear} onPress={clear} />
        </View>
        {links.length > MAX_LINKS ? <Banner tone="warning" title={C.capNote(MAX_LINKS)} /> : null}
      </View>
      <FlatList data={shown} keyExtractor={(r) => r.link.key} renderItem={renderItem} style={styles.list} initialNumToRender={20} windowSize={9} />
      <View style={styles.foot}>
        {mobileNote ? <Banner tone="info" title={mobileNote} /> : null}
        {addError ? (
          addStopped ? (
            <Banner
              tone="danger"
              title={empty.engineStopped.title}
              body={addError}
              actionLabel={START_ENGINE_LABEL}
              onAction={() => void restartEngine().then((ok) => { if (ok) void add(); })}
            />
          ) : (
            <Banner tone="danger" title={addError} />
          )
        ) : null}
        <PressableScale pressableRef={optionsRowRef} style={styles.optionsRow} onPress={() => setOptionsOpen(true)} haptic="tap" accessibilityRole="button" accessibilityLabel={optionsLine} disabled={adding}>
          <Text style={styles.optionsText} numberOfLines={1} ellipsizeMode="middle">{optionsLine}</Text>
          <PixelIcon name="chevron-right" size={20} color={colors.textMuted} />
        </PressableScale>
        <MorphButton label={n ? C.add(n) : C.addNone} morphed={adding} disabled={!n} onPress={() => void add()} />
      </View>
      <Sheet visible={optionsOpen} onClose={() => setOptionsOpen(false)} title={C.options.title} returnFocusRef={optionsRowRef}>
        <View style={styles.sheetBody}>
          <View style={styles.destRow}>
            <View style={styles.destText}>
              <Text style={styles.line}>{C.options.saveTo}</Text>
              <Text style={styles.dest} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={`${C.options.saveTo} ${folderLabel}`}>{folderLabel}</Text>
            </View>
            <Button label={C.options.change} variant="secondary" onPress={() => void changeFolder()} />
          </View>
          {folderError ? <Text style={styles.error}>{folderError}</Text> : null}
          {hasVideo ? (
            <>
              <ChipGroup label={C.options.videoPages} options={QUALITY_OPTIONS} value={chosen} onChange={(q) => { haptic('select'); setQuality(q); }} />
              <Text style={styles.line}>{chosen === 'audio' ? C.options.audioNote : C.options.videoNote(PLAYLIST_COPY.qualities[chosen])}</Text>
            </>
          ) : null}
          <ChipGroup label={C.options.whenAdded} options={WHEN_OPTIONS} value={paused ? 'paused' : 'now'} onChange={(v) => { haptic('select'); setPaused(v === 'paused'); }} />
          <Text style={styles.line}>{C.options.network}</Text>
          <Button label={C.options.done} size="lg" fullWidth onPress={() => setOptionsOpen(false)} />
        </View>
      </Sheet>
    </Screen>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    sum: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: c.border },
    counts: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    list: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingRight: spacing.lg, borderBottomWidth: 1, borderBottomColor: c.border },
    rowDim: { opacity: 0.6 },
    tick: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    icon: { width: 28, alignItems: 'center' },
    text: { flex: 1, paddingLeft: spacing.sm, paddingVertical: spacing.sm },
    name: { ...type.mono, fontSize: type.size.md, color: c.text },
    line: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    foot: { padding: spacing.lg, gap: spacing.sm, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg },
    optionsRow: { flexDirection: 'row', alignItems: 'center', minHeight: touch.min, gap: spacing.sm },
    optionsText: { ...type.body, fontSize: type.size.md, color: c.text, flex: 1 },
    sheetBody: { gap: spacing.md, paddingBottom: spacing.lg },
    destRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    destText: { flex: 1 },
    dest: { ...type.mono, fontSize: type.size.md, color: c.text },
    error: { ...type.body, fontSize: type.size.md, color: c.danger },
  });
