import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { maglevEngine, type SignInMode, type VideoQueue } from 'maglev-engine';
import { useTheme } from '../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../constants/theme';
import { haptic } from '../constants/haptics';
import { PLAYLIST_COPY as C, linkBatchCopy as BC, signInCopy } from '../constants/copy';
import { ArrivalSlide, useArrival } from '../components/ui/ArrivalSlide';
import { Button, EmptyBlock, ListRow, MorphButton, ProgressBar, Screen, Sheet, TextField, Toggle, useMorphSettle } from '../components/ui';
import { SignInErrorBlock } from '../components/videoSites/SignInBlock';
import { isSignInCode } from '../utils/signIn';
import { ChipGroup } from '../components/settings/SettingsParts';
import { Checkbox } from '../components/detail/Checkbox';
import { useBrowserPrefs } from '../utils/prefs/browser';
import { isVideoSiteErrorCode, videoSiteErrorMessage, type VideoSiteErrorDetails } from '../utils/videoSites';
import {
  PLAYLIST_QUALITIES, addedCount, buildVideoPlaylistInfo, canTryWithAccount, defaultPlaylistQuality, needAccountCount, entryResultLabel, formatPlaylistDuration,
  rangeIndexes, retryableEntries, type PlaylistQuality, type VideoPlaylistEntry,
} from '../utils/videoPlaylist';
import { batchDone, listStoppedLine } from '../components/transfers/VideoWorkBanners';

/** The playlist's own page size: Kotlin reads 100 entries from `start`. */
const PAGE = 100;
const POLL_MS = 1000;
/** A failed queue read is asked again this often, this many times, before the screen says the list is gone. */
const READ_RETRY_MS = 1000;
const READ_RETRIES = 15;

const QUALITY_OPTIONS = PLAYLIST_QUALITIES.map((q) => ({ value: q, label: C.qualities[q] }));

/**
 * Choose videos. `?url=<playlist link>` reads the playlist and lets the person tick videos; Download hands the picked
 * ones to the queue in Kotlin and moves to `?queue=<id>`, which shows the queue's progress and, once it ends, its results.
 */
export default function ChooseVideosScreen() {
  const params = useLocalSearchParams<{ url?: string; queue?: string }>();
  const router = useRouter();
  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.dismissTo('/');
  }, [router]);
  const queueId = typeof params.queue === 'string' ? params.queue : '';
  const url = typeof params.url === 'string' ? params.url.trim() : '';
  if (queueId) return <QueueView id={queueId} onClose={close} />;
  return <PickerView url={url} onClose={close} />;
}

// ---------- Picker ----------

// A row's picture. A link that fails is remembered here, in the row, so one bad picture never re-renders the list; the
// plain block stays while it loads, when there is no link, and after an error.
const RowThumb = React.memo(function RowThumb({ uri, style }: { uri: string | null; style: object }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!uri || failed === uri) return <View style={style} importantForAccessibility="no" accessibilityElementsHidden />;
  return (
    <Image
      source={{ uri }}
      style={style}
      resizeMode="cover"
      // Android decodes at full size by default; resize keeps a big source from filling memory across many rows.
      resizeMethod="resize"
      onError={() => setFailed(uri)}
      accessibilityIgnoresInvertColors
      importantForAccessibility="no"
      accessibilityElementsHidden
    />
  );
});

function PickerView({ url, onClose }: { url: string; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const [prefs] = useBrowserPrefs();
  const [phase, setPhase] = useState<'reading' | 'ready' | 'error'>('reading');
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<VideoSiteErrorDetails | null>(null);
  // The site your account was used for when reading the list, while it isn't on the list of sites: Download then offers
  // the two switches. Null when the read didn't need your account, or the site is already listed.
  const [accountSite, setAccountSite] = useState<string | null>(null);
  const [useAccount, setUseAccount] = useState(true);
  const [alsoNextTime, setAlsoNextTime] = useState(false);
  const [title, setTitle] = useState('');
  const [entries, setEntries] = useState<VideoPlaylistEntry[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [quality, setQuality] = useState<PlaylistQuality | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const nextStart = useRef(1);
  const token = useRef(0);
  // The account mode the first page was read with: later pages must use it too, or a playlist opened with
  // "Try again with my account" falls back to `auto` and its remaining pages are refused.
  const modeRef = useRef<SignInMode | undefined>(undefined);
  // The native read this screen is waiting on, so leaving the screen or starting another read can stop it.
  const readIdRef = useRef<string | null>(null);
  const startingRef = useRef(false);

  const chosen: PlaylistQuality = quality ?? defaultPlaylistQuality(prefs.streamQuality, prefs.videoType, url);

  const stopRead = useCallback(() => {
    const id = readIdRef.current;
    readIdRef.current = null;
    if (id) void maglevEngine.videoSitesCancel(id);
  }, []);

  const newReadId = () => `playlist-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const read = useCallback(async (mode?: SignInMode) => {
    if (!url) {
      setErrorCode('PLAYLIST_EMPTY');
      setErrorDetails(null);
      setError(videoSiteErrorMessage('PLAYLIST_EMPTY'));
      setPhase('error');
      return;
    }
    stopRead();
    const mine = ++token.current;
    modeRef.current = mode;
    setPhase('reading');
    nextStart.current = 1;
    setAccountSite(null);
    const readId = newReadId();
    readIdRef.current = readId;
    const res = await maglevEngine.videoSitesResolvePlaylist(url, 1, readId, mode);
    if (readIdRef.current === readId) readIdRef.current = null;
    if (mine !== token.current) return;
    if (!res.ok) {
      setErrorCode(res.code ?? null);
      setErrorDetails(res.details ?? null);
      setError(videoSiteErrorMessage(res.code, res.details));
      setPhase('error');
      return;
    }
    let info;
    try {
      info = buildVideoPlaylistInfo(JSON.parse(res.json));
    } catch {
      info = null;
    }
    if (!info || info.entries.length === 0) {
      setErrorCode('PLAYLIST_EMPTY');
      setErrorDetails(null);
      setError(videoSiteErrorMessage('PLAYLIST_EMPTY'));
      setPhase('error');
      return;
    }
    nextStart.current = info.next ?? 1 + PAGE;
    setTitle(info.title);
    setEntries(info.entries);
    setTotal(info.total);
    setMore(info.truncated);
    setMoreFailed(false);
    setPicked(new Set(info.entries.filter((e) => !e.unavailable).map((e) => e.url)));
    setUseAccount(true);
    setAlsoNextTime(false);
    // The switches only make sense for a site that isn't on the list yet (a listed site already uses your account).
    // The list shows only once that is known: a Download tapped before it would leave out the account choice.
    const used = res.signIn?.used ? res.signIn.site : null;
    if (used) {
      try {
        const st = await maglevEngine.signInStatus(used);
        if (mine !== token.current) return;
        if (st.ok && !st.listed) setAccountSite(used);
      } catch {
        if (mine !== token.current) return;
      }
    }
    setPhase('ready');
  }, [url, stopRead]);

  useEffect(() => {
    void read();
    return () => {
      token.current++;
      stopRead();
    };
  }, [read, stopRead]);

  const loadMore = async () => {
    if (loadingMore) return;
    const mine = token.current;
    setLoadingMore(true);
    setMoreFailed(false);
    const readId = newReadId();
    readIdRef.current = readId;
    const res = await maglevEngine.videoSitesResolvePlaylist(url, nextStart.current, readId, modeRef.current);
    if (readIdRef.current === readId) readIdRef.current = null;
    if (mine !== token.current) return;
    setLoadingMore(false);
    let info;
    try {
      info = res.ok ? buildVideoPlaylistInfo(JSON.parse(res.json)) : null;
    } catch {
      info = null;
    }
    if (!info) {
      setMoreFailed(true);
      return;
    }
    nextStart.current = info.next ?? nextStart.current + PAGE;
    const seen = new Set(entries.map((e) => e.url));
    const fresh = info.entries.filter((e) => !seen.has(e.url));
    setEntries((list) => [...list, ...fresh]);
    setPicked((set) => {
      const next = new Set(set);
      for (const e of fresh) if (!e.unavailable) next.add(e.url);
      return next;
    });
    setMore(info.truncated);
  };

  const toggle = (e: VideoPlaylistEntry, on: boolean) => {
    if (e.unavailable) return;
    haptic('select');
    setPicked((set) => {
      const next = new Set(set);
      if (on) next.add(e.url);
      else next.delete(e.url);
      return next;
    });
  };

  const selectAll = () => {
    haptic('tap');
    setPicked(new Set(entries.filter((e) => !e.unavailable).map((e) => e.url)));
  };
  const clearAll = () => {
    haptic('tap');
    setPicked(new Set());
  };

  const rangeIdx = rangeIndexes(from, to, entries.length);
  const rangeBad = (from.trim() !== '' || to.trim() !== '') && !rangeIdx;
  const applyRange = () => {
    if (!rangeIdx) return;
    haptic('commit');
    setPicked((set) => {
      const next = new Set(set);
      for (const i of rangeIdx) if (!entries[i].unavailable) next.add(entries[i].url);
      return next;
    });
    setRangeOpen(false);
  };

  const count = picked.size;
  // The rows slide in as the playlist arrives, like the files of a torrent.
  const arriving = useArrival(entries.length > 0);
  const settleMorph = useMorphSettle();
  const start = async () => {
    if (startingRef.current || count === 0) return;
    startingRef.current = true;
    setStarting(true);
    setStartError('');
    // One add takes at most `addLimit` videos; the screen says so before the tap (`capNote`).
    const list = entries
      .filter((e) => picked.has(e.url))
      .slice(0, C.addLimit)
      .map((e) => ({ id: e.id, title: e.title, url: e.url }));
    const res = await maglevEngine.videoQueueStart({
      title,
      pageUrl: url,
      quality: chosen,
      // The audio settings are snapshotted now, so a change in Settings mid-queue doesn't change later videos.
      ...(chosen === 'audio' ? { audio: { audioFormat: prefs.audioFormat, audioQuality: prefs.audioQuality, mp3Bitrate: prefs.mp3Bitrate } } : {}),
      entries: list,
      // `useAccount` only ever travels with the site it is for.
      ...(accountSite ? { usedSite: accountSite, useAccount } : {}),
    });
    startingRef.current = false;
    if (!res.ok) {
      setStarting(false);
      haptic('fail');
      setStartError(isVideoSiteErrorCode(res.code) ? videoSiteErrorMessage(res.code, res.details) : C.startFailed);
      return;
    }
    // Also use it next time: the site joins the list. The queue is already running, so a refusal here costs nothing.
    if (accountSite && alsoNextTime) await maglevEngine.signInAddSite(accountSite);
    haptic('commit');
    // The button has become the bar: let it finish before the screen changes.
    await settleMorph();
    setStarting(false);
    router.replace({ pathname: '/choose-videos', params: { queue: res.id } });
  };

  if (phase === 'reading') {
    return (
      <Screen title={C.title} onBack={onClose}>
        <View style={styles.centered}>
          <Text style={styles.heading} accessibilityLiveRegion="polite">{C.reading}</Text>
          <View style={styles.loadingBar}>
            <ProgressBar indeterminate decorative />
          </View>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
        </View>
      </Screen>
    );
  }
  if (phase === 'error' && errorCode && isSignInCode(errorCode)) {
    return (
      <Screen title={C.title} onBack={onClose} scroll>
        <SignInErrorBlock
          code={errorCode}
          details={errorDetails}
          pageUrl={url}
          onTryWithAccount={() => void read('on')}
          onRetry={() => void read('auto')}
          onClose={onClose}
        />
      </Screen>
    );
  }
  if (phase === 'error') {
    return (
      <Screen title={C.title} onBack={onClose}>
        <EmptyBlock
          icon="warning"
          error
          title={C.readFailedTitle}
          body={error}
          primary={{ label: C.tryAgain, onPress: () => void read() }}
          secondary={{ label: C.back, onPress: onClose }}
        />
      </Screen>
    );
  }

  const header = (
    <View style={styles.header}>
      <Text style={styles.listTitle} numberOfLines={2}>{title}</Text>
      {more && total ? <Text style={styles.meta}>{C.showingFirst(entries.length, total)}</Text> : null}
      <Text style={styles.count} accessibilityLiveRegion="polite">{C.picked(count, entries.length)}</Text>
      <View style={styles.actions}>
        <Button label={C.selectAll} variant="secondary" onPress={selectAll} />
        <Button label={C.clear} variant="secondary" onPress={clearAll} />
        <Button label={C.pickRange} variant="secondary" onPress={() => { setFrom(''); setTo(''); setRangeOpen(true); }} />
      </View>
      <ChipGroup label={C.qualityLabel} options={QUALITY_OPTIONS} value={chosen} onChange={(q) => { haptic('select'); setQuality(q); }} />
    </View>
  );

  const footer = more ? (
    <View style={styles.moreWrap}>
      {moreFailed ? <Text style={styles.meta}>{videoSiteErrorMessage('SITE_FAILED')}</Text> : null}
      <Button label={loadingMore ? C.loadingMore : C.loadMore} variant="secondary" disabled={loadingMore} fullWidth onPress={() => void loadMore()} />
    </View>
  ) : undefined;

  return (
    <Screen title={C.title} onBack={onClose}>
      <FlatList
        data={entries}
        keyExtractor={(e) => e.url}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        extraData={picked}
        renderItem={({ item, index }) => {
          const on = picked.has(item.url);
          const dur = formatPlaylistDuration(item.durationSec);
          return (
            <ArrivalSlide index={arriving ? index : undefined}>
            <View style={styles.row}>
              <Checkbox checked={on} disabled={item.unavailable} onChange={(next) => toggle(item, next)} accessibilityLabel={`${index + 1}. ${item.title}`} />
              <Pressable
                style={styles.rowPress}
                onPress={() => toggle(item, !on)}
                disabled={item.unavailable}
                importantForAccessibility="no"
                accessibilityElementsHidden
              >
                <RowThumb uri={item.thumbnail} style={styles.thumb} />
                <View style={styles.rowText}>
                  <Text style={[styles.rowTitle, item.unavailable && styles.rowMuted]} numberOfLines={2}>{`${index + 1}. ${item.title}`}</Text>
                  {item.unavailable ? <Text style={styles.rowMeta}>{C.unavailable}</Text> : dur ? <Text style={styles.rowMeta}>{dur}</Text> : null}
                </View>
              </Pressable>
            </View>
            </ArrivalSlide>
          );
        }}
      />
      <View style={styles.bottom}>
        {accountSite ? (
          <>
            <ListRow
              title={signInCopy.queueUseAccount(count)}
              accessory={<Toggle value={useAccount} onValueChange={setUseAccount} accessibilityLabel={signInCopy.queueUseAccount(count)} disabled={starting} />}
            />
            <ListRow
              title={signInCopy.queueNextTime(accountSite)}
              accessory={<Toggle value={alsoNextTime} onValueChange={setAlsoNextTime} accessibilityLabel={signInCopy.queueNextTime(accountSite)} disabled={starting} />}
            />
            {accountSite === 'youtube.com' ? <Text style={styles.meta}>{signInCopy.ytRisk}</Text> : null}
          </>
        ) : null}
        {count > C.addLimit ? <Text style={styles.meta}>{C.capNote(C.addLimit, count)}</Text> : null}
        {startError ? <Text style={styles.error} accessibilityRole="alert">{startError}</Text> : null}
        <MorphButton
          label={count === 0 ? C.pickAtLeastOne : C.download(Math.min(count, C.addLimit))}
          morphed={starting}
          disabled={count === 0}
          onPress={() => void start()}
        />
      </View>
      <Sheet visible={rangeOpen} onClose={() => setRangeOpen(false)} title={C.rangeTitle} subtitle={C.rangeHelper}>
        <View style={styles.sheetBody}>
          <TextField label={C.from} value={from} onChangeText={setFrom} placeholder="1" keyboardType="number-pad" mono onSurface maxLength={5} />
          <TextField
            label={C.to}
            value={to}
            onChangeText={setTo}
            placeholder={String(entries.length)}
            keyboardType="number-pad"
            mono
            onSurface
            maxLength={5}
            error={rangeBad ? C.rangeError(entries.length) : undefined}
          />
          <Button label={C.pickThese} size="lg" fullWidth disabled={!rangeIdx} onPress={applyRange} />
        </View>
      </Sheet>
    </Screen>
  );
}

// ---------- Queue ----------

function QueueView({ id, onClose }: { id: string; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const [prefs] = useBrowserPrefs();
  const [queue, setQueue] = useState<VideoQueue | null>(null);
  const [gone, setGone] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const reload = useRef<() => void>(() => {});

  // A batch is also live while it waits for Wi-Fi and while it removes what Undo took back.
  const running = queue?.state === 'running' || queue?.state === 'waitingNetwork' || queue?.state === 'undoing';
  const settled = queue !== null && !running;
  const isBatch = !!queue?.batch;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failedReads = 0;
    const tick = async () => {
      const res = await maglevEngine.videoWorkList();
      if (!alive) return;
      if (!res.ok) {
        // A read that failed (the engine is still starting after a launch from the notification) says nothing about the
        // queue, so it is asked again before the screen claims the list is gone.
        failedReads += 1;
        if (failedReads >= READ_RETRIES) setGone(true);
        else timer = setTimeout(() => void tick(), READ_RETRY_MS);
        return;
      }
      failedReads = 0;
      const found = res.queues.find((q) => q.id === id) ?? null;
      if (!found) {
        setGone(true);
        return;
      }
      // The list carries a batch's counts only; its entries come from the one-queue call.
      let shown = found;
      if (found.batch) {
        const full = await maglevEngine.linkQueueGet(id);
        if (!alive) return;
        if (full.ok) shown = full.queue;
      }
      setQueue(shown);
      // An ended queue never changes again, so polling stops with it.
      if (found.state === 'running' || found.state === 'waitingNetwork' || found.state === 'undoing') timer = setTimeout(() => void tick(), POLL_MS);
    };
    reload.current = () => {
      if (timer) clearTimeout(timer);
      void tick();
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [id]);

  const tryWithAccount = async () => {
    if (busy) return;
    setBusy(true);
    haptic('tap');
    const res = await maglevEngine.videoQueueRetryWithAccount(id);
    setRefused(!res.ok);
    setBusy(false);
    // The same queue runs again, so the screen goes back to polling it.
    if (res.ok) reload.current();
  };

  const stopAccount = async () => {
    if (busy) return;
    setBusy(true);
    await maglevEngine.videoQueueStopAccount(id);
    setBusy(false);
    reload.current();
  };

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    haptic('tap');
    await maglevEngine.videoQueueStop(id);
  };

  const done = async () => {
    if (busy) return;
    setBusy(true);
    await maglevEngine.videoWorkDismiss(id);
    onClose();
  };

  const retry = async () => {
    if (!queue || busy) return;
    const again = retryableEntries(queue.entries, queue.state).map((e) => ({ id: e.id, title: e.title, url: e.url, ...(e.kind === 'photo' || e.kind === 'video' ? { kind: e.kind } : {}) }));
    if (again.length === 0) return;
    setBusy(true);
    // The queue hands back what it started with; the Video quality setting only covers a queue that predates that.
    const res = await maglevEngine.videoQueueStart({
      title: queue.title,
      pageUrl: queue.pageUrl,
      quality: queue.quality ?? defaultPlaylistQuality(prefs.streamQuality, prefs.videoType, queue.pageUrl),
      ...(queue.audio ? { audio: queue.audio } : {}),
      ...(queue.folder ? { folder: queue.folder } : {}),
      signIn: queue.signIn ?? 'auto',
      usedSite: queue.usedSite ?? null,
      ...(queue.noSite ? { noSite: true } : {}),
      entries: again,
    });
    if (!res.ok) {
      haptic('fail');
      setBusy(false);
      return;
    }
    await maglevEngine.videoWorkDismiss(id);
    haptic('commit');
    router.replace({ pathname: '/choose-videos', params: { queue: res.id } });
  };

  if (gone && !queue) {
    return (
      <Screen title={C.title} onBack={onClose}>
        <EmptyBlock icon="warning" title={C.gone} primary={{ label: C.done, onPress: onClose }} />
      </Screen>
    );
  }
  if (!queue) {
    return (
      <Screen title={C.title} onBack={onClose}>
        <View style={styles.centered}>
          <Text style={styles.heading} accessibilityLiveRegion="polite">{C.reading}</Text>
        </View>
      </Screen>
    );
  }

  const added = isBatch ? queue.counts?.added ?? addedCount(queue.entries) : addedCount(queue.entries);
  const needAccount = isBatch ? 0 : needAccountCount(queue);
  const sites = Object.keys(queue.stoppedSites ?? {});
  const stoppedLine = isBatch ? (sites.length ? sites.map((site) => BC.siteStopped(site)).join(' ') : null) : listStoppedLine(queue);
  // A batch's Try again would start a playlist queue, so only a playlist queue offers it.
  const retryable = isBatch ? 0 : retryableEntries(queue.entries, queue.state).length;
  const batchFailed = (queue.counts?.failed ?? 0) + (queue.counts?.timeout ?? 0);
  const headline = isBatch
    ? queue.state === 'undone'
      ? BC.summaryUndone
      : queue.state === 'undoing'
        ? BC.line.removing
        : running
          ? BC.line.adding(batchDone(queue), queue.total)
          : BC.summary(added, queue.total, batchFailed)
    : running
      ? C.adding(Math.min(queue.done + 1, queue.total), queue.total)
      : queue.state === 'full'
        ? C.summary.full(added, queue.total)
        : queue.state === 'stopped'
          ? C.summary.stopped(added, queue.total)
          : C.summary.done(added, queue.total, retryable);

  return (
    <Screen title={isBatch ? BC.detailsTitle : queue.title || C.title} onBack={onClose}>
      <FlatList
        data={queue.entries}
        keyExtractor={(e, i) => `${e.id}-${i}`}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={styles.count} accessibilityLiveRegion="polite">{headline}</Text>
            {stoppedLine ? <Text style={styles.meta}>{stoppedLine}</Text> : null}
            {needAccount > 0 && !running ? <Text style={styles.meta}>{signInCopy.queueNeedAccount(needAccount)}</Text> : null}
            {refused ? <Text style={styles.error}>{signInCopy.queueRetryFailed}</Text> : null}
            {running && queue.usesAccount ? <Button label={signInCopy.queueStopAccount} variant="secondary" disabled={busy} onPress={() => void stopAccount()} /> : null}
            {running ? <Button label={stopping ? C.stopping : C.stopAdding} variant="secondary" disabled={stopping} onPress={() => void stop()} /> : null}
          </View>
        }
        renderItem={({ item, index }) => {
          const failed = item.result === 'failed';
          return (
            <View style={styles.resultRow}>
              <Text style={styles.rowTitle} numberOfLines={2}>{`${index + 1}. ${item.title}`}</Text>
              <Text style={[styles.rowMeta, failed && styles.failed]}>{isBatch && failed && (item.code === 'NOT_A_FILE' || item.code === 'NOT_A_FILE_NO_VIDEO') ? BC.notAFile : entryResultLabel(item, isBatch ? BC.results : C.results)}</Text>
            </View>
          );
        }}
      />
      {settled ? (
        <View style={styles.bottom}>
          {canTryWithAccount(queue) ? <Button label={signInCopy.queueTryWithAccount} size="lg" fullWidth disabled={busy} onPress={() => void tryWithAccount()} /> : null}
          {retryable > 0 ? <Button label={C.tryAgain} variant="secondary" size="lg" fullWidth disabled={busy} onPress={() => void retry()} /> : null}
          <Button label={C.done} size="lg" fullWidth disabled={busy} onPress={() => void done()} />
        </View>
      ) : null}
    </Screen>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, paddingHorizontal: spacing.xxxl },
    heading: { ...type.bodyStrong, fontSize: type.size.xl, color: c.text, textAlign: 'center' },
    loadingBar: { width: '70%' },
    header: { padding: spacing.lg, gap: spacing.md, alignItems: 'flex-start' },
    listTitle: { ...type.heading, fontSize: type.size.xl, color: c.text },
    meta: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    count: { ...type.bodyStrong, fontSize: type.size.lg, color: c.text },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, minHeight: touch.min },
    rowPress: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingRight: spacing.lg, minHeight: touch.min },
    rowText: { flex: 1, justifyContent: 'center' },
    thumb: { width: 96, height: 54, borderRadius: radius.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    rowTitle: { ...type.mono, fontSize: type.size.md, color: c.text },
    rowMuted: { color: c.textMuted },
    rowMeta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    failed: { color: c.danger },
    resultRow: {
      marginHorizontal: spacing.lg,
      marginBottom: spacing.sm,
      padding: spacing.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
    },
    moreWrap: { padding: spacing.lg, gap: spacing.sm },
    bottom: { padding: spacing.lg, gap: spacing.sm, borderTopWidth: 1, borderTopColor: c.border },
    error: { ...type.body, fontSize: type.size.md, color: c.danger },
    sheetBody: { gap: spacing.md, paddingBottom: spacing.lg },
  });
