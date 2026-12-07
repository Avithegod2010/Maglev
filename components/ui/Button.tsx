import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, motion, radius, spacing, type, touch } from '../../constants/theme';
import { PixelIcon, PixelIconName } from '../PixelIcon';
import { PressableScale } from './PressableScale';
import { useReduceMotion } from '../motion';
import { useDebugButton } from '../../utils/debug/debugControls';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerFilled';
export type ButtonSize = 'md' | 'lg';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: PixelIconName;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  /** Icon above a smaller label, for two or three equal buttons in one row where a side-by-side label would wrap. */
  stacked?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  /** Ref to the button, e.g. to return screen reader focus to it. */
  buttonRef?: React.Ref<any>;
}

const dotsRow = { flexDirection: 'row', gap: 3 } as const; // design-exception: loading dots are 4 px, a 3 px gap matches the pixel grid

/** Three square dots blinking in sequence; subtle, no pulsing of the whole control. With reduce motion on, they hold still. */
export function LoadingDots({ color }: { color: string }) {
  const reduce = useReduceMotion();
  const vals = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    if (reduce) {
      vals.forEach((v) => v.setValue(1));
      return;
    }
    const loops = vals.map((v, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * motion.loop.dotStep),
          Animated.timing(v, { toValue: 1, duration: motion.duration.base, useNativeDriver: true }),
          Animated.timing(v, { toValue: 0.3, duration: motion.duration.base, useNativeDriver: true }),
          Animated.delay((2 - i) * motion.loop.dotStep),
        ]),
      ),
    );
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [vals, reduce]);
  return (
    <View style={dotsRow}>
      {vals.map((v, i) => (
        <Animated.View key={i} style={{ width: 4, height: 4, backgroundColor: color, opacity: v }} />
      ))}
    </View>
  );
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  disabled = false,
  fullWidth = false,
  stacked = false,
  accessibilityLabel,
  testID,
  buttonRef,
}: ButtonProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const inactive = disabled || loading;
  useDebugButton(label, inactive ? undefined : onPress);

  const fg =
    variant === 'primary' || variant === 'dangerFilled'
      ? colors.onAccent
      : variant === 'danger'
        ? colors.danger
        : variant === 'ghost'
          ? colors.accentText
          : colors.text;

  return (
    <PressableScale
      onPress={inactive ? undefined : onPress}
      disabled={inactive}
      testID={testID}
      pressableRef={buttonRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: inactive, busy: loading }}
      style={(pressed) => [
        styles.base,
        size === 'lg' ? styles.lg : styles.md,
        fullWidth && styles.full,
        stacked && styles.stacked,
        styles[variant],
        pressed && !inactive && styles[`${variant}Pressed` as const],
        disabled && styles.disabled,
      ]}
    >
      {loading ? (stacked ? <View style={styles.dotsBox}><LoadingDots color={fg} /></View> : <LoadingDots color={fg} />) : icon ? <PixelIcon name={icon} size={20} color={fg} /> : null}
      <Text style={[styles.label, stacked && styles.stackedLabel, { color: fg }]} numberOfLines={stacked ? 1 : undefined}>
        {label}
      </Text>
    </PressableScale>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    base: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: 'transparent',
      paddingHorizontal: spacing.xl,
      paddingVertical: spacing.xs,
    },
    md: { minHeight: touch.min },
    lg: { minHeight: 52 },
    full: { alignSelf: 'stretch' },
    stacked: { flexDirection: 'column', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm },
    stackedLabel: { fontSize: type.size.base },
    dotsBox: { height: 20, justifyContent: 'center' },
    label: { ...type.bodyStrong, fontSize: type.size.lg, flexShrink: 1, textAlign: 'center' },
    primary: { backgroundColor: c.accent, borderColor: c.accent },
    primaryPressed: { backgroundColor: c.accent, opacity: 0.88 },
    secondary: { backgroundColor: c.surface, borderColor: c.border },
    secondaryPressed: { backgroundColor: c.surfaceRaised, borderColor: c.border },
    ghost: { backgroundColor: 'transparent' },
    ghostPressed: { backgroundColor: c.surfaceRaised },
    danger: { backgroundColor: 'transparent', borderColor: c.danger },
    dangerPressed: { backgroundColor: c.surfaceRaised, borderColor: c.danger },
    dangerFilled: { backgroundColor: c.danger, borderColor: c.danger },
    dangerFilledPressed: { backgroundColor: c.danger, opacity: 0.88 },
    disabled: { opacity: 0.4 },
  });
