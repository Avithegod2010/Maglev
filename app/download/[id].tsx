import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { isDownloadLink, maglevEngine, normalizeIncoming, type DownloadSnapshot } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useEngineActions, useEngineTelemetry } from '../../context/EngineContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { formatBytes } from '../../constants/format';
import { haptic } from '../../constants/haptics';
import { empty, notices } from '../../constants/copy';
import {
  CANT_RESUME_HINT,
  LINK_COPIED_TEXT,
  WIFI_ANYWAY_NOTE,
  downloadActions,
  downloadCaption,
  downloadProgress,
  downloadProgressLabel,
  downloadStatus,
  isSizeUnknown,
  linkSituation,
  linkWhy,
  linkProblem,
  needsNewLink,
  removeCopy,
  sourceHost,
} from '../../utils/downloadCopy';
import { friendlyPath, formatLimit } from '../../components/settings/SettingsParts';
import { SpeedLimitSheet } from '../../components/detail/SpeedLimitSheet';
import { Banner, Button, EmptyBlock, IconButton, ListRow, LongName, Screen, Sheet, TextField, type ProgressTone } from '../../components/ui';
import { toneColor } from '../../components/transfers/StatusLine';
import { ProgressBadge, ProgressCard } from '../../components/detail/ProgressCard';
import { CompactLine } from '../../components/detail/CompactLine';
import { WhyStuck } from '../../components/detail/WhyStuck';
import { useFlowClock } from '../../components/transfers/useStatusOpts';
import { useSettings } from '../../context/SettingsContext';
import { WhyHeld } from '../../components/transfers/WhyHeld';
import { TimeRows } from '../../components/detail/TimeRows';
import { DownloadStats } from '../../components/transfers/DownloadStats';
import { useDownloadActions } from '../../components/transfers/useDownloadActions';
import { SubtitleSheet } from '../../components/subtitles/SubtitleSheet';
import { SubtitlesRow } from '../../components/subtitles/SubtitlesRow';
import { downloadRowFacts, type SheetStart } from '../../components/subtitles/rowModel';
import { useSubtitleAvailability } from '../../components/subtitles/useSubtitleEntry';
import { downloadEntryMode, entrySubtitle, type SubtitleTarget } from '../../components/subtitles/flow';
import { FIND_SUBTITLES } from '../../utils/subtitles/copy';
import { useLiveBlockContext } from '../../utils/blocks/useActiveBlocks';
import { reasonsForItem } from '../../utils/blocks/reasons';
import { afterSheetCloses } from '../../components/browser/FloatingSheet';
import { dismissClip } from '../../utils/prefs/clipboard';
import { openBrowser } from '../../utils/browser/openBrowser';
import { RELINK, canOpenPageForLink, canUpdateLink, relinkOutcome } from '../../components/transfers/relink';
import { RelinkChoice } from '../../components/transfers/RelinkChoice';

type RemoveStep = 'closed' | 'choose' | 'confirmDelete';

/** The bar's colour, the same as the card's. */
function barTone(d: DownloadSnapshot): ProgressTone {
  switch (d.state) {
    case 'finished':
      return d.fileMissing ? 'error' : 'seed';
    case 'paused':
      return 'paused';
    case 'error':
    case 'needs_link':
      return 'error';
    default:
      return 'download';
  }
}

/**
 * The page of one link download (it replaces the sheet a tap on its card used to open).
 * Everything comes from the DownloadSnapshot that EngineContext polls; the handlers are `useDownloadActions`.
 */
export default function DownloadScreen() {
  const { colors } = useTheme();
  // Compact or Detailed, from Settings > Appearance > Download page.
  const compact = useSettings().settings.appearance.telemetryDensity === 'COMPACT';
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { downloads } = useEngineTelemetry();
  const { showNotice, pauseDownload, resumeDownload } = useEngineActions();
  const actions = useDownloadActions();
  const blockCtx = useLiveBlockContext();
  const subtitleAvail = useSubtitleAvailability();

  const [moreOpen, setMoreOpen] = useState(false);
  const [removeStep, setRemoveStep] = useState<RemoveStep>('closed');
  const [limitOpen, setLimitOpen] = useState(false);
  const [subtitleTarget, setSubtitleTarget] = useState<SubtitleTarget | null>(null);
  const [subtitleStart, setSubtitleStart] = useState<SheetStart>('results');
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Update link on a paused download (`specs/link-downloads`). All of it is memory only: leaving the page or Android
  // closing Maglev leaves the download as the engine has it, paused with its progress.
  const [linkOpen, setLinkOpen] = useState(false);
  // Update link paused this download, so it runs again once it has a link, or when you keep the old one.
  const [resumeAfter, setResumeAfter] = useState(false);
  // The engine refused the link as another file: Keep the old link or Start over with this one.
  const [choice, setChoice] = useState<{ message: string; url: string } | null>(null);
  // Refs for the cleanup below, which runs after the render that changed these.
  const resumeAfterRef = useRef(false);
  resumeAfterRef.current = resumeAfter;
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;
  const busyRef = useRef(false);
  busyRef.current = busy;

  // An id that is not in the list (removed, or a stale link) shows the missing state below.
  const d = useMemo(() => downloads.find((x) => x.id === id) ?? null, [downloads, id]);

  // A new page for another download starts with a clean field.
  useEffect(() => {
    setLink('');
    setLinkError(null);
    setBusy(false);
    setLinkOpen(false);
    setResumeAfter(false);
    setChoice(null);
  }, [id]);

  // A download that leaves its pause (you resumed it, it finished, it was removed) closes Update link and its choice.
  const state = d?.state;
  const prevState = useRef(state);
  useEffect(() => {
    const was = prevState.current;
    prevState.current = state;
    if (was === 'paused' && state !== 'paused') {
      setLinkOpen(false);
      setResumeAfter(false);
      setChoice(null);
      setLinkError(null);
    }
  }, [state]);

  // Pausing a download that already finished or failed does nothing, so Update link must not stay open on one.
  useEffect(() => {
    if (state === undefined || state === 'paused' || state === 'downloading' || state === 'queued' || state === 'resolving') return;
    setLinkOpen(false);
    setResumeAfter(false);
    setChoice(null);
  }, [state]);

  // Leaving the page (or opening another download) while Update link's pause is still in force runs the download again.
  // A pause you chose yourself is left alone: only a download still paused by 'user' is resumed.
  useEffect(() => {
    return () => {
      if (!resumeAfterRef.current) return;
      const cur = downloadsRef.current.find((x) => x.id === id);
      if (cur && cur.state === 'paused' && cur.pausedBy === 'user') void resumeDownload(id);
    };
    // resumeDownload is stable enough: only the id change or unmount should run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Opening the page of a finished download is a check point: Maglev looks at its file, so a file deleted outside
  // Maglev shows as such here rather than offering Open. The answer arrives with the next telemetry.
  const isFinished = d?.state === 'finished';
  useEffect(() => {
    if (isFinished) void maglevEngine.scanFileHealth().catch(() => undefined);
  }, [id, isFinished]);

  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  const applyLink = useCallback(
    async (raw: string) => {
      if (!d || busyRef.current) return;
      const text = normalizeIncoming(raw);
      if (!isDownloadLink(text)) {
        setLinkError("That isn't a link.");
        return;
      }
      setBusy(true);
      setLinkError(null);
      const res = await actions.newLink(d.id, text);
      setBusy(false);
      const out = relinkOutcome(res, d.state);
      if (out.kind === 'error') {
        setLinkError(out.message);
        return;
      }
      if (out.kind === 'choose') {
        setChoice({ message: out.message, url: text });
        return;
      }
      setLink('');
      if (d.state === 'paused') {
        setLinkOpen(false);
        // The same file: back to what it was doing before Update link.
        if (resumeAfter) void resumeDownload(d.id);
        setResumeAfter(false);
        showNotice({ message: RELINK.updated }, 2500);
      }
    },
    [d, actions, resumeAfter, resumeDownload, showNotice],
  );

  // Update link: a downloading download is paused first and runs again afterwards.
  const startUpdateLink = useCallback(async () => {
    if (!d) return;
    if (d.state === 'downloading') {
      const ok = await pauseDownload(d.id);
      if (!ok) return;
      setResumeAfter(true);
    }
    setLink('');
    setLinkError(null);
    setChoice(null);
    setLinkOpen(true);
  }, [d, pauseDownload]);

  // Keep the old link, or close Update link: nothing changed, so the download goes back to what it was doing.
  const keepOldLink = useCallback(() => {
    if (!d) return;
    setChoice(null);
    setLinkOpen(false);
    setLink('');
    setLinkError(null);
    if (resumeAfter && d.state === 'paused') void resumeDownload(d.id);
    setResumeAfter(false);
  }, [d, resumeAfter, resumeDownload]);

  const startOver = useCallback(async () => {
    if (!d || !choice) return;
    setBusy(true);
    const res = await actions.newLink(d.id, choice.url, { restart: true });
    setBusy(false);
    if (!res.ok) {
      setChoice(null);
      setLinkError(res.message || RELINK.failed);
      return;
    }
    setChoice(null);
    setLinkOpen(false);
    setResumeAfter(false);
    setLink('');
  }, [d, choice, actions]);

  // Get a new link from the page: the browser opens it in a new tab and offers the found file for this download.
  const linkFromPage = useCallback(() => {
    if (!d?.pageUrl) return;
    openBrowser(router, { url: d.pageUrl, newTab: true, relink: d.id, relinkResume: resumeAfter });
    // The browser runs it again after, so this page does not.
    setResumeAfter(false);
    setLinkOpen(false);
  }, [d, router, resumeAfter]);

  const pasteLink = useCallback(async () => {
    let clip = '';
    try {
      clip = (await Clipboard.getStringAsync()).trim();
    } catch {
      clip = '';
    }
    if (!clip) {
      setLinkError('Your clipboard is empty.');
      return;
    }
    // A new link closes an open choice, which belonged to the old one.
    setChoice(null);
    setLink(clip);
    void applyLink(clip);
  }, [applyLink]);

  // Source: tapping copies the address and says so (the app's one notice toast, as the browser does).
  const copyLink = useCallback(async () => {
    if (!d) return;
    try {
      dismissClip(d.urlDisplay);
      await Clipboard.setStringAsync(d.urlDisplay);
      haptic('done');
      showNotice({ message: LINK_COPIED_TEXT }, 2500);
    } catch {
      showNotice({ message: notices.browser.linkCopyFailed });
    }
  }, [d, showNotice]);

  // The shared flow clock, the same record the card reads.
  const flow = useFlowClock(id ?? '', d?.state === 'downloading', d?.downBps ?? 0);

  if (!id || !d) {
    // The missing state: never a blank page or a crash.
    return (
      <Screen title="Download" onBack={goBack}>
        <EmptyBlock
          icon="warning"
          error
          title={empty.detail.downloadNotFound.title}
          body={empty.detail.downloadNotFound.body}
          primary={{ label: 'Back to transfers', onPress: goBack }}
        />
      </Screen>
    );
  }

  const heldItem = { finished: d.state === 'finished', paused: d.state === 'paused', queued: d.state === 'queued', downloading: d.state === 'downloading', pausedBy: d.pausedBy };
  const showWhy = reasonsForItem(heldItem, blockCtx.blocks ?? [], blockCtx.queueLimit).length > 0;
  const all = downloadActions(d, blockCtx);
  // "Why it's paused" carries each rule's own settings button, so the generic one is not repeated.
  // Remove lives in the menu, except for a file deleted outside Maglev: then Remove from list is one of the two choices.
  const mainActions = all.filter((a) => (a.kind !== 'remove' || d.fileMissing) && a.kind !== 'newLink' && !(showWhy && a.kind === 'openNetworkSettings' && a.route));
  const headerAction = all.find((a) => a.kind === 'pause' || a.kind === 'resume') ?? null;
  const caption = downloadCaption(d, blockCtx);
  const status = downloadStatus(d, undefined, blockCtx, flow);
  const situation = linkSituation(d, flow);
  const whyModel =
    situation === 'connecting' || situation === 'waiting'
      ? linkWhy({ situation, host: sourceHost(d.urlDisplay), resumable: d.resumable, quietMs: flow.quietMs, lastDataAgoMs: flow.lastDataAgoMs })
      : null;
  const unknownSize = isSizeUnknown(d);
  const frac = unknownSize ? 0 : downloadProgress(d);
  // Same rule as the card: an unfinished download never reads 100%.
  const rounded = Math.round(frac * 100);
  const percent = unknownSize ? '—' : `${d.state === 'finished' ? rounded : Math.min(99, rounded)}%`;
  const tint = toneColor(status.tone, colors);
  const limit = d.downLimitBps;
  const limitText = limit > 0 ? formatLimit(limit) : 'No limit';
  const subtitles = downloadEntryMode(d, subtitleAvail);
  const subtitleRow = downloadRowFacts(d, subtitleAvail);
  const copy = removeCopy(d);
  const finished = d.state === 'finished';
  // Share and the big Open need the file; a file deleted outside Maglev offers Download again and Remove from list instead.
  const fileThere = finished && !d.fileMissing;
  const problem = needsNewLink(d) ? linkProblem(d) : null;
  const updating = !problem && linkOpen && d.state === 'paused';
  const offerUpdate = !problem && !updating && canUpdateLink(d);
  const fromPage = canOpenPageForLink(d);
  const host = sourceHost(d.urlDisplay);

  const removeNow = (deleteFiles: boolean) => {
    setRemoveStep('closed');
    void actions.remove(d.id, deleteFiles);
    // Remove: after removing, go back.
    goBack();
  };

  const headerActions = (
    <>
      {headerAction ? (
        <IconButton
          icon={headerAction.icon}
          accessibilityLabel={headerAction.label}
          onPress={() => actions.run(d, headerAction)}
          testID="download-header-action"
        />
      ) : null}
      <IconButton icon="more" accessibilityLabel="More options" onPress={() => setMoreOpen(true)} testID="download-more" />
    </>
  );

  return (
    <Screen
      onBack={goBack}
      actions={headerActions}
      scroll
      contentStyle={styles.content}
      testID="download-page"
    >
      {/* The whole name, under back and the actions. It is the page's heading, and says the state too, as the header did. */}
      <View style={styles.nameRow}>
        <LongName name={d.name} heading accessibilityLabel={`${d.name}, ${status.text}`} testID="detail-name" />
      </View>

      {/* Progress card: the state in the card's words and colour, the percent, then the bar. */}
      <ProgressCard
        badge={<ProgressBadge label={status.lead} tint={tint} />}
        percent={percent}
        progress={frac}
        tone={barTone(d)}
        barLabel="Download progress"
        accessibilityLabel={`${status.lead}, ${unknownSize ? downloadProgressLabel(d) : percent}`}
      >
        {/* Compact, downloading: "↓ speed · time left" under the bar; no line in any other state. */}
        {compact && d.state === 'downloading' ? <CompactLine down={d.downBps} etaSecs={d.eta >= 0 ? d.eta : undefined} /> : null}
      </ProgressCard>

      {/* The one-line hint while a download that can't resume is running. */}
      {/* Only while connecting or waiting; it carries that hint itself when the link can't resume. */}
      {whyModel ? <WhyStuck model={whyModel} /> : null}

      {/* The Subtitles row, right under the why block. */}
      {subtitleRow.show ? (
        <SubtitlesRow
          requestKey={`d:${d.id}`}
          started={subtitleRow.started}
          canOpenSheet={subtitleRow.canOpenSheet}
          onOpenSheet={(start) => {
            const t = actions.findSubtitles(d);
            if (!t) return;
            setSubtitleStart(start);
            setSubtitleTarget(t);
          }}
          onSeeAll={() => undefined}
        />
      ) : null}
      {d.state === 'downloading' && !d.resumable && !whyModel?.note ? <Text style={[styles.hint, styles.hintTight]}>{CANT_RESUME_HINT}</Text> : null}

      {d.notice ? (
        <View style={styles.block}>
          <Banner tone="info" title={d.notice} />
        </View>
      ) : null}
      {showWhy ? (
        <View style={styles.block}>
          <WhyHeld item={heldItem} blocks={blockCtx.blocks ?? []} queueLimit={blockCtx.queueLimit} />
        </View>
      ) : null}
      {d.state === 'paused' && d.pausedBy === 'wifi_only' ? <Text style={[styles.hint, styles.block]}>{WIFI_ANYWAY_NOTE}</Text> : null}
      {caption ? <Text style={[styles.hint, styles.block]}>{caption}</Text> : null}

      {/* Link problem: "Why it stopped" in WhyHeld's style, then the field and Paste / Update link.
          Update link on a paused download shows the same field without the why. */}
      {problem || updating ? (
        <View style={styles.block}>
          {problem ? (
            <View style={styles.why} testID="why-stopped">
              <Text style={styles.whyHeading} accessibilityRole="header">
                Why it stopped
              </Text>
              <View style={styles.whyItem}>
                <Text style={styles.whyTitle}>{problem.title}</Text>
                <Text style={styles.whyBody}>{problem.body}</Text>
              </View>
            </View>
          ) : null}
          <View style={problem ? styles.linkBox : styles.stack}>
            <TextField
              label={RELINK.fieldLabel}
              value={link}
              onChangeText={(t) => {
                setLink(t);
                setLinkError(null);
                setChoice(null);
              }}
              placeholder="https://…"
              mono
              returnKeyType="go"
              onSubmitEditing={() => {
                if (!choice && !busy) void applyLink(link);
              }}
              error={linkError ?? undefined}
              accessibilityLabel="New link"
            />
            <View style={styles.row}>
              <View style={styles.half}>
                <Button label="Paste" icon="clipboard" variant="secondary" fullWidth loading={busy} onPress={() => void pasteLink()} />
              </View>
              <View style={styles.half}>
                <Button label={RELINK.update} fullWidth disabled={!link.trim() || busy || choice != null} onPress={() => void applyLink(link)} />
              </View>
            </View>
            {choice && d.state === 'paused' ? <RelinkChoice message={choice.message} link={choice.url} busy={busy} onKeep={keepOldLink} onStartOver={() => void startOver()} /> : null}
            {fromPage && !choice ? <Button label={RELINK.fromPage} icon="external" variant="secondary" fullWidth disabled={busy} onPress={linkFromPage} /> : null}
            {updating && !choice ? <Button label="Cancel" variant="ghost" fullWidth disabled={busy} onPress={keepOldLink} /> : null}
          </View>
        </View>
      ) : null}

      {/* Main buttons: downloadActions in the sheet's order, first primary; a finished file reads like the torrent's DoneActions. */}
      <View style={[styles.block, styles.stack]}>
        {mainActions.map((a, i) => (
          <Button
            key={a.kind}
            label={a.label}
            icon={a.icon}
            variant={i === 0 ? 'primary' : 'secondary'}
            size={finished && i === 0 ? 'lg' : undefined}
            fullWidth
            onPress={() => (a.kind === 'remove' ? removeNow(false) : actions.run(d, a))}
          />
        ))}
        {offerUpdate ? <Button label={RELINK.update} icon="link" variant="secondary" fullWidth onPress={() => void startUpdateLink()} /> : null}
        {fileThere ? (
          <View style={styles.row}>
            <View style={styles.half}>
              <Button label="Share" icon="share" variant="secondary" fullWidth onPress={() => actions.share(d.id)} />
            </View>
            <View style={styles.half}>
              <Button label="Open folder" icon="folder" variant="secondary" fullWidth onPress={() => actions.openFolder(d.id)} />
            </View>
          </View>
        ) : (
          <Button label="Open folder" icon="folder" variant="secondary" fullWidth onPress={() => actions.openFolder(d.id)} />
        )}
      </View>

      {/* Stats. Compact leaves the boxes and the Timing row out; Detailed shows them. */}
      {!compact ? (
        <View style={styles.block}>
          <DownloadStats download={d} />
        </View>
      ) : null}

      {/* Rows */}
      <View style={[styles.block, styles.stack]}>
        <ListRow
          title="Source"
          value={host}
          icon="link"
          onPress={() => void copyLink()}
          accessibilityLabel={`Source ${host}. Copies the link.`}
          testID="download-source"
        />
        {d.folder ? (
          <ListRow
            title="Saved to"
            value={friendlyPath(d.folder)}
            icon="folder"
            onPress={() => actions.openFolder(d.id)}
            accessibilityLabel={`Saved to ${friendlyPath(d.folder)}. Opens the folder.`}
          />
        ) : null}
        <TimeRows addedAt={d.addedAt} finishedAt={d.finishedAt} />
        {/* In Compact the Speed limit row moves into the ⋮ menu. Detailed keeps the row. */}
        {!compact ? (
          <ListRow
            title="Speed limit"
            icon="speed-limit"
            value={limitText}
            onPress={() => setLimitOpen(true)}
            accessibilityLabel={`Speed limit, ${limitText}. Opens the speed limit options.`}
          />
        ) : null}
        {subtitles !== 'hidden' ? (
          <ListRow
            title={FIND_SUBTITLES}
            subtitle={entrySubtitle(subtitles)}
            icon="file-doc"
            disabled={subtitles !== 'enabled'}
            onPress={() => {
              const t = actions.findSubtitles(d);
              if (t) setSubtitleTarget(t);
            }}
          />
        ) : null}
      </View>

      {/* Header menu: Remove…. Compact adds Speed limit… above it. */}
      <Sheet visible={moreOpen} onClose={() => setMoreOpen(false)} title={d.name}>
        {compact ? (
          <ListRow
            title="Speed limit…"
            icon="speed-limit"
            value={limitText}
            onPress={() => {
              setMoreOpen(false);
              afterSheetCloses(() => setLimitOpen(true));
            }}
            accessibilityLabel={`Speed limit, ${limitText}. Opens the speed limit options.`}
          />
        ) : null}
        <ListRow
          title="Remove…"
          icon="trash"
          destructive
          onPress={() => {
            setMoreOpen(false);
            afterSheetCloses(() => setRemoveStep('choose'));
          }}
        />
      </Sheet>
      {/* The sheet's copy and two-step confirm, unchanged. */}
      <Sheet visible={removeStep === 'choose'} onClose={() => setRemoveStep('closed')} title="Remove download">
        <View style={styles.stack}>
          <Text style={styles.hint}>{copy.subtitle}</Text>
          <Button label={copy.keepLabel} variant="secondary" fullWidth onPress={() => removeNow(false)} />
          {copy.canDelete ? (
            <Button
              label={copy.deleteLabel}
              variant="danger"
              icon="trash"
              fullWidth
              onPress={() => {
                setRemoveStep('closed');
                afterSheetCloses(() => setRemoveStep('confirmDelete'));
              }}
            />
          ) : null}
          <Button label="Cancel" variant="ghost" fullWidth onPress={() => setRemoveStep('closed')} />
        </View>
      </Sheet>
      <Sheet
        visible={removeStep === 'confirmDelete'}
        onClose={() => setRemoveStep('closed')}
        title={finished ? 'Delete the file?' : 'Delete the partial file?'}
        subtitle={d.downloaded > 0 ? `This permanently deletes ${formatBytes(d.downloaded)} from your device.` : 'This removes the download.'}
      >
        <View style={styles.stack}>
          <Button label="Delete" variant="danger" icon="trash" fullWidth onPress={() => removeNow(true)} />
          <Button label="Cancel" variant="ghost" fullWidth onPress={() => setRemoveStep('closed')} />
        </View>
      </Sheet>
      <SpeedLimitSheet visible={limitOpen} mode="download" onClose={() => setLimitOpen(false)} limits={{ downBps: limit, upBps: 0 }} onChange={(l) => actions.setLimit(d.id, l.downBps)} />
      <SubtitleSheet
        target={subtitleTarget}
        initial={subtitleStart}
        onClose={() => {
          setSubtitleTarget(null);
          setSubtitleStart('results');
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
    stack: { gap: spacing.sm },
    row: { flexDirection: 'row', gap: spacing.sm },
    half: { flex: 1 },
    hint: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    hintTight: { marginTop: -spacing.xs, marginBottom: spacing.md },
    // Same look as WhyHeld: a heading, then each reason's title and text. No side stripe.
    why: { gap: spacing.md },
    whyHeading: { ...type.heading, fontSize: type.size.xl, color: c.text },
    whyItem: { gap: 2 },
    whyTitle: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    whyBody: { ...type.body, fontSize: type.size.md, color: c.textMuted, lineHeight: 18 },
    linkBox: { gap: spacing.sm, marginTop: spacing.md },
  });
