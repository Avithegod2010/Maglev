import React, { useMemo, useRef } from 'react';
import { Animated, Easing, Linking, StyleSheet, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { updateStarState } from '../../utils/prefs/star';
import { afterStarred } from '../../utils/star';
import { ThemeColors } from '../../constants/theme';
import { TicketShell } from './TicketShell';
import { useReduceMotion } from '../motion';

export const REPO_URL = 'https://github.com/Kaos599/Maglev';

const starTicketCopy = {
  top: 'FREE · NO ADS · OPEN SOURCE',
  title: 'Like Maglev? Give it a star',
  body: 'It takes a second on GitHub and helps others find the app.',
  stub: 'STAR',
  label: 'Like Maglev? Give it a star on GitHub',
  hint: 'Opens Maglev on GitHub',
} as const;

const BURST_STEPS = 4;
const BURST_MS = 480; // design-exception: a one-off celebration burst, longer than the 250 ms ceiling on purpose; linear because the sprite steps carry the pace
const BURST_REACH = 34;
/** Eight directions, in whole-pixel steps. */
const DIRS: readonly [number, number][] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

/** 10x10 pixel star, drawn with Views: the brand fonts have no star glyph. */
const STAR_ROWS = ['....##....', '....##....', '...####...', '##########', '.########.', '..######..', '..######..', '.###..###.', '.##....##.', '##......##'];
const STAR_PX = 2.4;

function PixelStar({ color }: { color: string }) {
  return (
    <View style={{ width: STAR_PX * 10, height: STAR_PX * 10 }} accessible={false}>
      {STAR_ROWS.flatMap((row, y) =>
        row.split('').map((ch, x) =>
          ch === '#' ? (
            <View key={`${x}-${y}`} style={{ position: 'absolute', left: x * STAR_PX, top: y * STAR_PX, width: STAR_PX + 0.2, height: STAR_PX + 0.2, backgroundColor: color }} />
          ) : null,
        ),
      )}
    </View>
  );
}

/** Progress 0..1 turned into a few hard steps, so the squares hop outward like pixels. */
function stepped(progress: Animated.Value, reach: number): Animated.AnimatedInterpolation<number> {
  const input: number[] = [];
  const output: number[] = [];
  for (let k = 0; k < BURST_STEPS; k++) {
    input.push(k / BURST_STEPS, (k + 1) / BURST_STEPS - 0.001);
    output.push((reach * (k + 1)) / BURST_STEPS, (reach * (k + 1)) / BURST_STEPS);
  }
  input.push(1);
  output.push(reach);
  return progress.interpolate({ inputRange: input, outputRange: output });
}

/** A lime ticket asking for a GitHub star. The whole ticket is one button. */
export function StarTicket() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;

  const open = () => {
    if (!reduceMotion) {
      progress.setValue(0);
      Animated.timing(progress, { toValue: 1, duration: BURST_MS, easing: Easing.linear, useNativeDriver: true }).start();
    }
    void Linking.openURL(REPO_URL);
    // Starring from About also stops the star prompt.
    updateStarState(afterStarred);
  };

  const fade = progress.interpolate({ inputRange: [0, 0.01, 0.7, 1], outputRange: [0, 1, 1, 0] });

  return (
    <View style={s.wrap}>
      <TicketShell
        top={starTicketCopy.top}
        title={starTicketCopy.title}
        body={starTicketCopy.body}
        stub={starTicketCopy.stub}
        stubIcon={<PixelStar color={colors.onAccent} />}
        label={starTicketCopy.label}
        hint={starTicketCopy.hint}
        onPress={open}
      />
      <View style={s.burst} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {DIRS.map(([dx, dy], i) => (
          <Animated.View
            key={i}
            style={[
              s.spark,
              i % 2 === 0 ? s.sparkLime : s.sparkCyan,
              { opacity: fade, transform: [{ translateX: stepped(progress, dx * BURST_REACH) }, { translateY: stepped(progress, dy * BURST_REACH) }] },
            ]}
          />
        ))}
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { alignSelf: 'stretch' },
    burst: { position: 'absolute', right: 38, top: '50%', width: 0, height: 0 },
    spark: { position: 'absolute', width: 6, height: 6, left: -3, top: -3 },
    sparkLime: { backgroundColor: c.accent },
    sparkCyan: { backgroundColor: c.download },
  });
