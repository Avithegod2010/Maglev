import { useCallback, useMemo } from 'react';
import { useRouter } from 'expo-router';
import { maglevEngine, type DebridService, type EngineResult } from 'maglev-engine';
import { useEngineActions } from '../../context/EngineContext';
import { debridDetailCopy, debridFailText, type DebridRowActionKind } from '../../utils/debridCopy';
import { openFailureText, SHARE_FAILED_TEXT, OPEN_FOLDER_FAILED_TEXT } from '../../utils/downloadCopy';
import type { DebridRow } from '../transfers/model';

export interface DebridActions {
  /** Runs one of a row's actions. Remove is the screen's own step (it asks first), so it is not here. */
  run: (row: DebridRow, kind: DebridRowActionKind) => Promise<boolean>;
  /** Pauses or resumes every unfinished link download of the job. The service itself is never paused. */
  setPaused: (row: DebridRow, paused: boolean) => Promise<boolean>;
  /**
   * Removes the row. A job that is still going is cancelled (Maglev takes its own copy off the service and drops the
   * unfinished files); one that is over just leaves the list. Finished files stay on the phone unless `deleteFiles`.
   */
  remove: (row: DebridRow, deleteFiles: boolean) => Promise<boolean>;
  /** "Clear finished": finished jobs leave the list, their files stay. */
  clearFinished: (rows: readonly DebridRow[]) => Promise<void>;
  /** Copies nothing itself: answers the magnet link of a job, or null. */
  magnet: (jobId: string) => Promise<string | null>;
  openJob: (id: string) => void;
}

/** The handlers behind a debrid row, shared by the Transfers list and the detail screen. */
export function useDebridActions(): DebridActions {
  const router = useRouter();
  const { showNotice, pauseDownload, resumeDownload, removeDownload } = useEngineActions();

  const fail = useCallback(
    (res: EngineResult<unknown>, service: DebridService) => {
      if (!res.ok) showNotice({ message: debridFailText(res.code, service) });
      return res.ok;
    },
    [showNotice],
  );

  const setPaused = useCallback(
    async (row: DebridRow, paused: boolean) => {
      const open = row.children.filter((d) => d.state !== 'finished');
      // A job still on the service has no file to pause: nothing happened, so no "Paused" notice.
      if (open.length === 0) return false;
      const results = await Promise.all(open.map((d) => (paused ? pauseDownload(d.id) : resumeDownload(d.id)).catch(() => false)));
      return results.every(Boolean);
    },
    [pauseDownload, resumeDownload],
  );

  const openFiles = useCallback(
    async (row: DebridRow, share: boolean) => {
      const done = row.children.filter((d) => d.state === 'finished' && !d.fileMissing);
      if (done.length === 0) return false;
      // One file opens or shares itself; several open their folder.
      const res =
        done.length === 1
          ? share
            ? await maglevEngine.shareDownload(done[0].id)
            : await maglevEngine.openDownload(done[0].id)
          : await maglevEngine.openDownloadFolder(done[0].id);
      if (!res.ok) {
        showNotice({ message: done.length > 1 ? OPEN_FOLDER_FAILED_TEXT : share ? SHARE_FAILED_TEXT : openFailureText(res.code) });
      }
      return res.ok;
    },
    [showNotice],
  );

  const run = useCallback(
    async (row: DebridRow, kind: DebridRowActionKind) => {
      const id = row.job.id;
      switch (kind) {
        case 'fetch':
          return fail(await maglevEngine.debridJobAction(id, 'fetch'), row.job.service);
        case 'retry':
          return fail(await maglevEngine.debridJobAction(id, 'retry'), row.job.service);
        case 'resend':
          return fail(await maglevEngine.debridJobAction(id, 'resend'), row.job.service);
        case 'maglev': {
          const res = await maglevEngine.debridToTorrent(id);
          if (fail(res, row.job.service)) showNotice({ message: debridDetailCopy.handedToMaglev });
          return res.ok;
        }
        case 'downloadAll':
          return fail(await maglevEngine.debridChooseFiles(id, 'all'), row.job.service);
        case 'chooseFiles':
          router.push({ pathname: '/debrid/[id]', params: { id } });
          return true;
        case 'signIn':
        case 'disconnect':
          router.push('/settings/debrid');
          return true;
        case 'pause':
          return setPaused(row, true);
        case 'resume':
          return setPaused(row, false);
        case 'open':
        case 'openFolder':
          return openFiles(row, false);
        case 'share':
          return openFiles(row, true);
        case 'remove':
          return false;
      }
    },
    [fail, router, setPaused, openFiles, showNotice],
  );

  const remove = useCallback(
    async (row: DebridRow, deleteFiles: boolean) => {
      const over = row.job.phase === 'done';
      const drop = () =>
        Promise.all(row.children.filter((d) => over || d.state === 'finished').map((d) => removeDownload(d.id, deleteFiles).catch(() => false)));
      // A job that is over loses its files from the list first, then the job: if the app dies in between, a job with no
      // files is left, never files tied to a job that is gone. (The engine also unties any it finds.)
      if (over) await drop();
      const res = await maglevEngine.debridJobAction(row.job.id, over ? 'forget' : 'cancel');
      if (!fail(res, row.job.service)) return false;
      // Cancel already drops the unfinished files. Finished ones are ordinary downloads again once the row is gone, so
      // they leave the list here too (keeping their files unless asked).
      if (!over) await drop();
      return true;
    },
    [fail, removeDownload],
  );

  const clearFinished = useCallback(
    async (rows: readonly DebridRow[]) => {
      await Promise.all(rows.map((r) => remove(r, false)));
    },
    [remove],
  );

  const magnet = useCallback(async (jobId: string) => {
    const res = await maglevEngine.debridJobAction(jobId, 'magnet');
    return res.ok && res.magnet ? res.magnet : null;
  }, []);

  const openJob = useCallback((id: string) => router.push({ pathname: '/debrid/[id]', params: { id } }), [router]);

  return useMemo(() => ({ run, setPaused, remove, clearFinished, magnet, openJob }), [run, setPaused, remove, clearFinished, magnet, openJob]);
}
