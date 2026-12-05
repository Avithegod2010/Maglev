import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import Svg, { Path } from 'react-native-svg';
import { useTheme } from '../../context/ThemeContext';
import { spacing, type } from '../../constants/theme';
import { REFRESH_TRAIN_MS, REFRESH_TRAIN_STEPS, REFRESH_QUICK_MS, stepped } from '../../constants/touches';
import { refreshCopy } from '../../constants/copy';
import { useReduceMotion } from '../motion';
import { MARK_BODY, MARK_LINES, MARK_RAILS, MARK_RATIO, MARK_VIEWBOX } from '../brand/markPaths';
import { useMarkInk } from '../brand/MaglevMark';

const TRAIN_H = 20;
const TRAIN_W = TRAIN_H * MARK_RATIO;
/** The strip's height while the train runs: the list slides down by this much and back. */
const STRIP_H = 28;

/**
 * Pull to refresh on Transfers: the Maglev train crosses the strip above the list in 30 hard steps while a refresh runs.
 * It only watches `refreshing`; it never holds the refresh or the list. If the refresh is over first the train
 * finishes its crossing in a quick dash and leaves; if the crossing ends first, the still train and one word stay until the refresh ends. With "Remove animations" on it is the still train and one word.
 */
export function RefreshTrain({ refreshing }: { refreshing: boolean }) {
  const { colors } = useTheme();
  const ink = useMarkInk();
  const reduce = useReduceMotion();
  const styles = useMemo(makeStyles, []);
  const [shown, setShown] = useState(false);
  const [w, setW] = useState(0);
  // The crossing is over but the refresh is not: the still train and one word stay until it ends.
  const [settled, setSettled] = useState(false);
  const p = useSharedValue(0);
  const live = useRef(refreshing);
  live.current = refreshing;

  useEffect(() => {
    if (refreshing) {
      setShown(true);
      setSettled(false);
      if (reduce) return;
      cancelAnimation(p);
      p.value = 0;
      p.value = withTiming(1, { duration: REFRESH_TRAIN_MS, easing: Easing.linear }, (done) => {
        if (done) scheduleOnRN(settle);
      });
    } else if (shown) {
      if (reduce || settled) {
        setShown(false);
        setSettled(false);
        return;
      }
      // Over already: dash the rest of the way, quickly, and go.
      p.value = withTiming(1, { duration: REFRESH_QUICK_MS, easing: Easing.linear }, (done) => {
        if (done) scheduleOnRN(hide);
      });
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshing, reduce]);

  // The crossing ended while the refresh still runs: the train stops and stays, so the list never looks done early.
  function settle() {
    if (live.current) setSettled(true);
  }
  function hide() {
    if (!live.current) setShown(false);
  }

  const trainStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -TRAIN_W + stepped(p.value, REFRESH_TRAIN_STEPS) * (w + TRAIN_W) }],
  }));

  if (!shown) return null;
  return (
    <View
      style={[styles.strip, { height: STRIP_H }]}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}
    >
      {reduce || settled ? (
        <View style={styles.still}>
          <Train ink={ink} />
          <Text style={[styles.word, { color: colors.textMuted }]}>{refreshCopy.checking}</Text>
        </View>
      ) : (
        <Animated.View style={[styles.train, trainStyle]}>
          <Train ink={ink} />
        </Animated.View>
      )}
    </View>
  );
}

function Train({ ink }: { ink: { body: string; lines: string } }) {
  return (
    <Svg width={TRAIN_W} height={TRAIN_H} viewBox={MARK_VIEWBOX}>
      <Path d={MARK_LINES} fill={ink.lines} />
      <Path d={MARK_BODY} fill={ink.body} fillRule="evenodd" />
      <Path d={MARK_RAILS} fill={ink.lines} />
    </Svg>
  );
}

const makeStyles = () =>
  StyleSheet.create({
    strip: { overflow: 'hidden', justifyContent: 'center' },
    train: { position: 'absolute', left: 0, top: (STRIP_H - TRAIN_H) / 2 },
    still: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    word: { ...type.body, fontSize: type.size.sm },
  });
