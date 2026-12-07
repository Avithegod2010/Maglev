import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { Easing, type SharedValue, cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import Svg, { Path } from 'react-native-svg';
import { ICON_PATHS } from '../icons.generated';
import { motion } from '../../constants/theme';
import { FINISH_FLIP_FRAMES, FINISH_FLIP_FRAME_MS, stepped } from '../../constants/touches';
import { useIsFocused } from 'expo-router';
import { finishTick } from '../../constants/haptics';
import { useMotion } from '../ui/useMotion';

/** The two in-between frames: the pause bars squeezing together. The last frame is the check. */
const FRAME_PATHS = ['M7 4h3v16H7zM14 4h3v16h-3z', 'M11 4h2v16h-2z', ICON_PATHS.check];
const crisp = { shapeRendering: 'crispEdges' } as object;

/**
 * The finish moment: the card's button turns into a check over three pixel frames (90 ms each, hard steps),
 * holds, then hands the button back. It covers the 44 dp button box and mounts only while it plays.
 * With "Remove animations" on it shows the check at once and holds it, so the still version says the same thing.
 * One light tick fires on mount through finishTick, which skips it when the app or screen is not showing or a tick just played.
 */
export function FinishFlip({ color, cover, onDone }: { color: string; cover: string; onDone: () => void }) {
  const m = useMotion();
  const focused = useIsFocused();
  const t = useSharedValue(0);
  useEffect(() => {
    finishTick(focused);
    const hold = motion.finishHold;
    if (m.disabled) {
      t.value = 1;
      t.value = withTiming(1, { duration: hold }, (done) => {
        if (done) scheduleOnRN(onDone);
      });
    } else {
      t.value = withTiming(1, { duration: FINISH_FLIP_FRAMES * FINISH_FLIP_FRAME_MS, easing: Easing.linear }, (done) => {
        if (done) {
          // The check holds still for the finish hold, then the real button comes back.
          t.value = withTiming(1, { duration: hold }, (ended) => {
            if (ended) scheduleOnRN(onDone);
          });
        }
      });
    }
    return () => cancelAnimation(t);
    // Plays once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Animated.View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={[flipStyles.cover, { backgroundColor: cover }]}>
      {FRAME_PATHS.map((d, i) => (
        <Frame key={i} index={i} d={d} t={t} color={color} />
      ))}
    </Animated.View>
  );
}

/** One frame of the flip: visible only while the stepped clock sits on its slot (the last frame also holds). */
function Frame({ index, d, t, color }: { index: number; d: string; t: SharedValue<number>; color: string }) {
  const style = useAnimatedStyle(() => {
    const f = Math.min(FINISH_FLIP_FRAMES - 1, Math.floor(stepped(t.value, FINISH_FLIP_FRAMES) * FINISH_FLIP_FRAMES));
    return { opacity: f === index ? 1 : 0 };
  });
  return (
    <Animated.View style={[flipStyles.frame, style]}>
      <Svg width={24} height={24} viewBox="0 0 24 24" {...crisp}>
        <Path d={d} fill={color} {...crisp} />
      </Svg>
    </Animated.View>
  );
}

const flipStyles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  frame: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
});

/**
 * Drives the finish moment for a card that has no torrent state machine (a link download, a debrid job):
 * it plays only when this same row goes from working to done while it is on screen. A recycled row (another id),
 * a first render and a row in selection mode never play it. Returns whether to mount FinishFlip, and its onDone.
 */
export function useFinishMoment(id: string, working: boolean, done: boolean, off: boolean): [boolean, () => void] {
  const seen = useRef<{ id: string; working: boolean } | null>(null);
  const [finishing, setFinishing] = useState(false);
  useEffect(() => {
    const prev = seen.current;
    seen.current = { id, working };
    if (prev && prev.id !== id) {
      setFinishing(false);
      return;
    }
    if (prev && prev.working && done && !off) setFinishing(true);
  }, [id, working, done, off]);
  const end = useCallback(() => setFinishing(false), []);
  return [finishing, end];
}
