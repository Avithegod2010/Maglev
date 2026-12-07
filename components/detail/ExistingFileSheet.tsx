import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { maglevEngine, type DownloadSnapshot, type ExistingAnswer } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useEngineActions } from '../../context/EngineContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { existingFile as C, existingFilesCopy } from '../../constants/copy';
import { formatBytes } from '../../constants/format';
import { Button, Sheet } from '../ui';

/** One row of a part: its label and how far it got, 0 to 100. */
export function partRows(d: DownloadSnapshot): { label: string; percent: number }[] {
  const tracks = d.existing?.tracks ?? [];
  return tracks.map((t) => ({
    label: t.role === 'video' ? C.part.picture : t.role === 'audio' ? C.part.sound : C.part.whole,
    percent: t.total > 0 ? Math.min(100, Math.floor((t.done / t.total) * 100)) : 0,
  }));
}

/** Which button leads: a checked file keeps by default; one Maglev can't check asks to download again first. */
export function finishedOrder(d: DownloadSnapshot): ('keep' | 'again')[] {
  return d.existing?.checked ? ['keep', 'again'] : ['again', 'keep'];
}

function finishedLine(d: DownloadSnapshot): string {
  const e = d.existing!;
  const bits = [d.name];
  if (e.checked && e.height) bits.push(C.height(e.height));
  if (e.size) bits.push(formatBytes(e.size));
  return bits.join(' · ');
}

function finishedDetails(d: DownloadSnapshot): string {
  const e = d.existing!;
  if (e.checked) return e.height || e.durationSecs ? C.finished.detailsVideo : C.finished.detailsLink;
  return e.own ? C.finished.detailsOwn : C.finished.detailsOther;
}

/**
 * The sheet on a download's page when a file with the wanted name is already in the folder: a finished file (Keep file or
 * Download again) or Maglev's own part of this link or video (Continue or Start over). Nothing changes until a button is
 * pressed; Not now leaves the download held, and the page's card still says "Already here · choose".
 */
export function ExistingFileSheet({ download: d }: { download: DownloadSnapshot }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useEngineActions();
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const e = d.existing;
  if (!e) return null;
  const answer = async (a: ExistingAnswer) => {
    setBusy(true);
    const res = await maglevEngine.resolveExistingDownload(d.id, a);
    setBusy(false);
    if (!res.ok) showNotice({ message: C.failed });
    // Keep on another app's file removes the row: say what happened, since nothing is left to look at.
    else if (a === 'keep' && !e.own) showNotice({ message: C.keptNotice });
  };
  // Another app's part: Maglev needs the folder first. The picker opens where the engine says until a folder that
  // holds the download's is allowed, or the person backs out.
  const continueOther = async () => {
    setBusy(true);
    try {
      let res = await maglevEngine.takeOverDownload(d.id, d.folder, null);
      while (res.ok && res.needsFolder) {
        if (res.wrongFolder) showNotice({ message: existingFilesCopy.filesHere.pickFolder(d.folder.split('/').pop() ?? d.folder) });
        const picked = await maglevEngine.pickFolder(res.pickAt ?? null);
        if ('cancelled' in picked || !picked.uri) return;
        res = await maglevEngine.takeOverDownload(d.id, d.folder, picked.uri);
      }
      if (!res.ok) showNotice({ message: C.failed });
    } catch {
      showNotice({ message: C.failed });
    } finally {
      setBusy(false);
    }
  };
  const part = e.kind === 'part';
  return (
    <Sheet visible={!dismissed} onClose={() => setDismissed(true)} title={part ? C.part.title : e.checked ? C.finished.titleChecked : C.finished.titleUnchecked} testID="existing-file-sheet">
      <View style={styles.stack}>
        {part ? (
          partRows(d).map((r) => (
            <View key={r.label} style={styles.row} accessible accessibilityLabel={`${r.label}, ${C.percent(r.percent)}`}>
              <Text style={styles.label}>{r.label}</Text>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${r.percent}%` }]} />
              </View>
              <Text style={styles.pct}>{C.percent(r.percent)}</Text>
            </View>
          ))
        ) : (
          <Text style={styles.line} numberOfLines={2}>
            {finishedLine(d)}
          </Text>
        )}
        <DetailsRow text={part ? (e.own ? C.part.details : C.part.detailsOther) : finishedDetails(d)} />
        {part ? (
          <>
            <Button label={C.part.continue} fullWidth loading={busy} onPress={() => void (e.own ? answer('continue') : continueOther())} testID="existing-continue" />
            <Button label={C.part.startOver} variant="secondary" fullWidth disabled={busy} onPress={() => void answer('start_over')} testID="existing-start-over" />
          </>
        ) : (
          finishedOrder(d).map((a, i) => (
            <Button
              key={a}
              label={a === 'keep' ? C.finished.keep : C.finished.again}
              variant={i === 0 ? 'primary' : 'secondary'}
              fullWidth
              loading={busy && i === 0}
              disabled={busy && i !== 0}
              onPress={() => void answer(a)}
              testID={`existing-${a}`}
            />
          ))
        )}
        <Button label={C.notNow} variant="ghost" fullWidth disabled={busy} onPress={() => setDismissed(true)} />
      </View>
    </Sheet>
  );
}

/** The closed-by-default Details row. */
function DetailsRow({ text }: { text: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Button label={C.details} variant="ghost" onPress={() => setOpen((v) => !v)} />
      {open ? <Text style={styles.details}>{text}</Text> : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    stack: { gap: spacing.md },
    line: { ...type.body, fontSize: type.size.md, color: c.text },
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    label: { ...type.body, fontSize: type.size.sm, color: c.text, width: 72 },
    track: { flex: 1, height: 6, borderRadius: radius.sm, backgroundColor: c.surface, overflow: 'hidden' },
    fill: { height: 6, backgroundColor: c.accent },
    pct: { ...type.body, fontSize: type.size.sm, color: c.textMuted, width: 44, textAlign: 'right' },
    details: { ...type.body, fontSize: type.size.sm, color: c.textMuted, paddingHorizontal: spacing.sm },
  });
