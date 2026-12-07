/**
 * Stats runtime: opens the database once, feeds engine snapshots to the recorder,
 * and offers the store to the Stats screen and to backup. Never throws into callers.
 */
import type { DownloadSnapshot, Snapshot } from '../../modules/maglev-engine/src/MaglevEngine.types.ts';
import { openStatsDb } from './db.ts';
import { getStatsPrefs } from './prefs.ts';
import { createRecorder, type LiveCounts } from './recorder.ts';
import { originTags } from './sourceStore.ts';
import { attachBlockerStore } from './blocker.ts';
import { rememberSnapshots } from './derive.ts';
import { createStatsStore, type StatsStore } from './store.ts';

let storePromise: Promise<StatsStore> | null = null;
let recorder: ReturnType<typeof createRecorder> | null = null;
let lastDownloads: DownloadSnapshot[] | null = null;
const removedIds = new Set<string>();
/** True once a stale baseline was cleared while Stats are off, so the check runs once. */
let offCleared = false;
const liveListeners = new Set<() => void>();

/** Call when the engine confirms the user removed these items: an unfinished one counts as cancelled. */
export function noteRemoved(ids: readonly string[]): void {
  for (const id of ids) removedIds.add(id);
}

const noLive: LiveCounts = { days: {}, running: false };

/** What the recorder has counted but not written yet (today's bytes and seconds), so the Stats screen can move while a download runs. */
export function getLiveCounts(): LiveCounts {
  return recorder ? recorder.getLive() : noLive;
}

/** Calls `l` after every snapshot the recorder handles. Returns the unsubscribe. */
export function subscribeLive(l: () => void): () => void {
  liveListeners.add(l);
  return () => {
    liveListeners.delete(l);
  };
}

/** The store, opened (and migrated) on first use. A failed open is retried on the next call. */
export function getStatsStore(): Promise<StatsStore> {
  if (!storePromise) {
    storePromise = openStatsDb()
      .then(async (db) => {
        const store = createStatsStore(db, getStatsPrefs);
        attachBlockerStore(store);
        void store.foldOld(Date.now()).catch(() => {});
        return store;
      })
      .catch((e) => {
        storePromise = null;
        throw e;
      });
  }
  return storePromise;
}

/**
 * Call with every engine telemetry or list result. `downloads` undefined means "same as last time"; until a downloads list has
 * been seen nothing is recorded, so a torrent-only event can never make every link download look cancelled.
 */
export async function recordSnapshot(torrents: readonly Snapshot[], downloads?: readonly DownloadSnapshot[]): Promise<void> {
  try {
    if (downloads) lastDownloads = [...downloads];
    if (!lastDownloads) return;
    rememberSnapshots(torrents, lastDownloads);
    if (!getStatsPrefs().keepStats && !recorder) {
      if (!offCleared) {
        const store = await getStatsStore();
        if ((await store.getBaseline()) !== null) await store.setBaseline(null);
        offCleared = true;
      }
      return;
    }
    if (!recorder) {
      const store = await getStatsStore();
      recorder = createRecorder({
        store,
        prefs: getStatsPrefs,
        origin: (kind, id, urlDisplay) => originTags.lookup(kind, id, urlDisplay),
        now: () => Date.now(),
        removed: removedIds,
      });
      recorder.subscribeLive(() => liveListeners.forEach((l) => l()));
    }
    await recorder.onSnapshot(torrents, lastDownloads);
  } catch {
    // Stats never break the transfer list.
  }
}
