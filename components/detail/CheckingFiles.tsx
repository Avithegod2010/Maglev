import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { formatBytes } from '../../constants/format';
import { existingFilesCopy } from '../../constants/copy';
import { PixelIcon } from '../PixelIcon';
import { Button, ProgressBar } from '../ui';
import type { CheckPage, CheckRowState } from './existingFiles';

interface Props {
  page: CheckPage;
  /** Shown while another app's files are taken over: drops the copy in flight; their files stay as they were. */
  onCancel?: () => void;
}

const STATE_ICON: Record<CheckRowState, 'check' | 'close' | 'clock' | 'minus'> = { ready: 'check', different: 'close', checking: 'clock', waiting: 'minus' };
const STATE_WORD: Record<CheckRowState, string> = {
  ready: existingFilesCopy.checking.ready,
  different: existingFilesCopy.checking.different,
  checking: existingFilesCopy.checking.checking,
  waiting: existingFilesCopy.checking.waiting,
};

/**
 * The checking page, one row per file that was already in the folder: ready, different, being checked (with its own
 * small bar) or waiting. Files that weren't there fold into one row. The numbers come from existingFiles.ts.
 */
export function CheckingFiles({ page, onCancel }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const tint = (s: CheckRowState) => (s === 'ready' ? colors.success : s === 'different' ? colors.danger : colors.textMuted);
  return (
    <View style={styles.wrap} testID="checking-files">
      <Text style={styles.title} accessibilityRole="header">
        {existingFilesCopy.checking.title}
      </Text>
      <ProgressBar progress={page.bar.fraction} tone="download" accessibilityLabel={page.bar.text} />
      <Text style={styles.barText}>{page.bar.text}</Text>
      {page.rows.map((r) => (
        <View key={r.index} style={styles.row} accessible accessibilityLabel={`${r.name}, ${formatBytes(r.bytes)}, ${STATE_WORD[r.state]}`}>
          <PixelIcon name={STATE_ICON[r.state]} size={20} color={tint(r.state)} />
          <View style={styles.rowBody}>
            <Text style={styles.name} numberOfLines={1}>
              {r.name}
            </Text>
            {r.state === 'checking' ? <ProgressBar progress={r.fraction ?? 0} tone="download" decorative /> : null}
          </View>
          <Text style={styles.size}>{formatBytes(r.bytes)}</Text>
        </View>
      ))}
      {page.notHere > 0 ? (
        <View style={styles.row} accessible accessibilityLabel={`${existingFilesCopy.checking.notHere(page.notHere)}, ${existingFilesCopy.checking.toDownload}`}>
          <PixelIcon name="arrow-down" size={20} color={colors.textMuted} />
          <View style={styles.rowBody}>
            <Text style={styles.name}>{existingFilesCopy.checking.toDownload}</Text>
          </View>
          <Text style={styles.size}>{existingFilesCopy.checking.notHere(page.notHere)}</Text>
        </View>
      ) : null}
      {onCancel ? <Button label={existingFilesCopy.checking.cancel} variant="secondary" fullWidth onPress={onCancel} testID="checking-cancel" /> : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { gap: spacing.sm, paddingVertical: spacing.sm },
    title: { ...type.heading, fontSize: type.size.xl, color: c.text },
    barText: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      backgroundColor: c.surfaceRaised,
    },
    rowBody: { flex: 1, gap: spacing.xs },
    name: { ...type.body, fontSize: type.size.base, color: c.text },
    size: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
  });
