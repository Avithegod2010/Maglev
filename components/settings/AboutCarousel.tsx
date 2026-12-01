import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, PanResponder, StyleSheet, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, touch } from '../../constants/theme';
import { aboutExtrasCopy } from '../../constants/aboutCopy';
import { PressableScale } from '../ui';
import { animateTo, useReduceMotion } from '../motion';
import { StarTicket } from './StarTicket';
import { SupportTicket } from './SupportTicket';

const copy = aboutExtrasCopy.carousel;
const COUNT = 2;
/** Auto-advance interval. */
const ADVANCE_MS = 5000;
/** Slide length: under the 250 ms ceiling, eased out. */
const SLIDE_MS = 220;
/** A drag has to start this far sideways, and mostly sideways, before it steals the touch from the ticket. */
const DRAG_START = 8;
/** Fraction of the width a drag must cover to switch tickets. */
const SWIPE_FRACTION = 0.2;

/**
 * The two About tickets in a swipeable row with auto-advance.
 * A finger on the carousel holds the rotation; after a swipe or square tap the 5 s timer restarts from zero.
 * With Reduce motion on nothing moves by itself and the switch is instant.
 */
export function AboutCarousel({ onSupport }: { onSupport: () => void }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const reduceMotion = useReduceMotion();

  const [index, setIndex] = useState(0);
  // Bumped by every manual change so the interval effect restarts and the next advance is a full interval away.
  const [resetKey, setResetKey] = useState(0);
  const [holding, setHolding] = useState(false);
  const [focused, setFocused] = useState(true);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [width, setWidth] = useState(0);

  const x = useRef(new Animated.Value(0)).current;
  const indexRef = useRef(0);
  const widthRef = useRef(0);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  widthRef.current = width;

  // Timers must not run once the screen is behind another one or the app is in the background.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setAppActive(st === 'active'));
    return () => sub.remove();
  }, []);

  const goTo = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(COUNT - 1, next));
      indexRef.current = clamped;
      setIndex(clamped);
      animateTo(x, -clamped * widthRef.current, SLIDE_MS, reduceRef.current);
    },
    [x],
  );

  // A width change (rotation) keeps the current ticket in view.
  useEffect(() => {
    x.setValue(-indexRef.current * width);
  }, [x, width]);

  const running = !holding && focused && appActive && !reduceMotion;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => goTo((indexRef.current + 1) % COUNT), ADVANCE_MS);
    return () => clearInterval(id);
  }, [running, goTo, resetKey]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > DRAG_START && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderGrant: () => {
          x.stopAnimation();
          setHolding(true);
        },
        onPanResponderMove: (_e, g) => {
          const edge = (indexRef.current === 0 && g.dx > 0) || (indexRef.current === COUNT - 1 && g.dx < 0);
          x.setValue(-indexRef.current * widthRef.current + (edge ? g.dx / 3 : g.dx));
        },
        onPanResponderRelease: (_e, g) => {
          const t = widthRef.current * SWIPE_FRACTION;
          let next = indexRef.current;
          if (g.dx < -t) next += 1;
          else if (g.dx > t) next -= 1;
          setHolding(false);
          setResetKey((k) => k + 1);
          goTo(next);
        },
        onPanResponderTerminate: () => {
          setHolding(false);
          goTo(indexRef.current);
        },
      }),
    [x, goTo],
  );

  const pickSquare = (i: number) => {
    setResetKey((k) => k + 1);
    goTo(i);
  };

  return (
    <View
      style={s.root}
      role="region"
      accessibilityLabel={copy.region}
      onTouchStart={() => setHolding(true)}
      onTouchEnd={() => setHolding(false)}
      onTouchCancel={() => setHolding(false)}
    >
      <View style={s.viewport} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} {...pan.panHandlers}>
        <Animated.View style={[s.track, { width: width * COUNT, transform: [{ translateX: x }] }]}>
          <View style={[s.slide, { width }]} role="group" accessibilityLabel={copy.slide(1, COUNT, copy.starName)}>
            <StarTicket />
          </View>
          <View style={[s.slide, { width }]} role="group" accessibilityLabel={copy.slide(2, COUNT, copy.supportName)}>
            <SupportTicket onPress={onSupport} />
          </View>
        </Animated.View>
      </View>
      <View style={s.controls}>
        {Array.from({ length: COUNT }, (_, i) => (
          <PressableScale
            key={i}
            onPress={() => pickSquare(i)}
            accessibilityRole="button"
            accessibilityLabel={copy.show(i + 1, COUNT)}
            accessibilityState={{ selected: i === index }}
            style={s.control}
          >
            <View style={[s.square, i === index && s.squareOn]} />
          </PressableScale>
        ))}
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { alignSelf: 'stretch', gap: spacing.xs },
    // Bleeds to the screen edges so the ticket notches, which stick out of the ticket, are not clipped.
    viewport: { overflow: 'hidden', marginHorizontal: -spacing.lg },
    track: { flexDirection: 'row' },
    slide: { paddingHorizontal: spacing.lg },
    controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
    control: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    square: { width: 8, height: 8, borderWidth: 1, borderColor: c.textMuted },
    squareOn: { backgroundColor: c.accent, borderColor: c.accent },
  });
