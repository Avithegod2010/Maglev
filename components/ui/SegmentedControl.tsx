import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, type, touch } from '../../constants/theme';
import { PixelIcon, type PixelIconName } from '../PixelIcon';
import { PressableScale } from './PressableScale';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  accessibilityLabel?: string;
  /** A 20 dp Pixelarticons icon before the label. */
  icon?: PixelIconName;
  /**
   * A second tap target at the end of the segment, at least 44 dp wide, with a chevron-down. The label part still picks
   * the segment; this part runs `onPress` (for example, to open a list of choices) and never changes the value.
   */
  trailing?: { onPress: () => void; accessibilityLabel: string };
}

export interface SegmentedControlProps<T extends string> {
  /** 2 to 5 options. */
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel?: string;
  testID?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  testID,
}: SegmentedControlProps<T>) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.wrap} accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel} testID={testID}>
      {options.map((o) => {
        const active = o.value === value;
        const color = active ? colors.onAccent : colors.textMuted;
        const face = (
          <>
            {o.icon ? <PixelIcon name={o.icon} size={20} color={color} /> : null}
            <Text style={[styles.label, { color }]} numberOfLines={1}>
              {o.label}
            </Text>
          </>
        );
        const main = (
          <PressableScale
            onPress={() => !active && onChange(o.value)}
            haptic={active ? false : 'select'}
            accessibilityRole="radio"
            accessibilityLabel={o.accessibilityLabel ?? o.label}
            accessibilityState={{ selected: active, checked: active }}
            containerStyle={o.trailing ? styles.mainOuter : styles.segOuter}
            style={(pressed) => [styles.face, !o.trailing && (active ? styles.active : pressed && styles.pressed)]}
          >
            {face}
          </PressableScale>
        );
        if (!o.trailing) return <React.Fragment key={o.value}>{main}</React.Fragment>;
        // The segment's background sits on a wrapper so the label and the chevron read as one selected shape.
        // collapsable={false} keeps Android from flattening the wrapper while it draws nothing: re-creating it on
        // selection could drop its corner radius, so the selected Debrid side showed square corners.
        return (
          <View key={o.value} collapsable={false} style={[styles.seg, active && styles.active]}>
            {main}
            <PressableScale
              onPress={o.trailing.onPress}
              haptic="select"
              accessibilityRole="button"
              accessibilityLabel={o.trailing.accessibilityLabel}
              containerStyle={styles.trailingOuter}
              style={styles.face}
            >
              <PixelIcon name="chevron-down" size={24} color={color} />
            </PressableScale>
          </View>
        );
      })}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: {
      flexDirection: 'row',
      height: touch.min,
      padding: 3, // design-exception: track inset 3 gives the active segment an even optical border with its radius
      gap: 3, // design-exception: track inset 3 gives the active segment an even optical border with its radius
      borderRadius: radius.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
    },
    seg: { flex: 1, flexDirection: 'row', alignItems: 'center', borderRadius: radius.sm + 1, overflow: 'hidden', backgroundColor: 'transparent' },
    segOuter: { flex: 1 },
    mainOuter: { flex: 1, alignSelf: 'stretch' },
    trailingOuter: { width: touch.min, alignSelf: 'stretch' },
    face: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: radius.sm + 1 }, // design-exception: icon-to-label gap tighter than spacing.sm so the Debrid segment fits a narrow phone
    active: { backgroundColor: c.accent },
    pressed: { backgroundColor: c.surfaceRaised },
    label: { ...type.bodyStrong, fontSize: type.size.md },
  });
