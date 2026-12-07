import React, { useEffect, useMemo } from 'react';
import { StyleSheet, Text } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { MORPH_MS, MORPH_STEPS, stepped } from '../../constants/touches';
import { PressableScale } from './PressableScale';
import { ProgressBar } from './ProgressBar';
import { useMotion } from './useMotion';
import { useDebugButton } from '../../utils/debug/debugControls';

export interface MorphButtonProps {
  label: string;
  onPress?: () => void;
  /** True once the press has started the download: the button squeezes into the progress bar (4 hard steps, 220 ms). */
  morphed: boolean;
  disabled?: boolean;
  testID?: string;
}

const BUTTON_H = 52;
const BAR_H = 6;
/** Space above and below the label together, so a label of normal size lands on BUTTON_H. */
const LABEL_PAD = 28;

/**
 * A large primary button that becomes the progress bar of the thing it started. The pressed button is what
 * you were looking at, so it turns into what you watch next instead of a spinner. The corner radius and the
 * colour change on the same steps. With "Remove animations" on it jumps to the bar. When the start fails and
 * `morphed` goes false the bar grows back into the button.
 */
export function MorphButton({ label, onPress, morphed, disabled = false, testID }: MorphButtonProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const m = useMotion();
  useDebugButton(label, disabled || morphed ? undefined : onPress);
  const t = useSharedValue(morphed ? 1 : 0);
  // The resting height grows with the label, so a large system font is never clipped; the squeeze starts from it.
  const rest = useSharedValue(BUTTON_H);
  useEffect(() => {
    t.value = m.disabled ? (morphed ? 1 : 0) : withTiming(morphed ? 1 : 0, { duration: MORPH_MS, easing: Easing.linear });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [morphed, m.disabled]);
  // One stepped clock drives height and radius together, so the squeeze reads as pixel frames.
  const box = useAnimatedStyle(() => {
    const k = stepped(t.value, MORPH_STEPS);
    const h = rest.value + (BAR_H - rest.value) * k;
    return { height: h, borderRadius: radius.md + (BAR_H / 2 - radius.md) * k, marginVertical: ((rest.value - BAR_H) / 2) * k };
  });
  const labelStyle = useAnimatedStyle(() => ({ opacity: stepped(t.value, MORPH_STEPS) < 0.5 ? 1 : 0 }));
  const barStyle = useAnimatedStyle(() => ({ opacity: stepped(t.value, MORPH_STEPS) >= 0.5 ? 1 : 0 }));
  return (
    <PressableScale
      onPress={disabled || morphed ? undefined : onPress}
      disabled={disabled || morphed}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || morphed, busy: morphed }}
      style={styles.press}
    >
      <Animated.View style={[styles.box, box, disabled && !morphed && styles.disabled]}>
        <Animated.View style={labelStyle} onLayout={(e) => { rest.value = Math.max(BUTTON_H, e.nativeEvent.layout.height + LABEL_PAD); }}>
          <Text style={styles.label}>{label}</Text>
        </Animated.View>
        <Animated.View style={[StyleSheet.absoluteFill, styles.bar, barStyle]} pointerEvents="none">
          {morphed ? <ProgressBar indeterminate decorative /> : null}
        </Animated.View>
      </Animated.View>
    </PressableScale>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    press: { alignSelf: 'stretch' },
    box: { backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', paddingHorizontal: spacing.xl },
    disabled: { opacity: 0.4 },
    label: { ...type.bodyStrong, fontSize: type.size.lg, color: c.onAccent, textAlign: 'center' },
    bar: { justifyContent: 'center', backgroundColor: c.surfaceRaised },
  });

/**
 * Resolves once the squeeze has had time to play, so a screen that leaves right after the start shows the bar first.
 * With "Remove animations" on there is nothing to wait for.
 */
export function useMorphSettle(): () => Promise<void> {
  const m = useMotion();
  return React.useCallback(() => (m.disabled ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, MORPH_MS))), [m.disabled]);
}
