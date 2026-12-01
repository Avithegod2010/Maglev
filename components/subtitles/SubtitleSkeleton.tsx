import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, motion, radius, spacing } from '../../constants/theme';
import { useReduceMotion } from '../motion';

// Two bars per row, the release name and the source line, at uneven widths so the rows read as text to come.
const WIDTHS: [`${number}%`, `${number}%`][] = [
  ['82%', '38%'],
  ['68%', '32%'],
  ['88%', '44%'],
  ['60%', '30%'],
];

/**
 * Placeholder rows while no source has answered for this language yet. The bars fade slowly in and out
 * (one skeleton shimmer there and back), and hold still when the system asks for less motion.
 */
export function SubtitleSkeleton() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const reduce = useReduceMotion();
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce) {
      v.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.4, duration: motion.loop.shimmer, useNativeDriver: true }),
        Animated.timing(v, { toValue: 1, duration: motion.loop.shimmer, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduce, v]);

  return (
    <View style={styles.list} accessibilityLabel="Loading" importantForAccessibility="yes">
      {WIDTHS.map(([name, meta], i) => (
        <View key={i} style={styles.row} importantForAccessibility="no-hide-descendants">
          <Animated.View style={[styles.name, { width: name, opacity: v }]} />
          <Animated.View style={[styles.meta, { width: meta, opacity: v }]} />
        </View>
      ))}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    list: { gap: spacing.sm },
    // The same box as a result row, so nothing shifts when rows replace these.
    row: { minHeight: 56, justifyContent: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface },
    name: { height: 12, borderRadius: 3, backgroundColor: c.surfaceRaised }, // design-exception: skeleton bar 12 px tall, radius must stay under half the height
    meta: { height: 8, borderRadius: 3, backgroundColor: c.surfaceRaised }, // design-exception: skeleton bar 8 px tall, radius must stay under half the height
  });
