import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { maglevEngine, type VideoJob, type VideoQueue } from 'maglev-engine';
import { spacing } from '../../constants/theme';
import { PLAYLIST_COPY as C, quickShareCopy, signInCopy } from '../../constants/copy';
import { Banner, Button } from '../ui';
import { addedCount, canTryWithAccount, needAccountCount, retryableEntries } from '../../utils/videoPlaylist';
import { videoSiteErrorMessage } from '../../utils/videoSites';
import { isSignInCode } from '../../utils/signIn';
import { openBrowser } from '../../utils/browser/openBrowser';

const POLL_MS = 4000;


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
  const [queues, setQueues] = useState<VideoQueue[]>([]);
  const [jobs, setJobs] = useState<VideoJob[]>([]);
  // Queue ids whose retry the engine refused, and the ones with a call in flight (one tap at a time).
  const [retryRefused, setRetryRefused] = useState<Record<string, boolean>>({});
  const [busyQueues, setBusyQueues] = useState<Record<string, boolean>>({});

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
  return (
    <View style={styles.wrap}>
      {queues.map((q) => {
        const busy = !!busyQueues[q.id];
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
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: spacing.sm },
});
