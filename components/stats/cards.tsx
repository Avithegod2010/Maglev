/**
 * Small pieces the six Stats sections share: a card, a section heading, a label chip, a 20-cell meter and the empty line.
 * Colours come from the theme, so nothing here knows which theme is on.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import type { Slice } from '../../utils/stats/slice';
import type { cardsOf } from '../../utils/stats/slice';
import { statsInk } from './ink';

export type StatsKind = 'week' | 'month' | 'year' | 'all';
export type SectionKey = 'overview' | 'cargo' | 'saved' | 'speed' | 'blocker' | 'records';
export const SECTION_KEYS: readonly SectionKey[] = ['overview', 'cargo', 'saved', 'speed', 'blocker', 'records'];
export type Cards = ReturnType<typeof cardsOf>;

/** What every section gets: the one slice and the numbers worked out from it. */
export interface SectionProps {
  slice: Slice;
  cards: Cards;
  today: number;
  kind: StatsKind;
}

export function useStatsStyles() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const ink = useMemo(() => statsInk(colors), [colors]);
  return { s, colors, ink };
}

export function Card({ children, flush, gap }: { children: React.ReactNode; flush?: boolean; gap?: boolean }) {
  const { s } = useStatsStyles();
  return <View style={[s.card, flush && s.flush, gap && s.gap]}>{children}</View>;
}

/** The heading over a card, with an optional note or control on the right. */
export function SecHead({ title, scope, right }: { title: string; scope?: string; right?: React.ReactNode }) {
  const { s } = useStatsStyles();
  return (
    <View style={s.head}>
      <Text style={s.headTitle} accessibilityRole="header">
        {title}
      </Text>
      {right ?? (scope ? <Text style={s.scope}>{scope}</Text> : null)}
    </View>
  );
}

/** A small bordered label such as Estimate or New. */
export function Tag({ label, strong }: { label: string; strong?: boolean }) {
  const { s } = useStatsStyles();
  return (
    <View style={[s.tag, strong && s.tagStrong]}>
      <Text style={[s.tagText, strong && s.tagTextStrong]}>{label}</Text>
    </View>
  );
}

/** A card with nothing to show: a title and one line. */
export function EmptyCard({ e }: { e: { title: string; body: string } }) {
  const { s } = useStatsStyles();
  return (
    <Card>
      <Text style={s.emptyTitle}>{e.title}</Text>
      <Text style={s.cap}>{e.body}</Text>
    </Card>
  );
}

const CELLS = 20;
/** A row of 20 cells, filled to a percent; the top row of a group is lime. */
export function Meter({ label, pct, valueText, top }: { label: string; pct: number; valueText: string; top?: boolean }) {
  const { s, ink } = useStatsStyles();
  const on = Math.round((Math.max(0, Math.min(100, pct)) / 100) * CELLS);
  return (
    <View style={s.meter} accessible accessibilityLabel={`${label} ${valueText}`}>
      <Text style={s.meterLabel} numberOfLines={1}>
        {label}
      </Text>
      <View style={s.cells}>
        {Array.from({ length: CELLS }, (_, i) => (
          <View key={i} style={[s.cell, { backgroundColor: i < on ? (top ? ink.hi : ink.data) : ink.raised }]} />
        ))}
      </View>
      <Text style={s.meterValue}>{valueText}</Text>
    </View>
  );
}

/** A label, a bar against the longest, and the value. */
export function HBar({ label, fraction, valueText }: { label: string; fraction: number; valueText: string }) {
  const { s, ink } = useStatsStyles();
  return (
    <View style={s.hbar} accessible accessibilityLabel={`${label} ${valueText}`}>
      <Text style={s.meterLabel} numberOfLines={1}>
        {label}
      </Text>
      <View style={[s.track, { backgroundColor: ink.raised }]}>
        <View style={{ width: `${Math.max(2, Math.min(100, fraction * 100))}%`, height: 8, backgroundColor: ink.data }} />
      </View>
      <Text style={s.meterValue}>{valueText}</Text>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    card: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: radius.lg, padding: spacing.lg, marginBottom: spacing.sm },
    flush: { padding: 0, overflow: 'hidden' },
    gap: { gap: spacing.sm },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, marginTop: spacing.xl, marginBottom: spacing.sm, marginHorizontal: 2, minHeight: 44 },
    headTitle: { ...type.bodyStrong, fontSize: type.size.lg, color: c.text, flexShrink: 1 },
    scope: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    tag: { minHeight: 22, paddingHorizontal: spacing.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: c.border, justifyContent: 'center', alignSelf: 'flex-start' },
    tagStrong: { borderColor: c.borderStrong },
    tagText: { ...type.body, fontSize: type.size.xs, color: c.textMuted },
    tagTextStrong: { color: c.text },
    emptyTitle: { ...type.bodyStrong, fontSize: type.size.base, color: c.text, marginBottom: spacing.xs },
    cap: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    meter: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 30 },
    meterLabel: { ...type.body, fontSize: type.size.md, color: c.text, width: 84 },
    cells: { flex: 1, flexDirection: 'row', gap: 2 },
    cell: { flex: 1, height: 10 },
    meterValue: { ...type.body, fontSize: type.size.sm, color: c.textMuted, width: 78, textAlign: 'right', fontVariant: ['tabular-nums'] },
    hbar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
    track: { flex: 1, height: 8 },
  });
