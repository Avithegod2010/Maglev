import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, LayoutChangeEvent, StyleSheet, View } from 'react-native';
import Reanimated, { SharedValue, cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, alpha, fillTranslateX, motion as motionTokens } from '../../constants/theme';
import { useReduceMotion } from '../motion';
import { useMotion } from './useMotion';
import { BoltGlyph, FlowChevrons, flowFill, type BarFlow } from './FlowChevrons';

/**
 * Lets a screen calm its indeterminate bars. `active: false` stops them (the screen is not focused).
 * `sweeps` ends the sweep after that many passes; null sweeps for as long as the bar is shown, which is
 * what every screen should use: a bar that stops moving reads as a frozen app.
 * A bar that is not sweeping shows a still, faint full-width fill: busy, with no amount implied.
 */
export interface ProgressMotion {
  active: boolean;
  sweeps: number | null;
}
export const ProgressMotionContext = createContext<ProgressMotion>({ active: true, sweeps: null });

/** Widths of the two sweeping segments, as a share of the track. */
const PRIMARY_SHARE = 0.4;
const SECONDARY_SHARE = 0.25;
const SWEEP_EASING = Easing.bezier(0.4, 0, 0.2, 1);

export type ProgressTone = 'download' | 'seed' | 'paused' | 'error';

export interface ProgressBarProps {
  /** 0..1 */
  progress?: number;
  tone?: ProgressTone;
  indeterminate?: boolean;
  accessibilityLabel?: string;
  /** Hide the bar from screen readers: a heading, live region or card label next to it already says what it says. */
  decorative?: boolean;
  testID?: string;
  /**
   * Identity of what the bar shows (a torrent id). When it changes, the fill jumps instead of
   * gliding: a recycled list row must not animate from the previous torrent's progress.
   */
  resetKey?: string;
  /**
   * Set only while bytes arrive (downloading, speed above zero): chevrons race through the fill and a bolt rides
   * its edge. Left unset for paused, waiting and finished bars, and ignored with reduce motion: those stay plain.
   */
  flow?: BarFlow | null;
}

export function ProgressBar({ progress = 0, tone = 'download', indeterminate = false, accessibilityLabel, decorative = false, testID, resetKey, flow = null }: ProgressBarProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [w, setW] = useState(0);
  const clock = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReduceMotion();
  const motion = useContext(ProgressMotionContext);
  const [settled, setSettled] = useState(false);
  const edge = useSharedValue(0);
  const flowing = flow && !indeterminate && !reduceMotion && motion.active && tone === 'download' ? flow : null;
  const fill = { download: colors.download, seed: colors.upload, paused: colors.paused, error: colors.danger }[tone];
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  // Material 3's indeterminate bar: a long and a short segment cross the track on one shared clock.
  const primaryW = w * PRIMARY_SHARE;
  const secondaryW = w * SECONDARY_SHARE;
  // A bar that was busy a moment ago on the same download grows from empty instead of jumping to its
  // first amount. Not on finish (a bar going full must not drain and refill), and not when a recycled
  // list row now shows another download (the key changed, so the remembered state is dropped).
  const busyBefore = useRef({ indeterminate, key: resetKey });
  if (busyBefore.current.key !== resetKey) busyBefore.current = { indeterminate, key: resetKey };
  const enterFrom = busyBefore.current.indeterminate && !indeterminate && p < 1 ? 0 : undefined;
  useEffect(() => {
    busyBefore.current.indeterminate = indeterminate;
  }, [indeterminate]);

  // A bar that comes back (indeterminate again, or the screen focused again) gets its sweeps again.
  useEffect(() => {
    if (!indeterminate || !motion.active) setSettled(false);
  }, [indeterminate, motion.active]);

  const sweeping = indeterminate && motion.active && !reduceMotion && !settled;
  const sweeps = motion.sweeps;
  useEffect(() => {
    if (!sweeping || w === 0) return;
    clock.setValue(0);
    const loop = Animated.loop(
      Animated.timing(clock, { toValue: 1, duration: motionTokens.loop.sweep, easing: Easing.linear, useNativeDriver: true }),
      { iterations: sweeps ?? -1 },
    );
    loop.start(({ finished }) => {
      if (finished) setSettled(true);
    });
    return () => loop.stop();
  }, [sweeping, sweeps, w, clock]);

  // Each segment eases across its own stretch of the cycle, then waits off the track for the other.
  const primaryX = useMemo(
    () => clock.interpolate({ inputRange: [0, 0.6, 1], outputRange: [-primaryW, w, w], easing: SWEEP_EASING }),
    [clock, primaryW, w],
  );
  const secondaryX = useMemo(
    () => clock.interpolate({ inputRange: [0, 0.25, 0.85, 1], outputRange: [-secondaryW, -secondaryW, w, w], easing: SWEEP_EASING }),
    [clock, secondaryW, w],
  );

  const track = (
    <View
      style={styles.track}
      testID={testID}
      onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}
      accessibilityRole={decorative ? undefined : 'progressbar'}
      accessibilityLabel={decorative ? undefined : accessibilityLabel}
      importantForAccessibility={decorative ? 'no-hide-descendants' : undefined}
      accessibilityElementsHidden={decorative || undefined}
      accessibilityValue={indeterminate ? undefined : { min: 0, max: 100, now: Math.round(p * 100) }}
    >
      {indeterminate && sweeping ? (
        <>
          <Animated.View style={[styles.fill, styles.segment, { width: primaryW, backgroundColor: fill, transform: [{ translateX: primaryX }] }]} />
          <Animated.View style={[styles.fill, styles.segment, { width: secondaryW, backgroundColor: fill, transform: [{ translateX: secondaryX }] }]} />
        </>
      ) : indeterminate ? (
        <View style={[styles.fill, { width: '100%', backgroundColor: alpha(fill, 0.35) }]} />
      ) : w > 0 ? (
        <DeterminateFill progress={p} width={w} color={fill} resetKey={resetKey} animate={motion.active} enterFrom={enterFrom} flow={flowing} edge={edge} />
      ) : (
        <View style={[styles.fill, { width: `${p * 100}%`, backgroundColor: fill }]} />
      )}
    </View>
  );
  // The bolt rides just past the fill's end, where it shows against the empty track instead of hiding on the fill.
  // The track gives up the bolt's width on the right, so at 100% the bolt sits at the bar's end inside the card.
  if (!flowing) return track;
  return (
    <View style={boltStyles.room}>
      {track}
      {w > 0 ? <FlowBolt edge={edge} width={w} /> : null}
    </View>
  );
}

/** A 12 px bolt right after the fill's leading edge. It follows the fill's own shared value, so it glides with it. */
function FlowBolt({ edge, width }: { edge: SharedValue<number>; width: number }) {
  const style = useAnimatedStyle(() => {
    const end = Math.round(width + fillTranslateX(edge.value, width));
    return { transform: [{ translateX: Math.min(width + BOLT_GAP, Math.max(0, end) + BOLT_GAP) }] };
  }, [width]);
  return (
    <Reanimated.View pointerEvents="none" style={[boltStyles.bolt, style]}>
      <BoltGlyph />
    </Reanimated.View>
  );
}

/** Space between the fill's end and the bolt. */
const BOLT_GAP = 2;
const boltStyles = StyleSheet.create({
  bolt: { position: 'absolute', left: 0, top: -3, width: 12, height: 12 }, // design-exception: bolt is 12 px on a 6 px bar
  room: { paddingRight: 12 + BOLT_GAP }, // design-exception: the bolt's width plus its gap, kept free at the bar's end
});

/**
 * A full-width fill slid left by the missing share and clipped by the track. Only the transform
 * changes, on the UI thread, so a progress update never re-lays out the row. Updates glide for
 * 220 ms ease-out; with reduce motion, off screen, or a new resetKey they jump.
 */
function DeterminateFill({
  progress,
  width,
  color,
  resetKey,
  animate,
  enterFrom,
  flow = null,
  edge,
}: {
  progress: number;
  width: number;
  color: string;
  resetKey?: string;
  animate: boolean;
  /** Where the fill starts when it first appears; unset starts at `progress`. */
  enterFrom?: number;
  flow?: BarFlow | null;
  /** Mirrors the animated amount for the bolt, which lives outside the clipping track. */
  edge?: SharedValue<number>;
}) {
  const m = useMotion();
  const own = useSharedValue(enterFrom ?? progress);
  const p = flow && edge ? edge : own;
  useEffect(() => {
    if (flow && edge) edge.value = own.value;
  }, [flow, edge, own]);
  const key = useRef(resetKey);

  useEffect(() => {
    const recycled = key.current !== resetKey;
    key.current = resetKey;
    if (recycled || m.disabled || !animate) {
      cancelAnimation(p);
      p.value = progress;
      return;
    }
    p.value = withTiming(progress, { duration: m.base, easing: m.easing });
  }, [progress, resetKey, animate, m, p]);

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: fillTranslateX(p.value, width) }] }), [width]);
  if (!flow) return <Reanimated.View style={[fillStyles.fill, { width, backgroundColor: color }, style]} />;
  return (
    <Reanimated.View style={[fillStyles.fill, fillStyles.clip, { width, backgroundColor: flowFill(flow, color) }, style]}>
      <FlowChevrons flow={flow} width={width} />
    </Reanimated.View>
  );
}

const fillStyles = StyleSheet.create({ fill: { height: 6, borderRadius: 3 }, clip: { overflow: 'hidden' } }); // design-exception: bar geometry: 6 px track, radius stays half the height

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    track: { height: 6, borderRadius: 3, backgroundColor: c.surfaceRaised, overflow: 'hidden' }, // design-exception: bar geometry: 6 px track, radius stays half the height
    fill: { height: 6, borderRadius: 3 }, // design-exception: bar geometry: 6 px track, radius stays half the height
    segment: { position: 'absolute', left: 0, top: 0 },
  });
