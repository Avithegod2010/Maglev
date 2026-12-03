import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { FreeSpace } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { addTorrentFilterCopy, addTorrentSpaceCopy } from '../../constants/copy';
import { formatBytes } from '../../constants/format';
import type { AdmissionOutcome } from '../../utils/admission';
import { overBytes, roomBytes, showLimitBar } from '../../utils/addSpace';
import { PixelIcon } from '../PixelIcon';
import { Button } from '../ui';

interface Props {
  selectedCount: number;
  fileCount: number;
  selectedBytes: number;
  totalBytes: number;
  /** `admit()` for the current selection, or null while free space is unknown or nothing is ticked. */
  admission: AdmissionOutcome | null;
  /** What the user's other unfinished downloads still need; it changes the wording, not the maths. */
  pendingNeed: number;
  stagingFactor: number;
  free: FreeSpace | null;
  /** Filter state: the match count shows only while the filter box has text. */
  hasFileQuery: boolean;
  matchCount: number;
  allDisabled: boolean;
  noneDisabled: boolean;
  onAll: () => void;
  onNone: () => void;
  onBiggestFirst: () => void;
}

/**
 * One card for the file selection: how many are ticked, All and None, and whether the pick fits on the phone.
 * A torrent that fits whole gets one quiet line. Only when the whole torrent would not fit does a bar appear.
 */
export function SelectionCard({
  selectedCount,
  fileCount,
  selectedBytes,
  totalBytes,
  admission,
  pendingNeed,
  stagingFactor,
  free,
  hasFileQuery,
  matchCount,
  allDisabled,
  noneDisabled,
  onAll,
  onNone,
  onBiggestFirst,
}: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const c = addTorrentFilterCopy;
  const t = addTorrentSpaceCopy;
  const staging = free?.mode === 'staging';
  const doesntFit = admission?.result === 'DoesntFit';
  const room = admission ? roomBytes(admission, stagingFactor) : 0;
  const bar = admission ? showLimitBar(totalBytes, admission, stagingFactor) : false;
  const afterOthers = pendingNeed > 0;

  let verdict: { text: string; tone: 'ok' | 'warn' | 'bad' } | null = null;
  if (admission) {
    if (doesntFit) verdict = { text: t.over(formatBytes(overBytes(selectedBytes, room)), afterOthers), tone: 'bad' };
    else if (admission.result === 'Tight') verdict = { text: t.tight(formatBytes(admission.leftAfter), afterOthers), tone: 'warn' };
    else verdict = { text: t.fits(formatBytes(admission.leftAfter), afterOthers), tone: 'ok' };
  }
  const toneColor = verdict?.tone === 'bad' ? colors.danger : verdict?.tone === 'warn' ? colors.warning : colors.textMuted;

  return (
    <View style={styles.card}>
      <View style={styles.selectRow}>
        <View style={styles.summary}>
          <Text style={styles.count}>{t.selected(selectedCount, fileCount)}</Text>
          {hasFileQuery ? (
            <Text style={styles.count}>
              {matchCount} {matchCount === 1 ? c.match : c.matches}
            </Text>
          ) : null}
        </View>
        <View style={styles.actions}>
          <Button
            label="All"
            variant="ghost"
            disabled={allDisabled}
            accessibilityLabel={hasFileQuery ? c.selectAllMatching : c.selectAll}
            onPress={onAll}
          />
          <Button
            label="None"
            variant="ghost"
            disabled={noneDisabled}
            accessibilityLabel={hasFileQuery ? c.deselectAllMatching : c.deselectAll}
            onPress={onNone}
          />
        </View>
      </View>

      {admission && bar ? (
        <LimitBar
          colors={colors}
          totalBytes={totalBytes}
          selectedBytes={selectedBytes}
          room={room}
          label={t.barLabel(formatBytes(selectedBytes), formatBytes(room), doesntFit)}
          left={t.picked(formatBytes(selectedBytes))}
          right={t.roomFor(formatBytes(room))}
        />
      ) : null}

      {verdict ? (
        <View style={styles.verdictRow}>
          <View style={styles.verdict}>
            <PixelIcon name={verdict.tone === 'ok' ? 'check' : 'warning'} size={20} color={verdict.tone === 'ok' ? colors.accentText : toneColor} />
            <Text style={[styles.verdictText, { color: verdict.tone === 'ok' ? colors.textMuted : toneColor }]}>{verdict.text}</Text>
          </View>
          {doesntFit ? (
            <Button label={t.biggestFirst} variant="ghost" accessibilityLabel={t.biggestFirstHint} onPress={onBiggestFirst} />
          ) : null}
        </View>
      ) : null}

      {staging && free ? (
        <View style={styles.staging}>
          <View style={styles.stagingRow}>
            <Text style={styles.stagingLabel}>{t.stagingMaglev}</Text>
            <Text style={styles.stagingValue}>{t.stagingFree(formatBytes(free.freeBytes))}</Text>
          </View>
          {free.targetFreeBytes != null ? (
            <View style={styles.stagingRow}>
              <Text style={styles.stagingLabel}>{t.stagingTarget}</Text>
              <Text style={styles.stagingValue}>{t.stagingFree(formatBytes(free.targetFreeBytes))}</Text>
            </View>
          ) : null}
          <Text style={styles.note}>{t.stagingNote}</Text>
        </View>
      ) : null}
    </View>
  );
}

interface BarProps {
  colors: ThemeColors;
  totalBytes: number;
  selectedBytes: number;
  room: number;
  /** Spoken in one go; the drawn parts are hidden from the screen reader. */
  label: string;
  left: string;
  right: string;
}

/**
 * A bar as long as the whole torrent, with a flag where the phone runs out of room. The picked part up to the flag
 * is the accent colour and anything picked past it is the danger colour. It measures the torrent, not progress:
 * nothing about it moves while downloading, and the unpicked part stays empty.
 */
function LimitBar({ colors, totalBytes, selectedBytes, room, label, left, right }: BarProps) {
  const styles = useMemo(() => makeBarStyles(colors), [colors]);
  const pct = (bytes: number) => `${Math.max(0, Math.min(1, totalBytes > 0 ? bytes / totalBytes : 0)) * 100}%` as const;
  const within = Math.min(selectedBytes, room);
  return (
    <View style={styles.wrap} accessible accessibilityRole="image" accessibilityLabel={label}>
      <View style={styles.area} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={styles.track}>
          <View style={[styles.fill, { width: pct(within), backgroundColor: colors.accent }]} />
          {selectedBytes > room ? (
            <View style={[styles.fill, { left: pct(room), width: pct(selectedBytes - room), backgroundColor: colors.danger }]} />
          ) : null}
        </View>
        <View style={[styles.pole, { left: pct(room) }]}>
          <View style={styles.pennant} />
        </View>
      </View>
      <View style={styles.labels} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Text style={styles.label}>{left}</Text>
        <View style={styles.roomLabel}>
          <View style={styles.glyphPole}>
            <View style={styles.glyphPennant} />
          </View>
          <Text style={[styles.label, { color: colors.text }]}>{right}</Text>
        </View>
      </View>
    </View>
  );
}

const makeBarStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { gap: spacing.xs, paddingTop: spacing.xs, paddingRight: spacing.sm },
    // design-exception: the bar and flag are drawn on the 2 px pixel grid, so their sizes are raw numbers
    area: { height: 14, marginVertical: spacing.xs },
    track: {
      ...StyleSheet.absoluteFill,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surfaceRaised,
      borderRadius: 2,
      overflow: 'hidden',
    },
    fill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
    pole: { position: 'absolute', top: -6, bottom: -4, width: 2, marginLeft: -1, backgroundColor: c.text },
    pennant: { position: 'absolute', left: 2, top: 0, width: 6, height: 6, backgroundColor: c.text },
    labels: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
    label: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    roomLabel: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    glyphPole: { width: 8, height: 10, borderLeftWidth: 2, borderLeftColor: c.text },
    glyphPennant: { position: 'absolute', left: 0, top: 0, width: 6, height: 6, backgroundColor: c.text },
  });

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.lg,
      paddingLeft: spacing.lg,
      paddingRight: spacing.sm,
      paddingBottom: spacing.md,
      gap: spacing.sm,
    },
    selectRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.sm },
    summary: { flexShrink: 1, gap: spacing.xs, paddingTop: spacing.sm },
    count: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    actions: { flexDirection: 'row' },
    verdictRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.xs, paddingRight: spacing.sm },
    verdict: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, minWidth: 160 },
    verdictText: { ...type.body, flex: 1, fontSize: type.size.md },
    staging: { gap: spacing.xs, paddingRight: spacing.sm },
    stagingRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
    stagingLabel: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    stagingValue: { ...type.mono, fontSize: type.size.sm, color: c.text },
    note: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
  });
