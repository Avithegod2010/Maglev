import React, { memo, useEffect, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import type { MetadataFile } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { formatBytes } from '../../constants/format';
import { addTorrentSpaceCopy } from '../../constants/copy';
import { fileGlyph } from '../../utils/fileKind';
import { PixelIcon } from '../PixelIcon';
import { PressableScale } from '../ui';
import { Checkbox } from '../detail/Checkbox';
import { FILE_SLIDE_MS, FILE_SLIDE_PX, FILE_SLIDE_STEPS, fileStaggerDelay, stepped } from '../../constants/touches';
import { useMotion } from '../ui/useMotion';

interface Props {
  file: MetadataFile;
  checked: boolean;
  /** "Download first" priority. */
  /** Left out where there is no priority (a file picked on a debrid service). */
  first?: boolean;
  onToggle: (index: number, next: boolean) => void;
  /** Long-press opens the priority sheet. Left out where there is none. */
  onLongPress?: (index: number) => void;
  /** The selection does not fit, and unticking this file alone would fix that. */
  fitsIfUnticked?: boolean;
  /** Set only while the list is arriving: this row's place in it. The first rows slide in one after another. */
  arrivalIndex?: number;
}

function AddFileRowBase({ file, checked, first, onToggle, onLongPress, fitsIfUnticked = false, arrivalIndex }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const m = useMotion();
  const delay = arrivalIndex === undefined || m.disabled ? null : fileStaggerDelay(arrivalIndex);
  // Plays once, when the row mounts as the file list arrives: 3 hard steps, 150 ms, 20 ms after the row above.
  const t = useSharedValue(delay === null ? 1 : 0);
  useEffect(() => {
    if (delay !== null) t.value = withDelay(delay, withTiming(1, { duration: FILE_SLIDE_MS, easing: Easing.linear }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const slide = useAnimatedStyle(() => {
    const k = stepped(t.value, FILE_SLIDE_STEPS);
    return { opacity: k, transform: [{ translateX: -FILE_SLIDE_PX * (1 - k) }] };
  });
  return (
    <Animated.View style={slide}>
    <View style={[styles.row, !checked && styles.rowSkipped]}>
      <Checkbox
        checked={checked}
        onChange={(next) => onToggle(file.index, next)}
        accessibilityLabel={`Include ${file.path}, ${formatBytes(file.length)}`}
      />
      <PressableScale
        style={styles.press}
        scaleTo={0.99}
        onPress={() => onToggle(file.index, !checked)}
        onLongPress={onLongPress ? () => onLongPress(file.index) : undefined}
        accessibilityRole="button"
        accessibilityLabel={`${file.path}, ${formatBytes(file.length)}`}
        accessibilityHint={onLongPress ? 'Press and hold to change priority' : undefined}
      >
        <PixelIcon name={fileGlyph(file.path)} size={20} color={checked ? colors.textMuted : colors.textFaint} />
        <View style={styles.body}>
          <Text style={[styles.name, !checked && styles.off]} numberOfLines={1} ellipsizeMode="middle">
            {file.path}
          </Text>
          <Text style={styles.size}>{checked ? formatBytes(file.length) : `Skipped · ${formatBytes(file.length)}`}</Text>
          {checked && fitsIfUnticked ? <Text style={styles.hint}>{addTorrentSpaceCopy.skipToFit}</Text> : null}
        </View>
        {first && checked ? (
          <View style={styles.chip}>
            <PixelIcon name="priority-first" size={16} color={colors.firstFg} />
            <Text style={styles.chipText}>First</Text>
          </View>
        ) : null}
      </PressableScale>
    </View>
    </Animated.View>
  );
}

export const AddFileRow = memo(AddFileRowBase);

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 56,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      marginBottom: spacing.sm,
      paddingLeft: spacing.xs,
    },
    rowSkipped: { backgroundColor: 'transparent', borderStyle: 'dashed', opacity: 0.6 },
    press: {
      flex: 1,
      minHeight: touch.min,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingRight: spacing.md,
      paddingVertical: spacing.sm,
    },
    body: { flex: 1 },
    name: { ...type.mono, fontSize: type.size.md, color: c.text },
    off: { color: c.textMuted },
    size: { ...type.mono, fontSize: type.size.xs, color: c.textMuted, marginTop: 2 },
    hint: { ...type.body, fontSize: type.size.xs, color: c.accentText, marginTop: 2 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      borderWidth: 1,
      borderColor: c.firstBorder,
      backgroundColor: c.firstBg,
      borderRadius: radius.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    chipText: { ...type.mono, fontSize: type.size.xs, color: c.firstFg },
  });
