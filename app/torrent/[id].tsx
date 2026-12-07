import React, { useCallback, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { FlatList, Linking, Share, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { maglevEngine, type DetailFile, type FilePriority, type TorrentLimits } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useEngineActions, useTapView } from '../../context/EngineContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { formatProgressPercent, formatSpeed } from '../../constants/format';
import { haptic } from '../../constants/haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PixelIcon } from '../../components/PixelIcon';
import { SubtitleSheet } from '../../components/subtitles/SubtitleSheet';
import { MultiSubtitleSheet } from '../../components/subtitles/MultiSubtitleSheet';
import { SubtitlesRow } from '../../components/subtitles/SubtitlesRow';
import { torrentRowFacts, type SheetStart } from '../../components/subtitles/rowModel';
import { askSubtitles, getRequests } from '../../utils/subtitles/requests';
import { buildAsk } from '../../utils/addedTray';
import { pickMainFile } from '../../utils/mainFile';
import { useSubtitleAvailability } from '../../components/subtitles/useSubtitleEntry';
import { fileEntryMode, torrentEntryMode, torrentTarget, type SubtitleTarget } from '../../components/subtitles/flow';
import { OPEN_FOLDER_FAILED_TEXT } from '../../utils/downloadCopy';
import { friendlyPath } from '../../components/settings/SettingsParts';
import { Banner, Button, Dialog, EmptyBlock, IconButton, ListRow, LongName, PressableScale, ProgressBar, Screen, SegmentedControl, TextField } from '../../components/ui';
import { SpeedChart } from '../../components/SpeedChart';
import { PiecesMatrix } from '../../components/PiecesMatrix';
import { StateBadge } from '../../components/detail/StateBadge';
import { TorrentStats } from '../../components/detail/TorrentStats';
import { CompactLine } from '../../components/detail/CompactLine';
import { TimeRows } from '../../components/detail/TimeRows';
import { ProgressCard } from '../../components/detail/ProgressCard';
import { useSettings } from '../../context/SettingsContext';
import { PeerRow, TrackerRow } from '../../components/detail/rows';
import { DoneActions, OpenFolderButton } from '../../components/detail/DoneActions';
import { DeleteSheet, FileActionsSheet, RemoveFilesSheet, SavedTorrentSheet } from '../../components/detail/sheets';
import { AddTrackerSheet, RemoveTrackerSheet } from '../../components/detail/TrackerSheets';
import { REMOVE_FILES_INITIAL, buildRemoveRequest, removeFilesStep } from '../../components/detail/removeFilesMachine';
import { TRACKER_EDIT_INITIAL, trackerEditStep } from '../../components/detail/trackerEditMachine';
import {
  FILE_HEALTH_INITIAL,
  fileHealthBanner,
  fileHealthStep,
  folderChoiceDialog,
  healthBannerFor,
  stuckMagnetBanner,
  STUCK_MAGNET_SECS,
  type BannerButtonId,
  type HealthBanner,
} from '../../components/detail/fileHealthMachine';
import { addedFrom } from '../../utils/search/addedFrom';
import { ExistingFilesSheet } from '../../components/detail/ExistingFilesSheet';
import { CheckingFiles } from '../../components/detail/CheckingFiles';
import { cantUseSheet, checkingPage, differSheet, fileLeaf, filesHereSheet, type SheetButtonId } from '../../components/detail/existingFiles';
import { FileListRow } from '../../components/detail/FileListRow';
import { ArrivalSlide, useArrival } from '../../components/ui/ArrivalSlide';
import { PrioritySheet } from '../../components/detail/PrioritySheet';
import { canResumeAnyway, isHeldByFiles, resumeAnywayLabel, torrentBoosting, torrentSituation } from '../../components/transfers/model';
import { useFlowClock } from '../../components/transfers/useStatusOpts';
import { WhyStuck } from '../../components/detail/WhyStuck';
import { reasonsForItem } from '../../utils/blocks/reasons';
import { WhyHeld } from '../../components/transfers/WhyHeld';
import { useLiveBlockContext } from '../../utils/blocks/useActiveBlocks';
import { WIFI_ANYWAY_NOTE, torrentResolvingWhy, torrentWhy } from '../../utils/downloadCopy';
import { useFollowToggle } from '../../utils/useFollowToggle';
import { FixProblemsSheet, TorrentMoreSheet } from '../../components/detail/TorrentMoreSheet';
import { afterSheetCloses } from '../../components/browser/FloatingSheet';
import { dismissClip } from '../../utils/prefs/clipboard';
import { SpeedLimitSheet } from '../../components/detail/SpeedLimitSheet';
import { MoveSheet } from '../../components/detail/MoveSheet';
import { useTorrentDetail } from '../../components/detail/useTorrentDetail';
import { buildMagnet, clockTime, isStreamable, limitText, moveFailure } from '../../components/detail/torrentLabels';
import { actionsFor, type ErrorAction } from '../../components/detail/errorActions';
import { addTorrentFilterCopy, banners, empty, existingFilesCopy, notices, playCopy, sortByTypeCopy } from '../../constants/copy';
import { deselectVisibleFiles, filterTorrentFiles, selectVisibleFiles, visibleSelectionFlags } from '../../components/add/fileFilter';
import { friendlySavePath, rootFolderLeaf } from '../../utils/sortDestination';
import { pickPlayFile, playVisible } from '../../components/detail/play';
import { playFile } from '../../components/detail/playActions';

type Tab = 'files' | 'peers' | 'trackers' | 'pieces';

/** The Remove files and File health machines say success or warning; both warnings are failures. */
const EFFECT_HAPTIC = { success: 'done', warning: 'fail' } as const;

/**
 * Runs a pure machine (remove files, tracker edit). The reducer holds the state for rendering. `send` steps the machine on a ref
 * so its effects can run at once, then hands them to `run`, which may call `send` again with an engine result.
 */
function useMachine<S, E, F>(
  step: (state: S, event: E) => { state: S; effects: F[] },
  initial: S,
  run: (effects: F[], send: (event: E) => void) => void,
): [S, (event: E) => void] {
  const [state, dispatch] = useReducer((s: S, e: E) => step(s, e).state, initial);
  const stateRef = useRef(initial);
  const runRef = useRef(run);
  runRef.current = run;
  const send = useCallback(
    (event: E) => {
      const next = step(stateRef.current, event);
      stateRef.current = next.state;
      dispatch(event);
      runRef.current(next.effects, send);
    },
    [step],
  );
  return [state, send];
}

/** How long after a failed Resume on this screen a Needs your choice state still counts as its answer (two polls). */
const RESUME_INVITES_CHOICE_MS = 5000;

const TABS = [
  { value: 'files', label: 'Files' },
  { value: 'peers', label: 'Peers' },
  { value: 'trackers', label: 'Trackers' },
  { value: 'pieces', label: 'Pieces' },
] as const;

interface Notice {
  tone: 'info' | 'danger';
  text: string;
}

export default function TorrentDetailScreen() {
  const { colors } = useTheme();
  const { settings } = useSettings();
  // Compact or Detailed, from Settings > Appearance > Download page.
  const compact = settings.appearance.telemetryDensity === 'COMPACT';
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { pauseTorrent, resumeTorrent, deleteTorrent } = useEngineActions();

  const [tab, setTab] = useState<Tab>('files');
  const { detail, pieces, status, error, tick, retry } = useTorrentDetail(id, tab === 'pieces');

  const [moreOpen, setMoreOpen] = useState(false);
  const [fixOpen, setFixOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [fileSheet, setFileSheet] = useState<DetailFile | null>(null);
  const subtitleAvail = useSubtitleAvailability();
  const [subtitleTarget, setSubtitleTarget] = useState<SubtitleTarget | null>(null);
  const [subtitleStart, setSubtitleStart] = useState<SheetStart>('results');
  const [subtitlesAll, setSubtitlesAll] = useState(false);
  // The single sheet was opened from an episode row, so closing it brings the list back.
  const [backToAll, setBackToAll] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState<Record<number, FilePriority>>({});
  const [prioTarget, setPrioTarget] = useState<number[] | null>(null);
  const [prioError, setPrioError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<number> | null>(null);
  const [fileQuery, setFileQuery] = useState('');
  const deferredFileQuery = useDeferredValue(fileQuery);
  const [limitOpen, setLimitOpen] = useState(false);
  const [limitPending, setLimitPending] = useState<TorrentLimits | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveBusy, setMoveBusy] = useState(false);
  // Continue is on its way: the folder check, the picker, and the start of the copy.
  const [takeBusy, setTakeBusy] = useState(false);
  const [moveError, setMoveError] = useState<{ text: string; pickAgain: boolean } | null>(null);
  /** Trackers removed a moment ago, hidden until the next detail read stops listing them. */
  const [hiddenTrackers, setHiddenTrackers] = useState<string[]>([]);
  const [savedTorrent, setSavedTorrent] = useState<{ path: string; name: string; folder: string } | null>(null);
  const [resumesAt, setResumesAt] = useState<string | null>(null);
  const [retryUntil, setRetryUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const insets = useSafeAreaInsets();
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((n: Notice) => {
    setNotice(n);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 3500);
  }, []);
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  // Remove files. The machine decides; this runs its effects.
  const [removeState, sendRemove] = useMachine(removeFilesStep, REMOVE_FILES_INITIAL, (effects, send) => {
    for (const e of effects) {
      switch (e.type) {
        case 'notice':
          showNotice({ tone: e.tone, text: e.text });
          break;
        case 'haptic':
          haptic(EFFECT_HAPTIC[e.style]);
          break;
        case 'clearSelection':
          setSelection(null);
          break;
        case 'call':
          if (!id) {
            send({ type: 'RESULT_ERR', code: 'NOT_FOUND', message: '' });
            break;
          }
          maglevEngine
            .removeFiles(id, e.indices)
            .then((res) => {
              if (res.ok) {
                send({ type: 'RESULT_OK', freedBytes: res.freedBytes });
                send({ type: 'NOTICE_SHOWN' });
              } else {
                send({ type: 'RESULT_ERR', code: res.code, message: res.debugMessage });
              }
            })
            .catch(() => send({ type: 'RESULT_ERR', code: 'UNKNOWN', message: '' }));
          break;
        default:
          // openSheet and closeSheet need no work: the sheets' visibility is read from the state.
          break;
      }
    }
  });

  // Tracker edit. The machine decides; this runs its effects.
  const [trk, sendTrk] = useMachine(trackerEditStep, TRACKER_EDIT_INITIAL, (effects, send) => {
    for (const e of effects) {
      switch (e.type) {
        case 'notice':
          showNotice({ tone: e.tone, text: e.text });
          break;
        case 'call':
          if (!id) {
            send({ type: 'ERR', message: 'Torrent not found.' });
            break;
          }
          if (e.fn === 'addTrackers') {
            maglevEngine
              .addTrackers(id, e.urls)
              .then((res) => {
                if (res.ok) send({ type: 'OK', addedCount: res.added });
                else send({ type: 'ERR', message: res.debugMessage || "Couldn't add the trackers." });
              })
              .catch(() => send({ type: 'ERR', message: "Couldn't add the trackers. Try again." }));
          } else {
            const url = e.url;
            maglevEngine
              .removeTracker(id, url)
              .then((res) => {
                if (res.ok) {
                  setHiddenTrackers((h) => [...h, url]);
                  send({ type: 'OK' });
                } else {
                  send({ type: 'ERR', message: res.debugMessage || "Couldn't remove the tracker." });
                }
              })
              .catch(() => send({ type: 'ERR', message: "Couldn't remove the tracker." }));
          }
          break;
        default:
          // openSheet, closeSheet and show need no work: the sheets read their state from the machine.
          break;
      }
    }
  });

  // Files changed outside Maglev. The machine decides; this runs its effects.
  const [fh, sendFh] = useMachine(fileHealthStep, FILE_HEALTH_INITIAL, (effects, send) => {
    for (const e of effects) {
      switch (e.type) {
        case 'haptic':
          haptic(EFFECT_HAPTIC[e.style]);
          break;
        case 'pickFolder':
          // Pick a folder opens the picker at the torrent's own folder, so the person starts from where its files are.
          maglevEngine
            .pickFolder(detail?.snapshot.outputFolder ?? null)
            .then((picked) => send('cancelled' in picked ? { type: 'FOLDER_CANCELLED' } : { type: 'FOLDER_PICKED', dir: picked.uri }))
            .catch(() => send({ type: 'PICK_FAILED' }));
          break;
        case 'call':
          if (!id) {
            send({ type: 'RESULT_ERR', code: 'NOT_FOUND', message: '' });
            break;
          }
          maglevEngine
            .resolveFiles(id, e.action, e.indices, e.dir)
            .then((res) => send(res.ok ? { type: 'RESULT_OK' } : { type: 'RESULT_ERR', code: res.code, message: res.debugMessage }))
            .catch(() => send({ type: 'RESULT_ERR', code: 'UNKNOWN', message: '' }));
          break;
      }
    }
  });
  const [missingIdx, setMissingIdx] = useState<number[]>([]);
  const healthTag = detail?.snapshot.health ?? null;
  // Read which files are missing whenever the tag is set, and again on every poll while it is.
  useEffect(() => {
    if (!id) return;
    if (healthTag !== 'files_missing' && healthTag !== 'files_changed') {
      setMissingIdx((m) => (m.length ? [] : m));
      sendFh({ type: 'SYNC', health: healthTag, missing: [] });
      return;
    }
    let alive = true;
    maglevEngine
      .fileHealth(id)
      .then((res) => {
        if (!alive) return;
        const missing = res.ok ? res.files.filter((f) => f.state === 'missing').map((f) => f.index) : [];
        setMissingIdx(missing);
        sendFh({ type: 'SYNC', health: healthTag, missing });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, healthTag, tick, sendFh]);
  const missingSet = useMemo(() => new Set(missingIdx), [missingIdx]);

  // Needs your choice. The dialog opens only for something you did on this screen: opening a torrent that already needs a
  // choice (also after adding it, or from its Choose folder button), or a Resume here that found its files gone. A check
  // that finds a problem while you only look at the page (the file scan) changes the banner and the row, never opens it.
  // It comes back after a picker you backed out of or a folder that was refused, and closes on Cancel or once the choice
  // went through.
  const [choiceOpen, setChoiceOpen] = useState(false);
  const choiceAtOpen = useRef<boolean | null>(null);
  const checkInvite = useRef(false);
  const resumeTriedAt = useRef(0);
  useEffect(() => {
    if (choiceAtOpen.current === null && detail) {
      const h = detail.snapshot.health;
      // A torrent opened while it checks files that were already there is mid-add: the question that check may raise
      // is the answer to what the person just did, so it opens the sheet too.
      const checking = (detail.snapshot.checkingFiles?.length ?? 0) > 0;
      choiceAtOpen.current = h === 'files_missing' || h === 'files_foreign' || h === 'files_mismatch' || checking;
      checkInvite.current = checking;
    } else if (checkInvite.current && detail && (detail.snapshot.checkingFiles?.length ?? 0) === 0) {
      // The check ended. Without a question the invitation ends with it, so a later problem doesn't pop a sheet.
      checkInvite.current = false;
      if (detail.snapshot.health !== 'files_mismatch') choiceAtOpen.current = false;
    }
  }, [detail]);
  useEffect(() => {
    if (fh.kind === 'missing' || fh.kind === 'foreign' || fh.kind === 'mismatch') {
      const invited = choiceAtOpen.current === true || Date.now() - resumeTriedAt.current < RESUME_INVITES_CHOICE_MS;
      if (invited) {
        choiceAtOpen.current = false;
        resumeTriedAt.current = 0;
        setChoiceOpen(true);
      }
    } else if (fh.kind === 'idle' || fh.kind === 'changed' || fh.kind === 'kept') {
      setChoiceOpen(false);
    }
  }, [fh.kind]);

  // Tick once a second while the "Find more peers" cool-down is showing (in the menu, or on "Ask trackers again").
  useEffect(() => {
    if (retryUntil <= Date.now()) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [retryUntil]);
  const retryInSecs = Math.max(0, Math.ceil((retryUntil - now) / 1000));

  // Drop optimistic priorities once the engine reports the same value.
  useEffect(() => {
    if (!detail) return;
    setPending((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const next = { ...prev };
      for (const f of detail.files) if (f.index in next && next[f.index] === f.priority) delete next[f.index];
      return Object.keys(next).length === keys.length ? prev : next;
    });
  }, [detail]);

  const snap = detail?.snapshot ?? null;
  // Show in notifications only makes sense for a torrent that is still on its way.
  // One per download gives every download its own notification, so the switch has nothing to do there.
  const canFollow = settings.notifications.downloads !== 'each' && snap != null && !snap.finished && snap.state !== 'SEEDING' && snap.state !== 'COMPLETED' && snap.state !== 'ERROR';
  const [followed, setFollowed] = useFollowToggle(snap ? `t:${snap.id}` : null, moreOpen && canFollow);
  // Pause/Resume follows the list row, which shows a tap at once. The polled snapshot can be up to a
  // second behind, and a quick second tap on a stale button would send the same action again.
  const tapView = useTapView(id);
  const btn = tapView ?? snap;
  const btnRunning =
    tapView?.pendingAction === 'resume' || btn?.state === 'DOWNLOADING' || btn?.state === 'SEEDING' || btn?.state === 'QUEUED';
  const blockCtx = useLiveBlockContext();
  // Forget a hidden tracker once the engine no longer lists it.
  useEffect(() => {
    if (!detail) return;
    setHiddenTrackers((prev) => {
      const next = prev.filter((u) => detail.trackers.some((t) => t.url === u));
      return next.length === prev.length ? prev : next;
    });
  }, [detail]);
  const trackers = useMemo(
    () => (detail ? detail.trackers.filter((t) => !hiddenTrackers.includes(t.url)) : []),
    [detail, hiddenTrackers],
  );

  // The shared flow clock says how long no data has arrived, the same record the card reads.
  const flow = useFlowClock(id ?? '', snap?.state === 'DOWNLOADING', snap?.downBps ?? 0);
  // The file list slides in as it arrives, like the one on Add a torrent.
  const filesArriving = useArrival(tab === 'files' && (detail?.files.length ?? 0) > 0);
  // Same rule as the list card: bytes arriving and some peers on mobile data (Boost).
  const boosting = snap != null && torrentBoosting({ state: snap.state, downloadSpeedBytes: snap.downBps, peersMobile: snap.peersMobile });
  const peerTimeoutMins = useSettings().settings.bandwidth.peerTimeoutMins;
  const situation = snap
    ? torrentSituation({ state: snap.state, downloadSpeedBytes: snap.downBps, downloadedBytes: snap.progressBytes }, flow, blockCtx)
    : null;
  const whyModel =
    detail && (situation === 'connecting' || situation === 'waiting')
      ? torrentWhy({
          situation,
          peersTotal: detail.snapshot.peersSeen,
          peersConnected: detail.snapshot.peersLive,
          trackers,
          peers: detail.peers,
          quietMs: flow.quietMs,
          lastDataAgoMs: flow.lastDataAgoMs,
          peerTimeoutMins,
        })
      : // No file list yet. The page only; the card keeps its "Looking for peers" line.
        detail && snap?.state === 'INITIALIZING' && snap.resolvingSecs != null
        ? torrentResolvingWhy({ peersTotal: snap.peersSeen, trackers, resolvingSecs: snap.resolvingSecs })
        : null;

  // Drop the optimistic limit once the engine reports the same values.
  useEffect(() => {
    if (limitPending && snap && snap.downLimitBps === limitPending.downBps && snap.upLimitBps === limitPending.upBps) {
      setLimitPending(null);
    }
  }, [limitPending, snap]);
  const limits: TorrentLimits = limitPending ?? { downBps: snap?.downLimitBps ?? 0, upBps: snap?.upLimitBps ?? 0 };
  const limitSummary = limitText(limits);

  // "resumes HH:MM" on a scheduled pause, when the schedule knows its next boundary.
  const scheduled = snap?.state === 'PAUSED' && snap.pausedBy === 'schedule';
  useEffect(() => {
    if (!scheduled) {
      setResumesAt(null);
      return;
    }
    let alive = true;
    maglevEngine
      .getScheduleStatus()
      .then((st) => {
        if (alive) setResumesAt(st.nextBoundary ? clockTime(st.nextBoundary) : null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [scheduled]);
  // Subtitle files that are already on disk, for "This video already has English subtitles".
  const downloadedFiles = useMemo(() => (detail ? detail.files.filter((f) => f.length > 0 && f.progressBytes >= f.length) : []), [detail]);
  const files = useMemo(
    () => (detail ? detail.files.map((f) => (f.index in pending ? { ...f, priority: pending[f.index], included: pending[f.index] !== 'skip' } : f)) : []),
    [detail, pending],
  );
  const visibleFiles = useMemo(() => filterTorrentFiles(files, deferredFileQuery), [files, deferredFileQuery]);
  const hasFileQuery = deferredFileQuery.trim().length > 0;
  // What is ticked is always on screen: First, Normal, Skip and Remove act on the selection, so a file the filter
  // hides must not stay ticked, or Remove could delete a file the user can no longer see.
  useEffect(() => {
    setSelection((prev) => {
      if (!prev) return prev;
      const shown = new Set(visibleFiles.map((f) => f.index));
      if ([...prev].every((i) => shown.has(i))) return prev;
      const kept = new Set([...prev].filter((i) => shown.has(i)));
      return kept.size === 0 ? null : kept;
    });
  }, [visibleFiles]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  const applyPriority = useCallback(
    async (indices: number[], priority: FilePriority) => {
      if (!id) return;
      // A finished file has nothing left to skip; only Remove can get rid of it. One already skipped isn't a change.
      let blocked = 0;
      if (priority === 'skip') {
        const finished = new Set(files.filter((f) => f.length > 0 && f.progressBytes >= f.length && f.priority !== 'skip').map((f) => f.index));
        blocked = indices.filter((i) => finished.has(i)).length;
        if (blocked === indices.length && blocked > 0) {
          showNotice({ tone: 'info', text: notices.detail.finishedCantSkip });
          setPrioTarget(null);
          setSelection(null);
          return;
        }
        if (blocked > 0) indices = indices.filter((i) => !finished.has(i));
      }
      const chosen = new Set(indices);
      const next = files.map((f) => ({ index: f.index, priority: chosen.has(f.index) ? priority : f.priority }));
      if (next.every((e) => e.priority === 'skip')) {
        setPrioError(notices.detail.keepOneFile);
        // From the selection bar there is no sheet to show the error in.
        if (!prioTarget) showNotice({ tone: 'danger', text: notices.detail.keepOneFile });
        haptic('fail');
        return;
      }
      haptic('select');
      if (blocked > 0) {
        const done = indices.filter((i) => files.find((f) => f.index === i)?.priority !== 'skip').length;
        showNotice({ tone: 'info', text: notices.detail.skippedSome(done) });
      }
      setPrioError(null);
      setPrioTarget(null);
      setSelection(null);
      setPending((p) => ({ ...p, ...Object.fromEntries(indices.map((i) => [i, priority])) }));
      const res = await maglevEngine.setFilePriorities(id, next);
      if (!res.ok) {
        setPending((p) => {
          const rest = { ...p };
          for (const i of indices) delete rest[i];
          return rest;
        });
        showNotice({ tone: 'danger', text: res.debugMessage || notices.detail.priorityFailed });
      }
    },
    [files, id, prioTarget, showNotice],
  );

  // Asks before deleting. The remove-files machine refuses when no included file would be left.
  const askRemove = useCallback(
    (indices: number[]) => {
      setPrioTarget(null);
      setPrioError(null);
      // A skipped file can still hold preallocated or partial data, so it is removable when it has bytes on
      // disk. Only included files count toward "keep at least one file".
      sendRemove(buildRemoveRequest(files, indices));
    },
    [files, sendRemove],
  );

  const handleFilePress = useCallback((file: DetailFile) => {
    if (selection) {
      setSelection((prev) => {
        const s = new Set(prev);
        if (s.has(file.index)) s.delete(file.index);
        else s.add(file.index);
        return s.size === 0 ? null : s;
      });
      return;
    }
    setPrioError(null);
    setPrioTarget([file.index]);
  }, [selection]);

  const handleFileLongPress = useCallback((file: DetailFile) => {
    haptic('select');
    setSelection((prev) => (prev ? prev : new Set([file.index])));
  }, []);

  const handleReannounce = useCallback(async () => {
    setMoreOpen(false);
    setFixOpen(false);
    if (!id) return;
    const res = await maglevEngine.reannounce(id);
    if (res.ok) {
      setRetryUntil(Date.now() + 60_000);
      showNotice({ tone: 'info', text: notices.detail.lookingForPeers });
    } else if (res.retryAfterSecs) {
      setRetryUntil(Date.now() + res.retryAfterSecs * 1000);
      showNotice({ tone: 'info', text: notices.detail.retryIn(res.retryAfterSecs) });
    } else {
      showNotice({ tone: 'danger', text: res.debugMessage || notices.detail.peersFailed });
    }
  }, [id, showNotice]);

  const handleCopyMagnet = useCallback(async () => {
    setMoreOpen(false);
    if (!id || !snap) return;
    try {
      const link = buildMagnet(id, snap.name, trackers.map((t) => t.url));
      dismissClip(link);
      await Clipboard.setStringAsync(link);
      haptic('done');
      showNotice({ tone: 'info', text: notices.detail.magnetCopied });
    } catch {
      showNotice({ tone: 'danger', text: notices.detail.magnetCopyFailed });
    }
  }, [id, snap, showNotice, trackers]);

  const handleShareMagnet = useCallback(async () => {
    setMoreOpen(false);
    if (!id || !snap) return;
    try {
      // Only the magnet link goes out: no title, no url, no extra text.
      await Share.share({ message: buildMagnet(id, snap.name, trackers.map((t) => t.url)) });
    } catch {
      showNotice({ tone: 'danger', text: notices.detail.magnetShareFailed });
    }
  }, [id, snap, showNotice, trackers]);

  const handleSaveTorrent = useCallback(async () => {
    setMoreOpen(false);
    if (!id) return;
    const res = await maglevEngine.exportTorrent(id);
    if (res.ok) {
      haptic('done');
      setSavedTorrent({ path: res.path, name: res.name, folder: res.folder });
    } else {
      showNotice({ tone: 'danger', text: res.debugMessage || notices.detail.torrentSaveFailed });
    }
  }, [id, showNotice]);

  const handleLimits = useCallback(
    async (next: TorrentLimits) => {
      if (!id) return;
      setLimitPending(next);
      const res = await maglevEngine.setTorrentLimits(id, next);
      if (!res.ok) {
        setLimitPending(null);
        showNotice({ tone: 'danger', text: res.debugMessage || notices.detail.limitFailed });
      }
    },
    [id, showNotice],
  );

  const startMove = useCallback(
    async (target: { kind: 'default' } | { kind: 'tree'; uri: string }) => {
      if (!id) return;
      setMoveBusy(true);
      setMoveError(null);
      try {
        const res = await maglevEngine.moveStorage(id, target);
        if (res.ok) {
          setMoveOpen(false);
          showNotice({ tone: 'info', text: notices.detail.moving });
        } else {
          setMoveError(moveFailure(res.code, res.debugMessage));
          haptic('fail');
        }
      } finally {
        setMoveBusy(false);
      }
    },
    [id, showNotice],
  );

  const handlePickMove = useCallback(async () => {
    setMoveError(null);
    try {
      const picked = await maglevEngine.pickFolder();
      if ('cancelled' in picked) return;
      await startMove({ kind: 'tree', uri: picked.uri });
    } catch {
      setMoveError({ text: notices.inline.folderPickerFailed, pickAgain: true });
    }
  }, [startMove]);

  const handleRecheck = useCallback(async () => {
    setMoreOpen(false);
    setFixOpen(false);
    if (!id) return;
    const res = await maglevEngine.recheck(id);
    showNotice(res.ok ? { tone: 'info', text: notices.detail.checking } : { tone: 'danger', text: res.debugMessage });
  }, [id, showNotice]);

  // Free up space opens the list of finished downloads, largest first.
  const handleFreeSpace = useCallback(async () => {
    router.push('/free-space');
  }, [router]);

  // Play: the largest video (else audio) among the included files. A finished file opens, a partial one streams.
  const playTarget = useMemo(() => pickPlayFile(files), [files]);
  const [playBusy, setPlayBusy] = useState(false);
  const handlePlay = useCallback(async () => {
    if (!snap || !playTarget || !id) return;
    setPlayBusy(true);
    const res = await playFile(id, playTarget, snap, () => resumeTorrent(id));
    setPlayBusy(false);
    if (!res.ok) showNotice({ tone: 'danger', text: res.message || playCopy.failed });
    else if (res.resumed) showNotice({ tone: 'info', text: playCopy.resumedToPlay });
  }, [snap, playTarget, id, resumeTorrent, showNotice]);

  const handleOpenFolder = useCallback(async () => {
    setMoreOpen(false);
    if (!id) return;
    const res = await maglevEngine.openFolder(id);
    if (!res.ok) showNotice({ tone: 'danger', text: res.debugMessage || notices.detail.openFolderFailed });
  }, [id, showNotice]);

  const handleDelete = useCallback(
    async (withFiles: boolean) => {
      if (!id) return;
      setDeleteBusy(true);
      setDeleteError(null);
      const ok = await deleteTorrent(id, withFiles);
      setDeleteBusy(false);
      if (ok) {
        setDeleteOpen(false);
        goBack();
      } else {
        setDeleteError(notices.inline.removeTorrentFailed);
      }
    },
    [deleteTorrent, goBack, id],
  );

  const handlePlayPause = useCallback(async () => {
    if (!id || !btn) return;
    haptic('tap');
    // A Resume that failed because files are gone (or are an earlier install's) puts the torrent in Needs your choice,
    // and the dialog answers this tap. Any other failure leaves the dialog shut, even if a scan finds a problem soon after.
    const ok = btnRunning
      ? await pauseTorrent(id)
      : await resumeTorrent(id, () => {
          resumeTriedAt.current = Date.now();
        });
    if (!ok) showNotice({ tone: 'danger', text: notices.detail.stateFailed });
  }, [id, pauseTorrent, resumeTorrent, showNotice, btn, btnRunning]);

  // Runs this torrent once although a rule (Wi-Fi only, battery, charger, schedule) paused it.
  const handleResumeAnyway = useCallback(async () => {
    if (!id) return;
    haptic('tap');
    const res = await maglevEngine.resumeAnyway(id);
    if (!res.ok) showNotice({ tone: 'danger', text: res.debugMessage || notices.detail.stateFailed });
  }, [id, showNotice]);

  const handleScanFiles = useCallback(async () => {
    const res = await maglevEngine.scanFileHealth();
    showNotice(res.ok ? { tone: 'info', text: notices.detail.checking } : { tone: 'danger', text: res.debugMessage });
  }, [showNotice]);

  const handleKeepTrying = useCallback(async () => {
    if (!id) return;
    haptic('tap');
    const res = await maglevEngine.setHealth(id, '');
    if (!res.ok) showNotice({ tone: 'danger', text: res.debugMessage || notices.common.retryFailed });
  }, [id, showNotice]);

  // The stuck magnet is removed and the Add screen reads the .torrent link instead, so the file list can be chosen.
  const handleTryTorrent = useCallback(async () => {
    if (!id) return;
    const url = addedFrom(id).torrentUrl;
    if (!url) return;
    haptic('tap');
    const ok = await deleteTorrent(id, false);
    if (!ok) {
      showNotice({ tone: 'danger', text: notices.common.retryFailed });
      return;
    }
    router.replace({ pathname: '/add-torrent', params: { source: url } });
  }, [deleteTorrent, id, router, showNotice]);

  const handleBannerButton = useCallback(
    (button: BannerButtonId) => {
      switch (button) {
        case 'stop':
          sendFh({ type: 'STOP' });
          return;
        case 'again':
          sendFh({ type: 'AGAIN' });
          return;
        case 'folder':
          sendFh({ type: 'PICK_FOLDER' });
          return;
        case 'recheck':
          sendFh({ type: 'RECHECK' });
          return;
        case 'skip':
          sendFh({ type: 'SKIP_MISMATCH' });
          return;
        case 'replace':
          sendFh({ type: 'REPLACE_MISMATCH' });
          return;
        case 'stopSharing':
          sendFh({ type: 'STOP_SHARING' });
          return;
        case 'freeSpace':
          void handleFreeSpace();
          return;
        case 'move':
          setMoveError(null);
          setMoveOpen(true);
          return;
        case 'keepTrying':
          void handleKeepTrying();
          return;
        case 'remove':
          void handleDelete(false);
          return;
        case 'openPage': {
          const url = addedFrom(id ?? '').pageUrl;
          if (url) void Linking.openURL(url).catch(() => showNotice({ tone: 'danger', text: notices.common.retryFailed }));
          return;
        }
        case 'tryTorrent':
          void handleTryTorrent();
          return;
      }
    },
    [handleDelete, handleFreeSpace, handleKeepTrying, handleTryTorrent, sendFh, id, showNotice],
  );

  const handleErrorAction = useCallback(
    (action: ErrorAction) => {
      switch (action) {
        case 'freeSpace':
          void handleFreeSpace();
          return;
        case 'move':
          setMoveOpen(true);
          return;
        case 'pickFolder':
          router.push('/settings/storage');
          return;
        case 'retry':
          void handlePlayPause();
          return;
        case 'filesMissing':
          // One file scan now. It sets the files_missing tag, and the file-health choices appear as a banner.
          void handleScanFiles();
          return;
        case 'recheck':
          void handleRecheck();
          return;
        case 'none':
          return;
      }
    },
    [handleFreeSpace, handlePlayPause, handleRecheck, handleScanFiles, router],
  );

  const heldItem = snap
    ? {
        finished: !!snap.finished || snap.state === 'COMPLETED' || snap.state === 'SEEDING',
        paused: snap.state === 'PAUSED',
        queued: snap.state === 'QUEUED',
        downloading: snap.state === 'DOWNLOADING',
        pausedBy: snap.pausedBy,
      }
    : null;
  const ruleResume = !btnRunning && btn?.state === 'PAUSED' && canResumeAnyway(btn.pausedBy, blockCtx);
  // A file health tag holds the torrent; the Recheck banner is the way out, not Resume.
  const heldByFiles = snap?.state === 'PAUSED' && isHeldByFiles(snap);
  const headerActions = snap ? (
    <>
      {snap.state === 'CHECKING' || snap.state === 'INITIALIZING' || snap.state === 'MOVING' || heldByFiles ? null : (
        <IconButton
          icon={btnRunning ? 'pause' : btn?.state === 'ERROR' ? 'retry' : 'play'}
          accessibilityLabel={btnRunning ? 'Pause' : btn?.state === 'ERROR' ? 'Retry' : 'Resume'}
          onPress={ruleResume ? handleResumeAnyway : handlePlayPause}
        />
      )}
      <IconButton icon="more" accessibilityLabel="More options" onPress={() => setMoreOpen(true)} />
    </>
  ) : null;

  if (!id || status === 'missing') {
    return (
      <Screen title="Torrent" onBack={goBack}>
        <EmptyBlock
          icon="warning"
          error
          title={empty.detail.notFound.title}
          body={empty.detail.notFound.body}
          primary={{ label: 'Back to transfers', onPress: goBack }}
        />
      </Screen>
    );
  }

  if (status === 'loading' && !detail) {
    return (
      <Screen title="Torrent" onBack={goBack}>
        <View style={styles.centered} accessibilityLiveRegion="polite">
          <View style={styles.loadingBar}>
            <ProgressBar indeterminate accessibilityLabel="Loading torrent" />
          </View>
          <Text style={styles.muted}>Loading…</Text>
        </View>
      </Screen>
    );
  }

  if (status === 'error' && !detail) {
    return (
      <Screen title="Torrent" onBack={goBack}>
        <EmptyBlock
          icon="warning"
          error
          title={empty.detail.loadFailed.title}
          body={error ?? undefined}
          primary={{ label: 'Retry', onPress: retry }}
          secondary={{ label: 'Back', onPress: goBack }}
        />
      </Screen>
    );
  }

  if (!snap || !detail) return null;
  const torrentSubtitles = torrentEntryMode(
    { finished: !!snap.finished || snap.state === 'COMPLETED' || snap.state === 'SEEDING', folder: snap.outputFolder },
    files,
    subtitleAvail,
  );

  // The Subtitles row, under the progress card and the why block.
  const subtitleRow = torrentRowFacts(
    { finished: !!snap.finished || snap.state === 'COMPLETED' || snap.state === 'SEEDING', folder: snap.outputFolder },
    files,
    subtitleAvail,
    !!getRequests()[`t:${id.toLowerCase()}`]?.files,
  );

  const errorMap = snap.error ? actionsFor(snap.error.code, { pausedBy: snap.pausedBy }) : null;
  const errorButtons: { action: ErrorAction; label: string; variant: 'primary' | 'secondary' }[] = [];
  if (errorMap) {
    const labels: Record<ErrorAction, string> = {
      freeSpace: 'Free up space',
      move: 'Move',
      pickFolder: 'Pick folder again',
      filesMissing: 'Recheck',
      retry: 'Retry',
      recheck: 'Recheck',
      none: '',
    };
    if (errorMap.primary !== 'none') errorButtons.push({ action: errorMap.primary, label: labels[errorMap.primary], variant: 'primary' });
    if (errorMap.secondary) errorButtons.push({ action: errorMap.secondary, label: labels[errorMap.secondary], variant: 'secondary' });
  }

  // File health has its own machine; the storage-gone and looking-for-metadata banners come from the health tag. A health banner replaces the error one.
  const stuckFrom = snap.state === 'INITIALIZING' && snap.resolvingSecs != null && snap.resolvingSecs >= STUCK_MAGNET_SECS ? addedFrom(id ?? '') : undefined;
  const healthBanner: HealthBanner | null =
    fileHealthBanner(fh, snap.holdReason, snap.mismatchFiles?.length ?? 0) ??
    healthBannerFor(snap.health) ??
    (stuckFrom ? stuckMagnetBanner({ secs: snap.resolvingSecs, pageUrl: stuckFrom.pageUrl, torrentUrl: stuckFrom.torrentUrl }) : null);
  const healthBusy = fh.kind === 'working' || fh.kind === 'picking';
  const busyButton =
    fh.action === 'stop' ? 'stop' : fh.action === 'again' ? 'again' : fh.action === 'folder' ? 'folder' : fh.action === 'recheck' ? 'recheck'
      : fh.action === 'skip_mismatch' ? 'skip' : fh.action === 'replace_mismatch' ? 'replace' : null;
  // Files that were there and match nothing, or another app's files with their count known: the sheet. Anything else
  // that needs a choice (deleted files, a bigger file of the same name, a hold from before the counts) keeps the dialog.
  const mismatchNames = (snap.mismatchFiles ?? []).map((i) => files.find((f) => f.index === i)?.path).filter((p): p is string => !!p).map(fileLeaf);
  // While another app's files are taken over the page is the checking list; a take-over that stopped says why.
  const takeFailed = snap.takeOverFailed ?? null;
  const existingSheet = !choiceOpen || snap.takingOver
    ? null
    : fh.kind === 'mismatch' && mismatchNames.length > 0
      ? differSheet(mismatchNames, 4, snap.keptAside ?? [])
      : fh.kind === 'foreign' && takeFailed
        ? cantUseSheet(takeFailed.reason === 'space' ? { kind: 'space', moreBytes: takeFailed.moreBytes } : { kind: takeFailed.reason })
        : fh.kind === 'foreign' && snap.holdReason !== 'longer' && snap.existing && snap.existing.files > 0
          ? filesHereSheet(snap.existing)
          : null;
  // While the copy runs the page is the checking list with its own Cancel; no question may cover it.
  const choice = choiceOpen && !existingSheet && !snap.takingOver ? folderChoiceDialog(fh, snap.holdReason) : null;
  const answerSheet = (id: SheetButtonId) => {
    if (id === 'skip') sendFh({ type: 'SKIP_MISMATCH' });
    else if (id === 'replace') sendFh({ type: 'REPLACE_MISMATCH' });
    else if (id === 'newFolder') sendFh({ type: 'PICK_FOLDER' });
    else if (id === 'notNow') setChoiceOpen(false);
    else if (id === 'continue') void continueTakeOver();
  };
  // Continue: Maglev needs a folder it may open that holds the torrent's folder. Android's picker opens where the
  // engine says (the download folder, so one answer covers later cases too) until such a folder is picked or the
  // person backs out; then the copy runs in the background and this page shows it as a check.
  const continueTakeOver = async () => {
    if (!id) return;
    setTakeBusy(true);
    try {
      let res = await maglevEngine.takeOverFiles(id, null);
      while (res.ok && res.needsFolder) {
        if (res.wrongFolder && res.folder) showNotice({ tone: 'info', text: existingFilesCopy.filesHere.pickFolder(fileLeaf(res.folder)) });
        const picked = await maglevEngine.pickFolder(res.pickAt ?? null);
        if ('cancelled' in picked || !picked.uri) return;
        res = await maglevEngine.takeOverFiles(id, picked.uri);
      }
      if (!res.ok) showNotice({ tone: 'danger', text: existingFilesCopy.filesHere.failed });
    } catch {
      showNotice({ tone: 'danger', text: existingFilesCopy.filesHere.failed });
    } finally {
      setTakeBusy(false);
    }
  };
  // Cancel on the checking list: back to Needs your choice, without the question popping up again at once.
  const cancelTakeOver = () => {
    setChoiceOpen(false);
    if (id) void maglevEngine.cancelTakeOver(id);
  };
  // The checking page, once the files that were already there are known: one row each, then the ones not here.
  const checkingRows =
    snap.state === 'CHECKING' && (snap.checkingFiles?.length ?? 0) > 0
      ? checkingPage(files, snap.checkingFiles ?? [], snap.progressBytes, snap.totalBytes)
      : null;
  const resolving =
    snap.state === 'INITIALIZING' && snap.resolvingSecs != null ? { peersSeen: snap.peersSeen, secs: snap.resolvingSecs } : null;
  const storageGone = snap.health === 'storage_unavailable' || snap.pausedBy === 'storage_unavailable';

  const moving = snap.state === 'MOVING';
  const frac = moving
    ? Math.min(1, Math.max(0, snap.moveProgress ?? 0))
    : snap.totalBytes > 0
      ? Math.min(1, snap.progressBytes / snap.totalBytes)
      : 0;
  const tone =
    snap.state === 'ERROR' ? 'error' : snap.state === 'PAUSED' ? 'paused' : snap.state === 'SEEDING' || snap.state === 'COMPLETED' ? 'seed' : 'download';

  // Every included file is complete, so Open / Share / Open folder show.
  const includedFiles = files.filter((f) => f.included && f.length > 0);
  const allDone = !moving && includedFiles.length > 0 && includedFiles.every((f) => f.progressBytes >= f.length);
  // Files deleted outside Maglev still read as complete until the banner's choice is made, and Open, Share and Open
  // folder would only fail. The file-health banner above is the way out.
  const filesGone =
    snap.health === 'files_missing' || snap.pausedBy === 'files_missing' || snap.health === 'files_foreign' || snap.pausedBy === 'files_foreign';

  const openOldFolder = async () => {
    try {
      const res = await maglevEngine.openOldFolder(id);
      if (!res.ok) showNotice({ tone: 'danger', text: res.debugMessage || OPEN_FOLDER_FAILED_TEXT });
    } catch {
      showNotice({ tone: 'danger', text: OPEN_FOLDER_FAILED_TEXT });
    }
  };

  const openSavedFolder = async () => {
    try {
      const res = await maglevEngine.openFolder(id);
      if (!res.ok) showNotice({ tone: 'danger', text: res.debugMessage || OPEN_FOLDER_FAILED_TEXT });
    } catch {
      showNotice({ tone: 'danger', text: OPEN_FOLDER_FAILED_TEXT });
    }
  };

  const header = (
    <View>
      {/* The whole name, under back and the actions. While a magnet is still resolving it reads "Torrent", as the header did. */}
      <View style={styles.nameRow}>
        <LongName name={snap.name || 'Torrent'} heading testID="detail-name" />
      </View>
      {snap.sortFallback && snap.sortedInto ? (
        <View style={styles.block}>
          <Banner
            tone="info"
            title={sortByTypeCopy.detailBanner.title(rootFolderLeaf(settings.downloadFolder?.displayName ?? friendlySavePath(snap.outputFolder)))}
            body={sortByTypeCopy.detailBanner.body(snap.sortedInto)}
          />
        </View>
      ) : null}
      {notice ? (
        <View style={styles.block}>
          <Banner tone={notice.tone} title={notice.text} onDismiss={() => setNotice(null)} />
        </View>
      ) : null}
      {error ? (
        <View style={styles.block}>
          <Banner tone="warning" title={banners.detail.updatesPaused.title} body={error} actionLabel="Retry" onAction={retry} />
        </View>
      ) : null}
      {healthBanner ? (
        <View style={styles.block}>
          <Banner tone={healthBanner.tone} title={healthBanner.title} body={fh.error ?? healthBanner.body} />
          <View style={styles.errorActions}>
            {healthBanner.buttons.map((b) => (
              <Button
                key={b.id}
                label={b.label}
                variant={b.variant}
                loading={healthBusy && busyButton === b.id}
                disabled={healthBusy}
                onPress={() => handleBannerButton(b.id)}
              />
            ))}
          </View>
        </View>
      ) : null}
      {snap.error && !healthBanner ? (
        <View style={styles.block}>
          <Banner tone="danger" title={banners.detail.torrentProblem.title} body={errorMap?.message} />
          {errorButtons.length ? (
            <View style={styles.errorActions}>
              {errorButtons.map((b) => (
                <Button key={b.action} label={b.label} variant={b.variant} onPress={() => handleErrorAction(b.action)} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* In Compact the one speed and time line sits inside the card under the bar. */}
      <ProgressCard
        badge={<StateBadge state={snap.state} pausedBy={snap.pausedBy} moveProgress={snap.moveProgress} resumesAt={resumesAt} resolving={resolving} blocks={blockCtx} />}
        percent={formatProgressPercent(frac)}
        percentLabel={`${(frac * 100).toFixed(1)} percent`}
        progress={frac}
        tone={tone}
        flow={boosting ? 'boost' : null}
        barLabel={moving ? 'Move progress' : 'Download progress'}
      >
        {compact && snap.state === 'DOWNLOADING' ? <CompactLine down={snap.downBps} up={snap.upBps} etaSecs={snap.etaSecs > 0 ? snap.etaSecs : undefined} bolt={boosting} /> : null}
        {compact && snap.state === 'SEEDING' ? <CompactLine up={snap.upBps} /> : null}
        {limitSummary ? (
          <View style={styles.limitRow} accessibilityLabel={`Speed limit: ${limitSummary}`}>
            <PixelIcon name="speed-limit" size={16} color={colors.textMuted} />
            <Text style={styles.limitText}>{limitSummary}</Text>
          </View>
        ) : null}
      </ProgressCard>

      {/* Only while connecting or waiting, in Compact and Detailed; gone once data flows. */}
      {whyModel ? <WhyStuck model={whyModel} onAskTrackers={() => void handleReannounce()} retryInSecs={retryInSecs} /> : null}

      {subtitleRow.show ? (
        <SubtitlesRow
          requestKey={`t:${id.toLowerCase()}`}
          stateKey={`t:${id}`}
          started={subtitleRow.started}
          canOpenSheet={subtitleRow.canOpenSheet}
          onOpenSheet={(start) => {
            if (!subtitleRow.file) return;
            setSubtitleStart(start);
            setSubtitleTarget(torrentTarget(id, snap.outputFolder, subtitleRow.file, downloadedFiles));
          }}
          onSeeAll={() => setSubtitlesAll(true)}
          onAskPack={() => {
            // A pack page row with no request asks for the whole pack.
            const videos = pickMainFile(files).videos.length;
            askSubtitles([buildAsk({ infoHash: id, name: snap.name, sizeBytes: snap.totalBytes, videoCount: videos })], { auto: false });
          }}
        />
      ) : null}

      {checkingRows ? <CheckingFiles page={checkingRows} onCancel={snap.takingOver ? cancelTakeOver : undefined} /> : null}

      {ruleResume ? (
        <View style={[styles.block, { gap: spacing.sm }]}>
          <Button label={resumeAnywayLabel(snap.pausedBy)} icon="play" size="lg" fullWidth onPress={() => void handleResumeAnyway()} />
          {snap.pausedBy === 'wifi_only' ? <Text style={styles.muted}>{WIFI_ANYWAY_NOTE}</Text> : null}
        </View>
      ) : null}

      {!allDone && heldItem && reasonsForItem(heldItem, blockCtx.blocks ?? [], blockCtx.queueLimit).length > 0 ? (
        <View style={styles.block}>
          <WhyHeld item={heldItem} blocks={blockCtx.blocks ?? []} queueLimit={blockCtx.queueLimit} />
        </View>
      ) : null}

      {!allDone && playTarget && playVisible(snap, playTarget) ? (
        <View style={styles.block}>
          <Button label={playCopy.label} icon="play" size="lg" fullWidth loading={playBusy} onPress={() => void handlePlay()} />
        </View>
      ) : null}

      {filesGone ? null : allDone ? (
        <DoneActions id={id} files={files} onNotice={showNotice} />
      ) : (
        <View style={styles.block}>
          <OpenFolderButton id={id} onNotice={showNotice} />
        </View>
      )}

      {/* Detailed shows the six boxes and the Timing row. Compact shows neither. */}
      {!compact ? (
        <View style={styles.block}>
          <TorrentStats
            downBps={snap.downBps}
            upBps={snap.upBps}
            etaSecs={snap.etaSecs}
            ratio={snap.ratio}
            peersLive={snap.peersLive}
            peersSeen={snap.peersSeen}
            peersMobile={snap.peersMobile}
            totalBytes={snap.totalBytes}
            timing={{
              activeSecs: snap.activeSecs,
              finishedAt: snap.finishedAt,
              addedAt: snap.addedAt,
              sessionBytes: snap.sessionBytes,
              bytesWifi: snap.bytesWifi,
              bytesMobile: snap.bytesMobile,
              seedingSecs: snap.seedingSecs,
              uploaded: snap.uploadedBytes,
            }}
          />
        </View>
      ) : null}

      {snap.oldFolder ? (
        <View style={[styles.block, { gap: spacing.sm }]}>
          <Text style={styles.muted}>{`The old files are still in ${friendlyPath(snap.oldFolder)}.`}</Text>
          <Button label="Open folder" icon="folder" variant="secondary" onPress={() => void openOldFolder()} />
        </View>
      ) : null}

      {snap.outputFolder ? (
        <View style={styles.block}>
          <ListRow
            title="Saved to"
            value={friendlyPath(snap.outputFolder)}
            icon="folder"
            onPress={() => void openSavedFolder()}
            accessibilityLabel={`Saved to ${friendlyPath(snap.outputFolder)}. Opens the folder.`}
          />
        </View>
      ) : null}

      {(snap.addedAt ?? 0) > 0 || (snap.finishedAt ?? 0) > 0 ? (
        <View style={styles.block}>
          <TimeRows addedAt={snap.addedAt} finishedAt={snap.finishedAt} />
        </View>
      ) : null}

      <View style={styles.block}>
        <PressableScale
          onPress={() => setSpeedOpen((v) => !v)}
          style={styles.speedRow}
          accessibilityRole="button"
          accessibilityState={{ expanded: speedOpen }}
          accessibilityLabel={`Speed: down ${formatSpeed(snap.downBps)}, up ${formatSpeed(snap.upBps)}`}
          accessibilityHint={speedOpen ? 'Hides the chart' : 'Shows the chart'}
        >
          <Text style={styles.speedTitle}>Speed</Text>
          <Text style={styles.speedValue} numberOfLines={1}>
            <Text style={{ color: colors.download }}>{`↓ ${formatSpeed(snap.downBps)}`}</Text>
            {' · '}
            <Text style={{ color: colors.upload }}>{`↑ ${formatSpeed(snap.upBps)}`}</Text>
          </Text>
          <View style={speedOpen ? styles.flipY : null}>
            <PixelIcon name="chevron-down" size={20} color={colors.textMuted} />
          </View>
        </PressableScale>
        {/* Kept mounted while folded so the chart keeps its history. */}
        <View style={speedOpen ? styles.speedChart : styles.hidden}>
          <SpeedChart downBps={snap.downBps} upBps={snap.upBps} sampleId={tick} />
        </View>
      </View>

      <View style={styles.tabs}>
        <SegmentedControl options={TABS} value={tab} onChange={setTab} accessibilityLabel="Detail section" />
      </View>
      {tab === 'files' && files.length > 1 ? (
        <View style={styles.filterBlock}>
          <TextField
            leadingIcon="search"
            clearable
            clearLabel={addTorrentFilterCopy.clear}
            size="lg"
            mono
            value={fileQuery}
            onChangeText={setFileQuery}
            placeholder={addTorrentFilterCopy.placeholder}
            returnKeyType="search"
            accessibilityLabel={addTorrentFilterCopy.label}
            testID="detail-file-filter"
          />
          {hasFileQuery ? (
            <View style={styles.filterRow}>
              <Text style={styles.muted}>
                {visibleFiles.length} {visibleFiles.length === 1 ? addTorrentFilterCopy.match : addTorrentFilterCopy.matches}
              </Text>
              <Button
                label={addTorrentFilterCopy.selectThese}
                variant="ghost"
                disabled={visibleFiles.length === 0 || visibleSelectionFlags(selection ?? new Set(), visibleFiles).allVisibleSelected}
                accessibilityLabel={addTorrentFilterCopy.selectAllMatching}
                onPress={() => {
                  haptic('select');
                  setSelection((prev) => selectVisibleFiles(prev ?? new Set(), visibleFiles));
                }}
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {tab === 'trackers' ? (
        <View style={styles.block}>
          <Button
            label="Add tracker"
            icon="plus"
            variant="secondary"
            fullWidth
            disabled={moving}
            onPress={() => sendTrk({ type: 'OPEN_ADD', existing: trackers.map((t) => t.url) })}
          />
        </View>
      ) : null}
    </View>
  );

  const emptyFor = (): React.ReactElement | null => {
    if (tab === 'files' && hasFileQuery && files.length > 0)
      return (
        <EmptyBlock
          icon="search"
          title={empty.detail.noMatchingFiles.title}
          body={empty.detail.noMatchingFiles.body}
          secondary={{ label: addTorrentFilterCopy.clearButton, onPress: () => setFileQuery('') }}
        />
      );
    if (tab === 'files')
      return <EmptyBlock icon="file" title={empty.detail.noFiles.title} body={empty.detail.noFiles.body} />;
    if (tab === 'peers' && snap && snap.peersLive > 0)
      return <EmptyBlock icon="peers" title={empty.detail.peersUnavailable(snap.peersLive).title} body={empty.detail.peersUnavailable(snap.peersLive).body} />;
    if (tab === 'peers')
      return <EmptyBlock icon="peers" title={empty.detail.noPeers.title} body={empty.detail.noPeers.body} />;
    if (tab === 'trackers')
      return <EmptyBlock icon="tracker" title={empty.detail.noTrackers.title} body={empty.detail.noTrackers.body} />;
    return null;
  };

  const data: readonly unknown[] = tab === 'files' ? visibleFiles : tab === 'peers' ? detail.peers : tab === 'trackers' ? trackers : [];
  // Peers and trackers can repeat (one address on two ports lists twice; a tracker can be added twice). Each row's key is
  // its address or URL plus how many times that value appeared earlier in the list: stable, never the render index.
  const rowKeys = new Map<unknown, string>();
  if (tab === 'peers' || tab === 'trackers') {
    const seen = new Map<string, number>();
    for (const item of data) {
      const base = tab === 'peers' ? (item as { addr: string }).addr : (item as { url: string }).url;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      rowKeys.set(item, n === 0 ? base : `${base}#${n}`);
    }
  }

  return (
    <Screen onBack={goBack} actions={headerActions}>
      <FlatList
        data={data}
        keyExtractor={(item) => (tab === 'files' ? String((item as DetailFile).index) : (rowKeys.get(item) ?? String(item)))}
        renderItem={({ item, index }) => {
          if (tab === 'files')
            return (
              <ArrivalSlide index={filesArriving ? index : undefined}>
              <FileListRow
                file={item as DetailFile}
                selecting={!!selection}
                selected={!!selection?.has((item as DetailFile).index)}
                paused={snap.state === 'PAUSED'}
                missing={missingSet.has((item as DetailFile).index)}
                hasActions={
                  (item as DetailFile).length > 0 &&
                  ((item as DetailFile).progressBytes >= (item as DetailFile).length || isStreamable((item as DetailFile).path))
                }
                onPress={handleFilePress}
                onLongPress={handleFileLongPress}
                onOpenActions={setFileSheet}
              />
              </ArrivalSlide>
            );
          if (tab === 'peers') return <PeerRow peer={item as never} />;
          return <TrackerRow tracker={item as never} onRemove={moving ? undefined : (t) => sendTrk({ type: 'ASK_REMOVE', url: t.url })} />;
        }}
        ListHeaderComponent={header}
        ListEmptyComponent={tab === 'pieces' ? undefined : (emptyFor() ?? undefined)}
        ListFooterComponent={
          tab === 'pieces' ? <PiecesMatrix cells={pieces} totalPieces={detail.pieceCount} /> : undefined
        }
        contentContainerStyle={styles.content}
        initialNumToRender={12}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
        extraData={[selection, missingSet]}
      />

      {selection ? (
        <View style={[styles.selectBar, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
          <View style={styles.selectHead}>
            <IconButton icon="close" accessibilityLabel="Stop selecting" onPress={() => setSelection(null)} />
            <Text style={styles.selectCount}>{selection.size} selected</Text>
            {(() => {
              // With a filter, Select all and Select none act on the files that match, like on Add torrent.
              const allShown = visibleSelectionFlags(selection, visibleFiles).allVisibleSelected;
              return (
                <Button
                  label={allShown ? 'Select none' : 'Select all'}
                  variant="ghost"
                  accessibilityLabel={
                    hasFileQuery
                      ? allShown ? addTorrentFilterCopy.deselectAllMatching : addTorrentFilterCopy.selectAllMatching
                      : allShown ? addTorrentFilterCopy.deselectAll : addTorrentFilterCopy.selectAll
                  }
                  onPress={() => {
                    const next = allShown ? deselectVisibleFiles(selection, visibleFiles) : selectVisibleFiles(selection, visibleFiles);
                    setSelection(next.size === 0 ? null : next);
                  }}
                />
              );
            })()}
          </View>
          {/* The choices sit in the bar itself: no "Set priority" step and no sheet. Remove asks first. */}
          <View style={styles.selectActions} accessibilityRole="toolbar">
            <View style={styles.selectAction}>
              <Button label="First" icon="priority-first" variant="secondary" fullWidth
                accessibilityLabel="Download these first" onPress={() => void applyPriority([...selection], 'first')} />
            </View>
            <View style={styles.selectAction}>
              <Button label="Normal" icon="download" variant="secondary" fullWidth
                accessibilityLabel="Download these normally" onPress={() => void applyPriority([...selection], 'normal')} />
            </View>
            <View style={styles.selectAction}>
              <Button label="Skip" icon="checkbox-empty" variant="secondary" fullWidth
                accessibilityLabel="Don't download these" onPress={() => void applyPriority([...selection], 'skip')} />
            </View>
            <View style={styles.selectAction}>
              <Button label="Remove" icon="trash" variant="danger" fullWidth
                accessibilityLabel="Delete these files from your phone" onPress={() => askRemove([...selection])} />
            </View>
          </View>
        </View>
      ) : null}

      <ExistingFilesSheet
        sheet={existingSheet}
        onClose={() => setChoiceOpen(false)}
        onButton={answerSheet}
        error={fh.error}
        busy={fh.kind === 'working' || fh.kind === 'picking' || takeBusy}
      />

      <Dialog
        visible={!!choice}
        onClose={() => setChoiceOpen(false)}
        title={choice?.title ?? ''}
        icon="folder"
        actions={
          <>
            {(choice?.buttons ?? []).map((b) => (
              <Button key={b.id} label={b.label} variant={b.variant} fullWidth onPress={() => handleBannerButton(b.id)} />
            ))}
            <Button label="Cancel" variant="ghost" fullWidth onPress={() => setChoiceOpen(false)} />
          </>
        }
      >
        <Text style={styles.muted}>{choice?.body}</Text>
        {fh.error ? <Text style={styles.muted}>{fh.error}</Text> : null}
      </Dialog>

      <PrioritySheet
        visible={!!prioTarget}
        skipBytes={prioTarget ? files.filter((f) => prioTarget.includes(f.index)).reduce((n, f) => n + f.length, 0) : undefined}
        onClose={() => {
          setPrioTarget(null);
          setPrioError(null);
        }}
        title={prioTarget && prioTarget.length > 1 ? `${prioTarget.length} files` : 'File priority'}
        subtitle={
          prioTarget && prioTarget.length === 1
            ? files.find((f) => f.index === prioTarget[0])?.path.split('/').pop()
            : undefined
        }
        current={(() => {
          if (!prioTarget) return null;
          const set = new Set(files.filter((f) => prioTarget.includes(f.index)).map((f) => f.priority));
          return set.size === 1 ? [...set][0] : null;
        })()}
        error={prioError}
        onSelect={(p) => prioTarget && applyPriority(prioTarget, p)}
        onRemove={prioTarget && prioTarget.length === 1 ? () => askRemove(prioTarget) : undefined}
      />
      <RemoveFilesSheet
        visible={removeState.kind === 'confirming' || removeState.kind === 'removing' || removeState.kind === 'failed'}
        count={removeState.indices.length}
        bytes={removeState.bytes}
        busy={removeState.kind === 'removing'}
        error={removeState.error ?? null}
        onClose={() => sendRemove({ type: 'CANCEL' })}
        onConfirm={() => sendRemove({ type: 'CONFIRM' })}
      />
      <TorrentMoreSheet
        visible={moreOpen}
        onClose={() => setMoreOpen(false)}
        state={snap.state}
        follow={canFollow ? { on: followed, onChange: setFollowed } : undefined}
        onCopyMagnet={handleCopyMagnet}
        onShareMagnet={handleShareMagnet}
        onSaveTorrent={handleSaveTorrent}
        onFixProblems={() => {
          setMoreOpen(false);
          afterSheetCloses(() => setFixOpen(true));
        }}
        subtitles={torrentSubtitles.mode}
        onFindSubtitles={() => {
          setMoreOpen(false);
          if (torrentSubtitles.file) {
            const target = torrentTarget(id, snap.outputFolder, torrentSubtitles.file, downloadedFiles);
            afterSheetCloses(() => setSubtitleTarget(target));
          }
        }}
        limitSummary={limitSummary}
        onSpeedLimit={() => {
          setMoreOpen(false);
          afterSheetCloses(() => setLimitOpen(true));
        }}
        onMove={() => {
          setMoreOpen(false);
          setMoveError(null);
          afterSheetCloses(() => setMoveOpen(true));
        }}
        onOpenFolder={handleOpenFolder}
        onDelete={() => {
          setMoreOpen(false);
          setDeleteError(null);
          haptic('warn');
          afterSheetCloses(() => setDeleteOpen(true));
        }}
      />
      <FixProblemsSheet
        visible={fixOpen}
        onClose={() => setFixOpen(false)}
        state={snap.state}
        retryInSecs={retryInSecs}
        storageGone={storageGone}
        onRecheck={handleRecheck}
        onReannounce={handleReannounce}
      />
      <DeleteSheet
        visible={deleteOpen}
        name={snap.name}
        busy={deleteBusy}
        error={deleteError}
        storageGone={storageGone}
        onClose={() => !deleteBusy && setDeleteOpen(false)}
        onRemove={() => handleDelete(false)}
        onDeleteFiles={() => handleDelete(true)}
      />
      <AddTrackerSheet
        visible={trk.kind === 'adding' || trk.kind === 'saving'}
        onClose={() => sendTrk({ type: 'CANCEL' })}
        busy={trk.kind === 'saving'}
        text={trk.text}
        onTextChange={(value) => sendTrk({ type: 'TEXT', value })}
        error={trk.error ?? null}
        count={trk.parsed.valid.length}
        onSubmit={() => sendTrk({ type: 'SUBMIT' })}
      />
      <RemoveTrackerSheet
        url={trk.kind === 'confirmRemove' || trk.kind === 'removing' ? (trk.url ?? null) : null}
        last={trackers.length <= 1}
        busy={trk.kind === 'removing'}
        onClose={() => sendTrk({ type: 'CANCEL' })}
        onRemove={() => sendTrk({ type: 'CONFIRM_REMOVE' })}
      />
      <SavedTorrentSheet saved={savedTorrent} onClose={() => setSavedTorrent(null)} />
      <SpeedLimitSheet visible={limitOpen} onClose={() => setLimitOpen(false)} limits={limits} onChange={handleLimits} />
      <MoveSheet
        visible={moveOpen}
        onClose={() => !moveBusy && setMoveOpen(false)}
        currentFolder={friendlyPath(snap.outputFolder)}
        busy={moveBusy}
        error={moveError?.text ?? null}
        pickAgain={moveError?.pickAgain}
        onDefault={() => startMove({ kind: 'default' })}
        onPick={handlePickMove}
      />
      <FileActionsSheet
        id={id}
        file={fileSheet}
        torrentState={snap.state}
        pausedBy={snap.pausedBy}
        onResume={() => resumeTorrent(id)}
        onNotice={(text) => showNotice({ tone: 'info', text })}
        onClose={() => setFileSheet(null)}
        missing={!!fileSheet && missingSet.has(fileSheet.index)}
        subtitles={fileSheet && !missingSet.has(fileSheet.index) ? fileEntryMode(fileSheet, { ...subtitleAvail, folder: snap.outputFolder }) : 'hidden'}
        onFindSubtitles={(f) => {
          setFileSheet(null);
          setSubtitleTarget(torrentTarget(id, snap.outputFolder, f, downloadedFiles));
        }}
      />
      <SubtitleSheet
        target={subtitleTarget}
        initial={subtitleStart}
        onClose={() => {
          setSubtitleTarget(null);
          setSubtitleStart('results');
          if (backToAll) {
            setBackToAll(false);
            setSubtitlesAll(true);
          }
        }}
      />
      <MultiSubtitleSheet
        visible={subtitlesAll}
        mode="status"
        asks={getRequests()[`t:${id.toLowerCase()}`] ? [getRequests()[`t:${id.toLowerCase()}`].ask] : []}
        onConfirm={() => setSubtitlesAll(false)}
        onClose={() => setSubtitlesAll(false)}
        onOpenEpisode={(_askKey, fileKey, start) => {
          // The same path the Files tab's Find subtitles takes: this page's SubtitleSheet for that file.
          const f = files.find((x) => x.path === fileKey);
          const target = f ? torrentTarget(id, snap.outputFolder, f, downloadedFiles) : null;
          if (!target) return;
          setSubtitlesAll(false);
          setBackToAll(true);
          setSubtitleStart(start);
          setSubtitleTarget(target);
        }}
      />
    </Screen>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl },
    block: { marginBottom: spacing.md },
    nameRow: { paddingTop: spacing.xs, marginBottom: spacing.md },
    speedRow: {
      minHeight: 48,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.lg,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
    },
    speedTitle: { ...type.body, fontSize: type.size.base, color: c.text },
    speedValue: { ...type.mono, fontSize: type.size.sm, color: c.textMuted, flex: 1, textAlign: 'right' },
    flipY: { transform: [{ scaleY: -1 }] },
    speedChart: { marginTop: spacing.sm },
    hidden: { display: 'none' },
    errorActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
    limitRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    limitText: { ...type.mono, fontSize: type.size.xs, color: c.textMuted },
    tabs: { marginBottom: spacing.md },
    filterBlock: { marginBottom: spacing.md, gap: spacing.sm },
    filterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingHorizontal: spacing.xxxl },
    loadingBar: { width: '60%' },
    selectBar: {
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      borderTopWidth: 1,
      borderTopColor: c.border,
      backgroundColor: c.bg,
    },
    selectHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    // Two per row: four buttons in one row cut the icons and labels off on a phone.
    selectActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    selectAction: { flexGrow: 1, flexBasis: '40%' },
    selectCount: { ...type.bodyStrong, fontSize: type.size.lg, color: c.text, flex: 1 },
    muted: { ...type.body, fontSize: type.size.md, color: c.textMuted },
  });
