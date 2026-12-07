import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Linking, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { maglevEngine, type DebridJob, type DebridJobFile, type DownloadSnapshot } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { PixelIcon } from '../../components/PixelIcon';
import { useEngineActions, useEngineTelemetry } from '../../context/EngineContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { formatBytes } from '../../constants/format';
import { haptic } from '../../constants/haptics';
import { Banner, Button, EmptyBlock, IconButton, ListRow, LongName, Screen, SectionHeader, Sheet } from '../../components/ui';
import { toneColor } from '../../components/transfers/StatusLine';
import { ProgressBadge, ProgressCard } from '../../components/detail/ProgressCard';
import { AddFileRow } from '../../components/add/AddFileRow';
import { useArrival } from '../../components/ui/ArrivalSlide';
import { DeleteSheet } from '../../components/transfers/DeleteSheet';
import { useDebridActions } from '../../components/debrid/useDebridActions';
import { useLiveBlockContext } from '../../utils/blocks/useActiveBlocks';
import { useDebridAccounts } from '../../utils/debridAccounts';
import { downloadProgress, downloadStatus } from '../../utils/downloadCopy';
import {
  DEBRID_SITES,
  debridActionLabel,
  debridDetailCopy as copy,
  debridErrorCopy,
  debridFailText,
  debridRemoveNote,
  debridRowCopy,
  type DebridRowActionKind,
} from '../../utils/debridCopy';
import {
  debridActions,
  debridArchiveLine,
  debridBar,
  debridProgress,
  debridStatus,
  debridTotals,
  type DebridRow,
} from '../../components/transfers/model';
import { formatEta } from '../../utils/rates';

/** The code a stopped phase reads when Rust sent none. */
const PHASE_CODE: Partial<Record<DebridJob['phase'], string>> = { limit: 'DEBRID_LIMIT', sign_in: 'DEBRID_SIGN_IN', failed: 'DEBRID_FAILED' };

/**
 * The page of one torrent sent to a debrid service. Everything comes from the job in the engine's snapshot and the link
 * downloads it started; the handlers are `useDebridActions`.
 */
export default function DebridScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  // The size cap is only named for an account on its Free plan.
  const { accounts: debridAccounts } = useDebridAccounts();
  const { debridJobs, downloads, listsLive } = useEngineTelemetry();
  const { showNotice } = useEngineActions();
  const actions = useDebridActions();
  const blockCtx = useLiveBlockContext();

  const [moreOpen, setMoreOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());

  const job = useMemo(() => debridJobs.find((j) => j.id === id && j.phase !== 'cancelled') ?? null, [debridJobs, id]);
  const row = useMemo<DebridRow | null>(
    () => (job ? { job, children: downloads.filter((d) => d.debridJobId === job.id) } : null),
    [job, downloads],
  );
  const choosing = job?.phase === 'choose';
  // The file list slides in as it arrives, like the one on Add a torrent.
  const fresh = useArrival(choosing && (job?.files.length ?? 0) > 0);

  // Every file starts picked: "Download all" is one tap, and the user takes away what they don't want.
  const choiceKey = choosing ? `${job?.id}:${job?.files.map((f) => f.key).join('|')}` : '';
  useEffect(() => {
    if (!choiceKey || !job) return;
    setPicked(new Set(job.files.map((f) => f.key)));
    // The list is the job's own; it changes only when the service sends a different one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choiceKey]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  const toggleFile = useCallback((index: number, next: boolean) => {
    const key = job?.files[index]?.key;
    if (key === undefined) return;
    setPicked((prev) => {
      const out = new Set(prev);
      if (next) out.add(key);
      else out.delete(key);
      return out;
    });
  }, [job]);

  const startChosen = useCallback(async () => {
    if (!job || picked.size === 0 || busy) return;
    setBusy(true);
    const all = picked.size === job.files.length;
    const res = await maglevEngine.debridChooseFiles(job.id, all ? 'all' : [...picked]);
    setBusy(false);
    if (!res.ok) showNotice({ message: debridFailText(res.code, job.service) });
  }, [job, picked, busy, showNotice]);

  const copyMagnet = useCallback(async () => {
    if (!job) return;
    setMoreOpen(false);
    const magnet = await actions.magnet(job.id);
    if (!magnet) {
      showNotice({ message: copy.magnetFailed }, 2500);
      return;
    }
    try {
      await Clipboard.setStringAsync(magnet);
      haptic('done');
      showNotice({ message: copy.magnetCopied }, 2500);
    } catch {
      showNotice({ message: copy.magnetFailed }, 2500);
    }
  }, [job, actions, showNotice]);

  const run = useCallback(
    async (kind: DebridRowActionKind) => {
      if (!row || busy) return;
      if (kind === 'remove') {
        setRemoveOpen(true);
        return;
      }
      setBusy(true);
      const ok = await actions.run(row, kind);
      setBusy(false);
      // Handing the torrent to Maglev ends the job: its page has nothing left to show.
      if (ok && kind === 'maglev') goBack();
    },
    [row, busy, actions, goBack],
  );

  // A cold start from a notification lands here before the engine's first list: wait for it rather than say "gone".
  if (id && !job && !listsLive) {
    return (
      <Screen title="Transfer" onBack={goBack}>
        <Text style={[styles.hint, styles.content]}>{copy.loading}</Text>
      </Screen>
    );
  }

  if (!id || !job || !row) {
    return (
      <Screen title="Transfer" onBack={goBack}>
        <EmptyBlock icon="warning" error title={copy.missingTitle} body={copy.missingBody} primary={{ label: copy.back, onPress: goBack }} />
      </Screen>
    );
  }

  const svc = job.service;
  const totals = debridTotals(job, row.children);
  const etaLabel = formatEta(job.phase === 'downloading' ? totals.eta : -1, null);
  const status = debridStatus(row, etaLabel, blockCtx, { nowMs: Date.now() });
  const bar = debridBar(row);
  const pct = Math.round(debridProgress(row) * 100);
  const tint = toneColor(status.tone, colors);
  const all = debridActions(row);
  const stopped = job.phase === 'ask' || job.phase === 'limit' || job.phase === 'sign_in' || job.phase === 'failed';
  const freePlan = debridAccounts.some((a) => a.service === svc && a.connected && a.plan === 'free');
  const errorCopy =
    job.phase === 'failed' || job.phase === 'limit' || job.phase === 'sign_in'
      ? debridErrorCopy(job.error?.code ?? PHASE_CODE[job.phase] ?? '', svc, { freePlan })
      : null;
  // The banner's buttons are the stopped phase's own way out. Remove lives in the menu; Choose files is the list below.
  const buttons = all.filter((a) => a.kind !== 'remove' && a.kind !== 'chooseFiles' && a.kind !== 'pause' && a.kind !== 'resume');
  const headerAction = all.find((a) => a.kind === 'pause' || a.kind === 'resume') ?? null;
  const archiveLine = job.phase === 'done' ? debridArchiveLine(job) : null;
  const removeNote = debridRemoveNote(job);
  const childById = new Map<string, DownloadSnapshot>(row.children.map((d) => [d.id, d]));
  const sized = row.children.reduce((n, d) => n + d.downloaded, 0);
  const pickedBytes = job.files.reduce((n, f) => (picked.has(f.key) ? n + (f.size ?? 0) : n), 0);

  const headerActions = (
    <>
      {headerAction ? (
        <IconButton icon={headerAction.icon} accessibilityLabel={headerAction.label} onPress={() => void run(headerAction.kind)} />
      ) : null}
      <IconButton icon="more" accessibilityLabel="More options" onPress={() => setMoreOpen(true)} />
    </>
  );

  return (
    <Screen onBack={goBack} actions={headerActions} testID="debrid-page">
      {/* The file list is virtualised: a torrent can hold thousands of files. Everything above it is the list's header. */}
      <FlatList
        data={job.files}
        keyExtractor={(f) => f.key}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        renderItem={({ item: f, index: i }) =>
          choosing ? (
            <AddFileRow file={{ index: i, path: f.path, length: f.size ?? 0 }} checked={picked.has(f.key)} onToggle={toggleFile} arrivalIndex={fresh ? i : undefined} />
          ) : (
            <View style={styles.fileGap}>
              <FileLine file={f} child={f.downloadId ? childById.get(f.downloadId) ?? null : null} onOpen={(childId) => router.push({ pathname: '/download/[id]', params: { id: childId } })} />
            </View>
          )
        }
        ListEmptyComponent={<Text style={styles.hint}>{copy.noFiles}</Text>}
        ListFooterComponent={
          choosing && job.files.length > 0 ? (
            <Button
              label={copy.chooseStart(picked.size, formatBytes(pickedBytes))}
              size="lg"
              fullWidth
              loading={busy}
              disabled={picked.size === 0}
              onPress={() => void startChosen()}
            />
          ) : undefined
        }
        ListHeaderComponent={
          <View>
            <View style={styles.nameRow}>
              <LongName name={job.name || 'Torrent'} heading accessibilityLabel={`${job.name}, ${status.text}`} />
              <View style={styles.viaRow}>
                <PixelIcon name="cloud" size={16} color={colors.textMuted} />
                <Text style={styles.via}>{debridRowCopy.via(svc)}</Text>
              </View>
            </View>

            <ProgressCard
              badge={<ProgressBadge label={status.lead} tint={tint} />}
              percent={bar.indeterminate || job.phase === 'ask' || stopped ? '—' : `${pct}%`}
              progress={bar.progress}
              indeterminate={bar.indeterminate}
              tone={bar.tone}
              flow={job.phase === 'downloading' && totals.downBps > 0 ? 'debrid' : null}
              barLabel="Transfer progress"
              accessibilityLabel={`${status.lead}, ${bar.indeterminate ? 'in progress' : `${pct} percent`}`}
            />

            {job.phase === 'ask' ? (
              <View style={styles.block}>
                <Banner tone="info" title={debridRowCopy.ask(svc)} body={copy.askBody(svc)} />
              </View>
            ) : errorCopy ? (
              <View style={styles.block}>
                <Banner tone="danger" title={errorCopy.title} body={errorCopy.body} />
              </View>
            ) : null}
            {job.retryAtMs != null && job.error?.code === 'DEBRID_UNAVAILABLE' && !errorCopy ? (
              <Text style={[styles.hint, styles.block]}>{debridRowCopy.notAnswering(svc, job.retryAtMs, Date.now())}</Text>
            ) : null}
            {archiveLine ? <Text style={[styles.hint, styles.block]}>{archiveLine}</Text> : null}
            {job.stillOnService ? (
              <View style={styles.block}>
                <Banner tone="warning" title={copy.stillOnService(svc)} actionLabel={copy.openService(svc)} onAction={() => void Linking.openURL(DEBRID_SITES[svc]).catch(() => undefined)} />
              </View>
            ) : null}

            {buttons.length > 0 ? (
              <View style={[styles.block, styles.stack]}>
                {buttons.map((a, i) => (
                  <Button key={a.kind} label={a.label} icon={a.icon} variant={i === 0 ? 'primary' : 'secondary'} fullWidth disabled={busy} onPress={() => void run(a.kind)} />
                ))}
              </View>
            ) : null}

            <SectionHeader title={copy.filesHeading} />
            {choosing && job.files.length > 0 ? (
              <View>
                <Text style={[styles.hint, styles.block]}>{copy.chooseHint}</Text>
                <View style={[styles.row, styles.block]}>
                  <View style={styles.half}>
                    <Button label={copy.allNone.all} variant="secondary" fullWidth disabled={picked.size === job.files.length} onPress={() => setPicked(new Set(job.files.map((f) => f.key)))} />
                  </View>
                  <View style={styles.half}>
                    <Button label={copy.allNone.none} variant="secondary" fullWidth disabled={picked.size === 0} onPress={() => setPicked(new Set())} />
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        }
      />

      <Sheet visible={moreOpen} onClose={() => setMoreOpen(false)} title={job.name || 'Torrent'}>
        {choosing ? <ListRow title={copy.chooseTitle} icon="file" onPress={() => setMoreOpen(false)} /> : null}
        <ListRow title={copy.copyMagnet} icon="magnet" onPress={() => void copyMagnet()} />
        <ListRow
          title={debridActionLabel('remove', svc)}
          icon="trash"
          destructive
          onPress={() => {
            setMoreOpen(false);
            setRemoveOpen(true);
          }}
        />
      </Sheet>
      <DeleteSheet
        visible={removeOpen}
        count={1}
        bytes={sized}
        note={removeNote}
        onClose={() => setRemoveOpen(false)}
        onConfirm={(deleteFiles) => {
          setRemoveOpen(false);
          void actions.remove(row, deleteFiles).then((ok) => {
            if (ok) goBack();
          });
        }}
      />
    </Screen>
  );
}

/** One file of the torrent: what its link download is doing, and a tap to its own page when it has started. */
function FileLine({ file, child, onOpen }: { file: DebridJobFile; child: DownloadSnapshot | null; onOpen: (downloadId: string) => void }) {
  const blockCtx = useLiveBlockContext();
  const size = file.size != null ? formatBytes(file.size) : undefined;
  if (!file.chosen) return <ListRow title={file.path} subtitle={[copy.fileSkipped, size].filter(Boolean).join(' · ')} icon="file" disabled />;
  if (!child) return <ListRow title={file.path} subtitle={[copy.fileWaiting, size].filter(Boolean).join(' · ')} icon="file" />;
  const st = downloadStatus(child, undefined, blockCtx);
  return (
    <ListRow
      title={file.path}
      subtitle={[st.lead, size].filter(Boolean).join(' · ')}
      value={`${Math.round(downloadProgress(child) * 100)}%`}
      icon="file"
      onPress={() => onOpen(child.id)}
    />
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl },
    block: { marginBottom: spacing.md },
    nameRow: { paddingTop: spacing.xs, marginBottom: spacing.md, gap: spacing.xs },
    viaRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    via: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    stack: { gap: spacing.sm },
    fileGap: { marginBottom: spacing.sm },
    row: { flexDirection: 'row', gap: spacing.sm },
    half: { flex: 1 },
    hint: { ...type.body, fontSize: type.size.md, color: c.textMuted },
  });
