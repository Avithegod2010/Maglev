import React, { useEffect, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import Reanimated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { ICON_PATHS, ICON_VIEWBOX } from '../icons.generated';
import { useTheme } from '../../context/ThemeContext';
import { alpha, flowColors, motion } from '../../constants/theme';
import { useReduceMotion } from '../motion';

/** Which look a moving bar wears: boost races Wi-Fi and mobile chevrons, debrid races white ones. */
export type BarFlow = 'boost' | 'debrid';

const BAR_H = 6;
const crisp = { shapeRendering: 'crispEdges' } as object;
/** Pixelarticons "zap" (24 grid); the generated icon set carries it as `boost`, this covers an older set. */
const ZAP_FALLBACK =
  'M4 13h8v6h2v2h-2v2h-2v-8H2v-4h2v2Zm12 6h-2v-2h2v2Zm2-2h-2v-2h2v2Zm2-2h-2v-2h2v2Zm-6-6h8v4h-2v-2h-8V5h-2V3h2V1h2v8Zm-8 2H4V9h2v2Zm2-2H6V7h2v2Zm2-2H8V5h2v2Z';
const ZAP_PATH = (ICON_PATHS as Record<string, string>).boost ?? ZAP_FALLBACK;

/** Chevron tiles: one chevron is 4 x 6 px in 2 px cells. Boost tiles are 16 px (Wi-Fi then mobile), debrid 12 px. */
const SPEC = {
  boost: { tile: 16, ms: motion.loop.boostFlow, steps: 8 },
  debrid: { tile: 12, ms: motion.loop.debridFlow, steps: 6 },
} as const;

function chevronPath(x: number): string {
  return `M${x} 0h2v2h-2zM${x + 2} 2h2v2h-2zM${x} 4h2v2h-2z`;
}

/** A 12 px amber zap. Drawn at 12 px (the shared icon sizes start at 16) so it fits the 6 px bar's leading edge. */
export function BoltGlyph({ size = 12, color }: { size?: number; color?: string }) {
  const { colors } = useTheme();
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}  {...crisp}>
      <Path d={ZAP_PATH} fill={color ?? colors.warning} />
    </Svg>
  );
}

/** Mobile-data violet: the boost lanes name Wi-Fi in the download colour and mobile in this. */
export function mobileColor(dark: boolean): string {
  return dark ? flowColors.mobileDark : flowColors.mobileLight;
}

/**
 * The chevron strip for a fill of `width`. Fills the fill view (which clips it) and slides right in whole
 * pixels on the UI thread, one tile per cycle. Mount it only while bytes arrive.
 */
export function FlowChevrons({ flow, width }: { flow: BarFlow; width: number }) {
  const { colors, dark } = useTheme();
  const { tile, ms, steps } = SPEC[flow];
  const reduceMotion = useReduceMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = 0;
    // The bar already drops the chevrons under reduce motion; this keeps a stray mount still too.
    if (reduceMotion) return;
    t.value = withRepeat(withTiming(1, { duration: ms, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(t);
  }, [t, ms, reduceMotion]);

  const count = Math.ceil(Math.max(0, width) / tile) + 2;
  const paths = useMemo(() => {
    let a = '';
    let b = '';
    for (let i = 0; i < count; i++) {
      a += chevronPath(i * tile);
      if (flow === 'boost') b += chevronPath(i * tile + 8);
    }
    return { a, b };
  }, [count, tile, flow]);

  // steps(n): the offset only takes whole 2 px values. The strip starts one tile left so it never shows a gap.
  const style = useAnimatedStyle(() => {
    const k = Math.min(steps - 1, Math.floor(t.value * steps));
    return { transform: [{ translateX: -tile + (k * tile) / steps }] };
  }, [tile, steps]);

  return (
    <Reanimated.View pointerEvents="none" style={[styles.strip, { width: count * tile }, style]}>
      <Svg width={count * tile} height={BAR_H}  {...crisp}>
        {flow === 'boost' ? (
          <>
            <Path d={paths.a} fill={colors.download} />
            <Path d={paths.b} fill={mobileColor(dark)} />
          </>
        ) : (
          <Path d={paths.a} fill={alpha(flowColors.debridChevron, 0.6)} />
        )}
      </Svg>
    </Reanimated.View>
  );
}

/** The fill colour under the chevrons: boost dims the cyan so the cyan chevrons read; debrid keeps it plain. */
export function flowFill(flow: BarFlow, color: string): string {
  return flow === 'boost' ? alpha(color, 0.22) : color;
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, top: 0, height: BAR_H },
});
