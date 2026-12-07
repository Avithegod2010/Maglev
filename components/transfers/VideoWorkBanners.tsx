import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { maglevEngine, type VideoJob, type VideoQueue } from 'maglev-engine';
import { spacing } from '../../constants/theme';
import { PLAYLIST_COPY as C, linkBatchCopy as BC, quickShareCopy, signInCopy } from '../../constants/copy';
import { Banner, Button } from '../ui';
import { addedCount, canTryWithAccount, needAccountCount, retryableEntries } from '../../utils/videoPlaylist';
import { videoSiteErrorMessage } from '../../utils/videoSites';
import { isSignInCode } from '../../utils/signIn';
import { openBrowser } from '../../utils/browser/openBrowser';
import { batchUndoWindowMs } from '../../utils/undoWindow';
import { refreshBatchUndoTimeout } from '../../utils/batchUndoNative';

const POLL_MS = 4000;
/** The most of the screen's height the cards above the list may take. */
const MAX_HEIGHT_SHARE = 0.35;

/** Entries of a batch that have a final result. The line counts these, never the position in the list. */
export function batchDone(q: VideoQueue): number {
  return q.counts ? Math.max(0, q.total - q.counts.waiting) : q.done;
}

/** True while the batch's Undo is still offered: its window has not ended and it is not already being undone. */
export function batchCanUndo(q: VideoQueue, now: number): boolean {
  return !!q.batch && q.state !== 'undoing' && q.state !== 'undone' && typeof q.createdAt === 'number' && now < q.createdAt + batchUndoWindowMs();
}


/**
 * The reason line when the list stopped itself, built from the code that stopped it. Null when it didn't, and the bare
 * "The list stopped" when the code has no reason of its own (or the site that asked is unknown).
 */
export function listStoppedLine(q: VideoQueue): string | null {
  if (!q.listStoppedBy) return null;
  const by = q.listStoppedBy;
  const reason =
    by === 'SIGN_IN_MISSING'
      ? q.listStoppedSite
        ? signInCopy.listStoppedNotSignedIn(q.listStoppedSite)
        : null
      : (signInCopy.listStoppedReasons as Record<string, string | undefined>)[by] ?? null;
  return reason ? signInCopy.queueListStoppedLine(reason) : signInCopy.queueListStopped;
}

/**
 * One line for each playlist queue and failed background video that has not been dismissed. The lists come from the
 * native side, so on a build without it (an error from the bridge) nothing shows.
 */
export function VideoWorkBanners() {
  const router = useRouter();
  const { height } = useWindowDimensions();
  const [queues, setQueues] = useState<VideoQueue[]>([]);
  const [jobs, setJobs] = useState<VideoJob[]>([]);
  // Queue ids whose retry the engine refused, and the ones with a call in flight (one tap at a time).
  const [retryRefused, setRetryRefused] = useState<Record<string, boolean>>({});
  const [busyQueues, setBusyQueues] = useState<Record<string, boolean>>({});
  // Re-renders when the earliest Undo window ends, so the button goes away on time without waiting for a poll. The button itself reads the clock at render, so a stale render never keeps it past its window.
  const [rerender, setRerender] = useState(0);
  useEffect(() => {
    void refreshBatchUndoTimeout();
  }, []);
  useEffect(() => {
    const t = Date.now();
    const ends = queues.filter((q) => batchCanUndo(q, t)).map((q) => (q.createdAt as number) + batchUndoWindowMs());
    if (!ends.length) return;
    const timer = setTimeout(() => setRerender((n) => n + 1), Math.max(0, Math.min(...ends) - t) + 50);
    return () => clearTimeout(timer);
  }, [queues, rerender]);

  const load = useCallback(async () => {
    const res = await maglevEngine.videoWorkList();
    if (!res.ok) {
      setQueues([]);
      setJobs([]);
      return;
    }
    setQueues(res.queues);
    setJobs(res.jobs);
  }, []);

  // Polls only while this screen is in front.
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = async () => {
        await load();
        if (alive) timer = setTimeout(() => void tick(), POLL_MS);
      };
      void tick();
      return () => {
        alive = false;
        if (timer) clearTimeout(timer);
      };
    }, [load]),
  );

  const dismiss = useCallback(
    async (id: string) => {
      await maglevEngine.videoWorkDismiss(id);
      await load();
    },
    [load],
  );

  const cancel = useCallback(
    async (id: string) => {
      await maglevEngine.videoWorkCancel(id);
      await load();
    },
    [load],
  );

  const withBusy = useCallback(async (id: string, run: () => Promise<void>) => {
    setBusyQueues((b) => ({ ...b, [id]: true }));
    try {
      await run();
    } finally {
      setBusyQueues((b) => ({ ...b, [id]: false }));
    }
  }, []);

  const tryWithAccount = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        const res = await maglevEngine.videoQueueRetryWithAccount(id);
        setRetryRefused((r) => ({ ...r, [id]: !res.ok }));
        await load();
      }),
    [load, withBusy],
  );

  // The list stays as it is; the entries left read without your account unless the site is listed.
  const stopAccount = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        await maglevEngine.videoQueueStopAccount(id);
        await load();
      }),
    [load, withBusy],
  );

  const undoBatch = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        await maglevEngine.linkQueueUndo(id);
        await load();
      }),
    [load, withBusy],
  );

  const stopBatch = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        await maglevEngine.videoQueueStop(id);
        await load();
      }),
    [load, withBusy],
  );

  const openQueue = (id: string) => router.push({ pathname: '/choose-videos', params: { queue: id } });

  const jobAction = (j: VideoJob): { label: string; onPress: () => void } | null => {
    switch (j.action) {
      case 'open_browser':
        return { label: quickShareCopy.video.openInBrowser, onPress: () => openBrowser(router, { url: j.url }) };
      case 'open':
        return { label: C.openJob, onPress: () => router.push({ pathname: '/download-options', params: { url: j.url } }) };
      case 'try_again':
        return { label: C.tryAgain, onPress: () => router.push({ pathname: '/add-download', params: { url: j.url } }) };
      case 'free_space':
        return { label: 'Free up space', onPress: () => router.push('/free-space') };
      case 'update':
        return { label: 'Update', onPress: () => router.push('/settings/updates') };
      case 'choose_videos':
        return { label: C.title, onPress: () => router.push({ pathname: '/choose-videos', params: { url: j.url } }) };
      case 'storage':
        return { label: quickShareCopy.video.openStorage, onPress: () => router.push('/settings/storage') };
      default:
        // Show: the line itself is the answer, and Dismiss sits beside it.
        return null;
    }
  };

  if (queues.length === 0 && jobs.length === 0) return null;
  // Many result cards must never push the list off the screen: past this height they scroll inside their own area.
  return (
    <ScrollView style={{ maxHeight: Math.round(height * MAX_HEIGHT_SHARE), flexGrow: 0 }} contentContainerStyle={styles.wrap} nestedScrollEnabled>
      {queues.map((q, at) => {
        const busy = !!busyQueues[q.id];
        if (q.batch) {
          const live = q.state === 'running' || q.state === 'waitingNetwork';
          const undoing = q.state === 'undoing';
          const canUndo = batchCanUndo(q, Date.now());
          const actions = (
            <View style={styles.actions}>
              {live ? <Button label={C.stopAdding} variant="secondary" disabled={busy} onPress={() => void stopBatch(q.id)} /> : null}
              {canUndo ? <Button label={BC.undo} variant="secondary" disabled={busy} onPress={() => void undoBatch(q.id)} /> : null}
            </View>
          );
          if (live || undoing) {
            const turn = q.state === 'running' && batchDone(q) === 0 && queues.slice(0, at).some((o) => o.state === 'running');
            const line = undoing ? BC.line.removing : q.state === 'waitingNetwork' ? BC.line.waitingWifi : turn ? BC.line.waitingTurn : undefined;
            return (
              <Banner
                key={q.id}
                tone="info"
                title={BC.line.adding(batchDone(q), q.total)}
                body={line}
                actionLabel={C.showDetails}
                onAction={() => openQueue(q.id)}
                extraAction={live || canUndo ? actions : undefined}
              />
            );
          }
          const c = q.counts;
          const failed = (c?.failed ?? 0) + (c?.timeout ?? 0);
          const sites = Object.keys(q.stoppedSites ?? {});
          const body = sites.map((site) => BC.siteStopped(site)).join('\n');
          return (
            <Banner
              key={q.id}
              tone={q.state === 'undone' || (failed === 0 && q.state === 'done') ? 'success' : 'warning'}
              title={q.state === 'undone' ? BC.summaryUndone : BC.summary(c?.added ?? 0, q.total, failed)}
              body={body || undefined}
              actionLabel={q.state === 'undone' ? undefined : C.showDetails}
              onAction={q.state === 'undone' ? undefined : () => openQueue(q.id)}
              // No Dismiss while Undo is offered: the notice's Undo needs the saved batch to find what it added.
              onDismiss={canUndo ? undefined : () => void dismiss(q.id)}
              extraAction={canUndo ? actions : undefined}
            />
          );
        }
        if (q.state === 'running') {
          return (
            <Banner
              key={q.id}
              tone="info"
              title={C.adding(Math.min(q.done + 1, q.total), q.total)}
              body={q.title}
              actionLabel={C.openJob}
              onAction={() => openQueue(q.id)}
              extraAction={
                q.usesAccount ? <Button label={signInCopy.queueStopAccount} variant="secondary" disabled={busy} onPress={() => void stopAccount(q.id)} /> : undefined
              }
            />
          );
        }
        const added = addedCount(q.entries);
        const title =
          q.state === 'full'
            ? C.summary.full(added, q.total)
            : q.state === 'stopped'
              ? C.summary.stopped(added, q.total)
              : C.summary.done(added, q.total, retryableEntries(q.entries, q.state).length);
        const need = needAccountCount(q);
        const lines = [
          q.title,
          need > 0 ? signInCopy.queueNeedAccount(need) : null,
          listStoppedLine(q),
          retryRefused[q.id] ? signInCopy.queueRetryFailed : null,
        ].filter((l): l is string => !!l);
        return (
          <Banner
            key={q.id}
            tone={q.state === 'done' && added === q.total ? 'success' : 'warning'}
            title={title}
            body={lines.join('\n')}
            actionLabel={C.showDetails}
            onAction={() => openQueue(q.id)}
            onDismiss={() => void dismiss(q.id)}
            extraAction={
              canTryWithAccount(q) ? <Button label={signInCopy.queueTryWithAccount} variant="secondary" disabled={busy} onPress={() => void tryWithAccount(q.id)} /> : undefined
            }
          />
        );
      })}
      {jobs.map((j) => {
        const action = j.state === 'failed' ? jobAction(j) : null;
        if (j.state !== 'failed') {
          // A share that started at once has no card to take it back once its bar is gone: Cancel stops it here.
          return (
            <Banner
              key={j.id}
              tone="info"
              title={j.state === 'reading' ? C.jobReading : j.state === 'adding' ? C.jobAdding : C.jobWaiting}
              body={j.title || j.url}
              actionLabel={C.cancelJob}
              onAction={() => void cancel(j.id)}
            />
          );
        }
        // A sign-in code names the problem in the title and the video under it; Open lands on Download options.
        if (isSignInCode(j.code)) {
          const key = j.code === 'SIGN_IN_MISSING' && j.source === 'file' ? 'SIGN_IN_MISSING_FILE' : (j.code as string);
          const titles = quickShareCopy.video.errorTitles as Record<string, string | undefined>;
          return (
            <Banner
              key={j.id}
              tone="warning"
              title={titles[key] ?? C.jobFailedTitle}
              body={j.title ? `\u201C${j.title}\u201D` : j.url}
              actionLabel={action?.label}
              onAction={action?.onPress}
              onDismiss={() => void dismiss(j.id)}
            />
          );
        }
        // The headline always says what happened; the video's own title sits under it in quotes, so a title that
        // reads like an alert ("Please don't buy a new phone !!") is never mistaken for one from Maglev or the phone.
        // A download folder the engine can't write to is not the video's fault: say what to fix instead.
        const storage = j.action === 'storage';
        const reason = storage ? quickShareCopy.video.storageBody : videoSiteErrorMessage(j.code ?? undefined, j);
        return (
          <Banner
            key={j.id}
            tone="danger"
            title={storage ? quickShareCopy.video.storageTitle : C.jobFailedTitle}
            body={j.title ? `\u201C${j.title}\u201D\n${reason}` : reason}
            actionLabel={action?.label}
            onAction={action?.onPress}
            onDismiss={() => void dismiss(j.id)}
          />
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
