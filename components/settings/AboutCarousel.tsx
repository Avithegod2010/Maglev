import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, PanResponder, StyleSheet, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing } from '../../constants/theme';
import { aboutExtrasCopy } from '../../constants/aboutCopy';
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
 * A finger on the carousel holds the rotation; after a swipe the 5 s timer restarts from zero.
 * With Reduce motion on nothing moves by itself and the switch is instant.
 */
export function AboutCarousel({
  onSupport,
  releaseRef,
}: {
  onSupport: () => void;
  /** Filled with a function that lets go of the finger hold, for a parent scroll that takes the touch away. */
  releaseRef?: React.MutableRefObject<(() => void) | null>;
}) {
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
  // Tallest ticket seen at the current width. Both tickets get it as a floor so they match and the carousel never jumps.
  // It is tied to the width it was measured at: on the first pass the width is still 0, the text wraps a letter per
  // line and the ticket measures hundreds of px tall. A floor from another width is ignored, so that pass can't stick.
  const [floor, setFloor] = useState({ w: 0, h: 0 });

  const x = useRef(new Animated.Value(0)).current;
  const indexRef = useRef(0);
  const widthRef = useRef(0);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  widthRef.current = width;

  // A vertical scroll that starts over the carousel can take the touch without a cancel reaching us.
  useEffect(() => {
    if (!releaseRef) return;
    releaseRef.current = () => setHolding(false);
    return () => {
      releaseRef.current = null;
    };
  }, [releaseRef]);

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

  const step = (delta: number) => {
    setResetKey((k) => k + 1);
    goTo(indexRef.current + delta);
  };
  // The measured height already includes the floor we set, and on some screens it comes back a fraction above it, so
  // only a ticket clearly taller than the floor (its own content) raises it. Rounding that up and feeding it back
  // otherwise grows the tickets on every layout pass.
  const measure = (h: number) => {
    const w = widthRef.current;
    if (!w) return;
    setFloor((f) => (f.w !== w ? { w, h: Math.ceil(h) } : h > f.h + 1 ? { w, h: Math.ceil(h) } : f));
  };
  const ticketMin = floor.w === width ? floor.h : 0;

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
          <View
            style={[s.slide, { width }]}
            role="group"
            accessibilityLabel={copy.slide(1, COUNT, copy.starName)}
            onLayout={(e) => measure(e.nativeEvent.layout.height)}
            {...hiddenUnless(index === 0)}
          >
            <StarTicket minHeight={ticketMin || undefined} />
          </View>
          <View
            style={[s.slide, { width }]}
            role="group"
            accessibilityLabel={copy.slide(2, COUNT, copy.supportName)}
            onLayout={(e) => measure(e.nativeEvent.layout.height)}
            {...hiddenUnless(index === 1)}
          >
            <SupportTicket onPress={onSupport} minHeight={ticketMin || undefined} />
          </View>
        </Animated.View>
      </View>
      {/* Only a TalkBack control: touch users swipe. It is not a touch target, so it has no 44 px floor. */}
      <View
        style={s.controls}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={copy.indicator(index + 1, COUNT)}
        accessibilityValue={{ text: copy.position(index + 1, COUNT) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
      >
        {Array.from({ length: COUNT }, (_, i) => (
          <View key={i} style={[s.square, i === index && s.squareOn]} />
        ))}
      </View>
    </View>
  );
}

/** The ticket that is off screen stays out of the TalkBack order. */
const hiddenUnless = (current: boolean) =>
  current ? {} : ({ importantForAccessibility: 'no-hide-descendants', accessibilityElementsHidden: true } as const);

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { alignSelf: 'stretch' },
    // Bleeds to the screen edges so the ticket notches, which stick out of the ticket, are not clipped.
    // direction is forced because the translate maths and the ticket order are left to right.
    viewport: { overflow: 'hidden', marginHorizontal: -spacing.lg, direction: 'ltr' },
    track: { flexDirection: 'row', alignItems: 'flex-start', direction: 'ltr' },
    slide: { paddingHorizontal: spacing.lg },
    // Compact on purpose: the squares sit 8 px apart, 12 px under the tickets, and the page gap supplies the rest.
    controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.md },
    square: { width: 8, height: 8, borderWidth: 1, borderColor: c.textMuted },
    squareOn: { backgroundColor: c.accent, borderColor: c.accent },
  });
