import React, { createContext, useCallback, useContext } from 'react';
import { Pressable, PressableProps, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import Animated, { cancelAnimation, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { haptic as buzz, HapticVerb } from '../../constants/haptics';
import { motion } from '../../constants/theme';
import { PRESS_SINK } from '../motion';
import { useMotion } from './useMotion';

export interface PressableScaleProps extends Omit<PressableProps, 'style' | 'children'> {
  /** Style for the animated wrapper. Receives `pressed` to swap backgrounds. */
  style?: StyleProp<ViewStyle> | ((pressed: boolean) => StyleProp<ViewStyle>);
  /** Extra style for the outer Pressable (layout only). */
  containerStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
  /** Pressed-state scale for `feedback="scale"`. Default `motion.pressScale` (0.97). */
  scaleTo?: number;
  /**
   * How the press looks. `scale` (default) shrinks the whole surface, for buttons and rows.
   * `sink` moves it down 2 whole pixels, for bare pixel icons, which blur when scaled.
   */
  feedback?: 'scale' | 'sink';
  /** Haptic verb played after the press, or false for none (default). Opt in only where it helps. */
  haptic?: HapticVerb | false;
  /** Ref to the outer Pressable, e.g. to return screen reader focus to it. */
  pressableRef?: React.Ref<any>;
}

const OUTER_KEYS = new Set([
  'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'alignSelf', 'width', 'height', 'minWidth', 'minHeight',
  'maxWidth', 'maxHeight', 'margin', 'marginHorizontal', 'marginVertical', 'marginTop', 'marginBottom',
  'marginLeft', 'marginRight', 'marginStart', 'marginEnd', 'position', 'top', 'bottom', 'left', 'right',
  'zIndex', 'aspectRatio',
]);

/**
 * Set by a surface (the bottom Sheet) whose content moves under Reanimated transforms. Pressability decides on every
 * finger move whether the touch is still inside the view, using a rectangle it measures once at press-in
 * (Pressability._measureResponderRegion, which reads the shadow tree, not the native view that Reanimated moved).
 * A rectangle that is off by a sheet's height makes a tap with any finger jitter count as "moved away", and the
 * release then skips onPress. Inside such a surface the retention area is wide enough to never cancel on that test.
 */
export const ForgivingPressContext = createContext(false);
const FORGIVING_OFFSET = { top: 2000, bottom: 2000, left: 2000, right: 2000 } as const;

/** Splits layout props (which must live on the outer Pressable) from visual props. */
function splitStyle(style: StyleProp<ViewStyle>): { outer: ViewStyle; inner: ViewStyle } {
  const flat = (StyleSheet.flatten(style) ?? {}) as Record<string, unknown>;
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  for (const k of Object.keys(flat)) (OUTER_KEYS.has(k) ? outer : inner)[k] = flat[k];
  return { outer: outer as ViewStyle, inner: inner as ViewStyle };
}

/**
 * Shared pressable: a short press response (scale or sink). Silent unless `haptic` names a verb.
 * The Pressable owns the hit area; the inner Animated.View owns the look.
 * Press in and release are both 120 ms ease-out, driven by a Reanimated shared value on the UI thread.
 * With reduce motion on there is no scale or sink at all; a `style(pressed)` background still shows the press.
 */
export function PressableScale({
  style,
  containerStyle,
  children,
  scaleTo = motion.pressScale,
  feedback = 'scale',
  haptic = false,
  pressableRef,
  onPress,
  onPressIn,
  onPressOut,
  disabled,
  ...rest
}: PressableScaleProps) {
  const forgiving = useContext(ForgivingPressContext);
  const m = useMotion();
  const reduce = m.disabled;
  // 0 at rest, 1 fully pressed. At rest every transform is exactly identity.
  const press = useSharedValue(0);
  const sink = feedback === 'sink';
  const animated = useAnimatedStyle(
    () =>
      sink
        ? // Whole pixels only, so a held icon stays crisp.
          { transform: [{ translateY: Math.round(interpolate(press.value, [0, 1], [0, PRESS_SINK])) }] }
        : { transform: [{ scale: interpolate(press.value, [0, 1], [1, scaleTo]) }] },
    [sink, scaleTo],
  );
  const [pressed, setPressed] = React.useState(false);
  // Only a style function reads `pressed`; skip the re-render otherwise.
  const tracksPressed = typeof style === 'function';

  const to = useCallback(
    (v: 0 | 1) => {
      if (reduce) {
        cancelAnimation(press);
        press.value = 0;
        return;
      }
      press.value = withTiming(v, { duration: m.press, easing: m.easing });
    },
    [press, reduce, m],
  );

  const { outer, inner } = splitStyle(typeof style === 'function' ? style(pressed) : style);

  return (
    <Pressable
      pressRetentionOffset={forgiving ? FORGIVING_OFFSET : undefined}
      {...rest}
      ref={pressableRef}
      style={[outer, containerStyle]}
      disabled={disabled}
      onPressIn={(e) => {
        if (tracksPressed) setPressed(true);
        to(1);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        if (tracksPressed) setPressed(false);
        to(0);
        onPressOut?.(e);
      }}
      onPress={(e) => {
        // A press that navigates away can lose its onPressOut; never leave the pressed look behind.
        if (tracksPressed) setPressed(false);
        to(0);
        // Navigation first; the haptic must never sit in front of it.
        onPress?.(e);
        if (haptic) buzz(haptic);
      }}
    >
      <Animated.View style={[inner, styles.fill, animated]}>{children}</Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({ fill: { flexGrow: 1 } });
