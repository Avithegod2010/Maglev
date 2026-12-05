/**
 * The Speed section's two charts, drawn on the same crisp pixel grid as the other pictures. Both are one accessible element with a
 * value text, and both answer a tap or a drag, so a finger can read a cell or a bar without lifting. They hold no animation, so
 * Remove animations changes nothing for them.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { alpha, spacing, type, type ThemeColors } from '../../constants/theme';
import { useTheme } from '../../context/ThemeContext';
import { frameD, PixelPic, rectD, type Layer, type PicLabel } from './pixels';
import { statsInk, type StatsInk } from './ink';
import { STEP_ACTIONS, stepIndex } from './pictures';

/** Weekday rows (Monday first) by 24 hours. */
export const HEAT_ROWS = 7;
export const HEAT_COLS = 24;
const CELL = 12;
const GAP = 2;
const STEP = CELL + GAP;
const OX = 26;
const OY = 4;
const HEAT_W = 362;
const HEAT_H = OY + HEAT_ROWS * STEP + 14;
/** Hours that get a label under the grid. */
const HOUR_TICKS = [0, 6, 12, 18, 23];

export interface HeatCell {
  d: number;
  h: number;
}

/** A hex colour mixed `t` of the way toward `b` over `a`. Falls back to a plain tint when a colour is not 6-digit hex. */
export function mixHex(a: string, b: string, t: number): string {
  const ok = (c: string) => /^#[0-9a-fA-F]{6}$/.test(c);
  if (!ok(a) || !ok(b)) return alpha(ok(a) ? a : b, t);
  const ch = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  const hex = (i: number) => Math.round(ch(a, i) * (1 - t) + ch(b, i) * t).toString(16).padStart(2, '0');
  return `#${hex(0)}${hex(1)}${hex(2)}`;
}

/** Shade 0 (nothing) to 3 (the most) for a count against the grid's largest. */
export function heatLevel(v: number, max: number): 0 | 1 | 2 | 3 {
  if (!(v > 0) || !(max > 0)) return 0;
  return Math.min(3, 1 + Math.floor((v / max) * 3)) as 1 | 2 | 3;
}

/** The cell with the most finishes (the first on a tie), or null when the grid is empty. */
export function busiestCell(cells: readonly (readonly number[])[]): HeatCell | null {
  let best: HeatCell | null = null;
  let max = 0;
  cells.forEach((row, d) =>
    row.forEach((v, h) => {
      if (v > max) {
        max = v;
        best = { d, h };
      }
    }),
  );
  return best;
}

/** The cell under a point in grid units, or null outside the grid. */
export function heatCellAt(x: number, y: number): HeatCell | null {
  const h = Math.floor((x - OX) / STEP);
  const d = Math.floor((y - OY) / STEP);
  return h < 0 || h >= HEAT_COLS || d < 0 || d >= HEAT_ROWS ? null : { d, h };
}

/** Segments in a histogram column for a value against the tallest bar: at least one for anything above zero. */
export function histSegments(v: number, max: number, rows = HIST_ROWS): number {
  if (!(v > 0) || !(max > 0)) return 0;
  return Math.max(1, Math.round((v / max) * rows));
}

const HIST_ROWS = 10;
const SEG_H = 8;
const SEG_GAP = 2;
const HIST_H = HIST_ROWS * SEG_H + (HIST_ROWS - 1) * SEG_GAP;

/** A touch that reports where it is while a finger is down or dragging. The parent scroll view must not steal a drag. */
function usePick(onPoint: (x: number, y: number) => void) {
  const at = useCallback((e: GestureResponderEvent) => onPoint(e.nativeEvent.locationX, e.nativeEvent.locationY), [onPoint]);
  return {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onResponderGrant: at,
    onResponderMove: at,
  };
}

export interface HeatmapProps {
  /** Finishes per cell: seven rows Monday to Sunday, 24 hours each. */
  cells: readonly (readonly number[])[];
  /** Seven short weekday names, Monday first. */
  dayLabels: readonly string[];
  /** Hour labels such as "06", in the same order as 0, 6, 12, 18, 23. */
  hourLabels: readonly string[];
  selected: HeatCell | null;
  onSelect: (cell: HeatCell | null) => void;
  /** What the picked cell says, for screen readers, such as "Friday 18, 7 finished". Left out, only the chart's label is read. */
  selectedText?: string;
  /** One sentence for screen readers: the value text of the whole chart. */
  label: string;
  ink?: StatsInk;
}

/** Downloads finished by weekday and hour: four shades of cyan, the busiest cell ringed in the accent, the picked one ringed in text. */
export function Heatmap({ cells, dayLabels, hourLabels, selected, onSelect, selectedText, label, ink: given }: HeatmapProps) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  const [width, setWidth] = useState(0);
  const scale = width > 0 ? width / HEAT_W : 0;
  const busiest = useMemo(() => busiestCell(cells), [cells]);
  const max = busiest ? cells[busiest.d][busiest.h] : 0;

  const shades = useMemo(() => [ink.raised, mixHex(ink.raised, ink.data, 0.35), mixHex(ink.raised, ink.data, 0.65), ink.data], [ink]);
  const layers = useMemo<Layer[]>(() => {
    const per: string[] = ['', '', '', ''];
    cells.forEach((row, d) => row.forEach((v, h) => (per[heatLevel(v, max)] += rectD(OX + h * STEP, OY + d * STEP, CELL, CELL))));
    // A ring is two nested one-unit frames, drawn outside the cell so it never covers its colour.
    const ring = (c: HeatCell) => {
      const x = OX + c.h * STEP;
      const y = OY + c.d * STEP;
      return frameD(x - 2, y - 2, CELL + 4, CELL + 4) + frameD(x - 1, y - 1, CELL + 2, CELL + 2);
    };
    return [
      ...per.map((d, i) => ({ d, fill: shades[i] })),
      { d: busiest ? ring(busiest) : '', fill: ink.hi },
      { d: selected ? ring(selected) : '', fill: ink.text },
    ];
  }, [cells, max, shades, busiest, selected, ink]);
  const labels = useMemo<PicLabel[]>(() => {
    const base = { fill: ink.muted, fontFamily: type.body.fontFamily };
    return [
      ...dayLabels.map((t, d) => ({ ...base, x: 0, y: OY + d * STEP + 10, text: t, anchor: 'start' as const })),
      ...HOUR_TICKS.map((h, i) => ({ ...base, x: OX + h * STEP + CELL / 2, y: OY + HEAT_ROWS * STEP + 10, text: hourLabels[i] ?? '', anchor: 'middle' as const })),
    ];
  }, [dayLabels, hourLabels, ink]);

  const pick = usePick(
    useCallback(
      (x: number, y: number) => {
        if (scale > 0) onSelect(heatCellAt(x / scale, y / scale));
      },
      [scale, onSelect],
    ),
  );
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  return (
    <View
      onLayout={onLayout}
      accessible
      // One adjustable element: TalkBack steps through the cells hour by hour, since touch picking has no accessible equivalent.
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={selectedText ? { text: selectedText } : undefined}
      accessibilityActions={STEP_ACTIONS}
      onAccessibilityAction={(e) => {
        const at = selected ? selected.d * HEAT_COLS + selected.h : -1;
        const next = stepIndex(at, e.nativeEvent.actionName === 'increment' ? 1 : -1, HEAT_ROWS * HEAT_COLS);
        if (next >= 0) onSelect({ d: Math.floor(next / HEAT_COLS), h: next % HEAT_COLS });
      }}
      style={{ height: scale > 0 ? HEAT_H * scale : undefined }}
    >
      {scale > 0 ? <PixelPic w={HEAT_W} h={HEAT_H} scale={scale} layers={layers} labels={labels} label={label} /> : null}
      {/* The overlay is the touch target, so a touch's position is always measured from the chart's own corner. */}
      <View style={StyleSheet.absoluteFill} {...pick} />
    </View>
  );
}

export interface HistogramBucket {
  /** The range under the bar, such as "2–5". */
  label: string;
  value: number;
}

export interface HistogramProps {
  buckets: readonly HistogramBucket[];
  selected: number;
  onSelect: (index: number) => void;
  /** What the picked column says, for screen readers. Left out, its range label is read. */
  selectedText?: string;
  /** One sentence for screen readers: the value text of the whole chart. */
  label: string;
  ink?: StatsInk;
}

/** Bars built from stacked squares, one column per speed range. The picked column turns accent. */
export function Histogram({ buckets, selected, onSelect, selectedText, label, ink: given }: HistogramProps) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [width, setWidth] = useState(0);
  const max = Math.max(0, ...buckets.map((b) => b.value));
  const n = buckets.length;

  const pick = usePick(
    useCallback(
      (x: number) => {
        if (width <= 0 || n === 0) return;
        const i = Math.floor((x / width) * n);
        if (i >= 0 && i < n) onSelect(i);
      },
      [width, n, onSelect],
    ),
  );

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={buckets[selected] ? { text: selectedText ?? buckets[selected].label } : undefined}
      accessibilityActions={STEP_ACTIONS}
      onAccessibilityAction={(e) => {
        const next = stepIndex(selected, e.nativeEvent.actionName === 'increment' ? 1 : -1, n);
        if (next >= 0) onSelect(next);
      }}
    >
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={s.bars}>
        {buckets.map((b, i) => {
          const on = histSegments(b.value, max);
          const tint = i === selected ? ink.hi : ink.data;
          return (
            <View key={b.label} style={s.col}>
              {Array.from({ length: HIST_ROWS }, (_, j) => (
                <View key={j} style={[s.seg, j < on ? { backgroundColor: tint } : j === 0 ? { backgroundColor: ink.raised } : null]} />
              ))}
            </View>
          );
        })}
        <View style={StyleSheet.absoluteFill} {...pick} />
      </View>
      <View style={s.axis}>
        {buckets.map((b) => (
          <Text key={b.label} style={s.tick}>
            {b.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    bars: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs, height: HIST_H },
    // Columns fill from the bottom: the first segment in a column-reverse stack is the lowest.
    col: { flex: 1, flexDirection: 'column-reverse', gap: SEG_GAP, height: HIST_H },
    seg: { height: SEG_H },
    axis: { flexDirection: 'row', gap: spacing.xs, marginTop: spacing.xs },
    tick: { flex: 1, textAlign: 'center', color: c.textMuted, fontSize: type.size.xs, ...type.body },
  });
