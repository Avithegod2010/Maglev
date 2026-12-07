import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { PixelIcon } from '../PixelIcon';
import { Button, ProgressBar, Sheet } from '../ui';
import { Collapsible } from '../assistant/Collapsible';
import type { ExistingSheet, SheetButtonId, SheetLine } from './existingFiles';

interface Props {
  /** What to say; null closes the sheet. Built by components/detail/existingFiles.ts. */
  sheet: ExistingSheet | null;
  onClose: () => void;
  onButton: (id: SheetButtonId) => void;
  /** A reason the last answer didn't go through, shown under the buttons. */
  error?: string | null;
  /** Disables the buttons while an answer is on its way. */
  busy?: boolean;
}

const LINE_ICON: Record<SheetLine['icon'], 'folder' | 'check' | 'about' | 'close'> = { folder: 'folder', check: 'check', info: 'about', close: 'close' };

/**
 * One sheet for every "files already here" question: a torrent's files from another app, files that differ, files
 * Maglev can't use, and the same for file links and videos. The words come from existingFiles.ts; this only draws
 * them: a title, at most one line, rows or a bar, Details (closed), then short buttons, the primary one first.
 */
export function ExistingFilesSheet({ sheet, onClose, onButton, error, busy }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Details start closed for every new question.
  useEffect(() => setDetailsOpen(false), [sheet?.title]);
  return (
    <Sheet visible={!!sheet} onClose={onClose} title={sheet?.title ?? ''} testID="existing-files-sheet">
      {sheet?.line ? (
        <View style={styles.line}>
          <PixelIcon name={LINE_ICON[sheet.line.icon]} size={20} color={sheet.line.icon === 'check' ? colors.success : colors.textMuted} />
          <Text style={styles.lineText}>{sheet.line.text}</Text>
        </View>
      ) : null}
      {sheet?.bar ? (
        <View style={styles.bar}>
          <ProgressBar progress={sheet.bar.percent / 100} tone="paused" accessibilityLabel={sheet.bar.text} />
          <Text style={styles.lineText}>{sheet.bar.text}</Text>
        </View>
      ) : null}
      {sheet?.rows?.map((row, i) => (
        <View key={`${i}:${row.label}`} style={styles.row}>
          <PixelIcon
            name={row.state === 'different' ? 'close' : row.state === 'done' ? 'check' : 'clock'}
            size={20}
            color={row.state === 'different' ? colors.danger : row.state === 'done' ? colors.success : colors.textMuted}
          />
          <Text style={styles.rowText} numberOfLines={1}>
            {row.label}
          </Text>
          {row.state === 'bar' && row.percent != null ? <Text style={styles.rowPct}>{Math.floor(row.percent)}%</Text> : null}
        </View>
      ))}
      {sheet?.details ? (
        <Collapsible open={detailsOpen} onToggle={() => setDetailsOpen((o) => !o)} accessibilityLabel="Details" header={<Text style={styles.detailsHead}>Details</Text>}>
          <Text style={styles.details}>{sheet.details}</Text>
        </Collapsible>
      ) : null}
      <View style={styles.buttons}>
        {sheet?.buttons.map((b) => (
          <Button key={b.id} label={b.label} variant={b.variant} fullWidth disabled={busy} onPress={() => onButton(b.id)} />
        ))}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
    lineText: { ...type.mono, fontSize: type.size.base, color: c.text },
    bar: { gap: spacing.sm, marginBottom: spacing.sm },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      marginBottom: spacing.xs,
      borderRadius: radius.md,
      backgroundColor: c.surfaceRaised,
    },
    rowText: { ...type.body, flex: 1, fontSize: type.size.base, color: c.text },
    rowPct: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    detailsHead: { ...type.body, fontSize: type.size.base, color: c.textMuted },
    details: { ...type.body, fontSize: type.size.base, lineHeight: 20, color: c.textMuted, marginBottom: spacing.sm },
    buttons: { gap: spacing.sm, marginTop: spacing.md },
    error: { ...type.body, fontSize: type.size.sm, color: c.danger, marginTop: spacing.sm },
  });
