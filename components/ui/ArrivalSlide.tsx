import React, { useEffect, useRef } from 'react';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { FILE_SLIDE_MS, FILE_SLIDE_PX, FILE_SLIDE_STEPS, fileStaggerDelay, stepped } from '../../constants/touches';
import { useMotion } from './useMotion';

/** How long after a list's rows appear a row that mounts still counts as part of the arrival. */
const ARRIVAL_WINDOW_MS = 1000;

/**
 * True for the first second after `ready` turns true (the rows of a file or item list have just appeared), so only
 * rows that mount as the list arrives slide in; a row scrolled into view later never does. Computed while rendering,
 * like the rows it gates, so no extra render is needed.
 */
export function useArrival(ready: boolean): boolean {
  const at = useRef<number | null>(null);
  if (ready) at.current ??= Date.now();
  else at.current = null;
  return at.current !== null && Date.now() - at.current < ARRIVAL_WINDOW_MS;
}

/**
 * One row of an arriving list: it slides in from the left in 3 hard steps (150 ms), 20 ms after the row above, for the
 * first rows only. `index` undefined (not arriving), a row past the cap or "Remove animations" show the row at once.
 */
export function ArrivalSlide({ index, children }: { index?: number; children: React.ReactNode }) {
  const m = useMotion();
  const delay = index === undefined || m.disabled ? null : fileStaggerDelay(index);
  const t = useSharedValue(delay === null ? 1 : 0);
  useEffect(() => {
    if (delay !== null) t.value = withDelay(delay, withTiming(1, { duration: FILE_SLIDE_MS, easing: Easing.linear }));
    // Plays once, when the row mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const slide = useAnimatedStyle(() => {
    const k = stepped(t.value, FILE_SLIDE_STEPS);
    return { opacity: k, transform: [{ translateX: -FILE_SLIDE_PX * (1 - k) }] };
  });
  return <Animated.View style={slide}>{children}</Animated.View>;
}
