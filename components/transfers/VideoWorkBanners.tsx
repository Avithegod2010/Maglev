import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { maglevEngine, type VideoJob, type VideoQueue } from 'maglev-engine';
import { spacing } from '../../constants/theme';
import { PLAYLIST_COPY as C, quickShareCopy } from '../../constants/copy';
import { Banner } from '../ui';
import { addedCount, retryableEntries } from '../../utils/videoPlaylist';
import { videoSiteErrorMessage } from '../../utils/videoSites';
import { openBrowser } from '../../utils/browser/openBrowser';

const POLL_MS = 4000;

/**
 * One line for each playlist queue and failed background video that has not been dismissed. The lists come from the
 * native side, so on a build without it (an error from the bridge) nothing shows.
 */
export function VideoWorkBanners() {
  const router = useRouter();
  const [queues, setQueues] = useState<VideoQueue[]>([]);
  const [jobs, setJobs] = useState<VideoJob[]>([]);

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

  const openQueue = (id: string) => router.push({ pathname: '/choose-videos', params: { queue: id } });

  const jobAction = (j: VideoJob): { label: string; onPress: () => void } | null => {
    switch (j.action) {
      case 'open_browser':
        return { label: quickShareCopy.video.openInBrowser, onPress: () => openBrowser(router, { url: j.url }) };
      case 'try_again':
        return { label: C.tryAgain, onPress: () => router.push({ pathname: '/add-download', params: { url: j.url } }) };
      case 'free_space':
        return { label: 'Free up space', onPress: () => router.push('/free-space') };
      case 'update':
        return { label: 'Update', onPress: () => router.push('/settings/updates') };
      case 'choose_videos':
        return { label: C.title, onPress: () => router.push({ pathname: '/choose-videos', params: { url: j.url } }) };
      default:
        return null;
    }
  };

  if (queues.length === 0 && jobs.length === 0) return null;
  return (
    <View style={styles.wrap}>
      {queues.map((q) => {
        if (q.state === 'running') {
          return (
            <Banner
              key={q.id}
              tone="info"
              title={C.adding(Math.min(q.done + 1, q.total), q.total)}
              body={q.title}
              actionLabel={C.openJob}
              onAction={() => openQueue(q.id)}
            />
          );
        }
        const added = addedCount(q.entries);
        const title =
          q.state === 'full'
            ? C.summary.full(added, q.total)
            : q.state === 'stopped'
              ? C.summary.stopped(added, q.total)
              : C.summary.done(added, q.total, retryableEntries(q.entries).length);
        return (
          <Banner
            key={q.id}
            tone={q.state === 'done' && added === q.total ? 'success' : 'warning'}
            title={title}
            body={q.title}
            actionLabel={C.showDetails}
            onAction={() => openQueue(q.id)}
            onDismiss={() => void dismiss(q.id)}
          />
        );
      })}
      {jobs.map((j) => {
        const action = j.state === 'failed' ? jobAction(j) : null;
        if (j.state !== 'failed') {
          return <Banner key={j.id} tone="info" title={j.state === 'reading' ? C.jobReading : j.state === 'adding' ? C.jobAdding : C.jobWaiting} body={j.title || j.url} />;
        }
        return (
          <Banner
            key={j.id}
            tone="danger"
            title={j.title || C.jobFailedTitle}
            body={videoSiteErrorMessage(j.code ?? undefined, j.message)}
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
