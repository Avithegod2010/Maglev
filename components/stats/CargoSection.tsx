/**
 * Cargo: where finished downloads came from (a train of wagons and a legend), and the sites they came from (a route line).
 * Cargo counts finished downloads only, so its percents are of finished bytes, not of everything the hero moved.
 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { empty, statsCopy as C } from '../../constants/copy';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { SegmentedControl } from '../ui';
import { PressableScale } from '../ui/PressableScale';
import { CargoTrain, RouteLine, type CargoKind } from './pictures';
import { Card, EmptyCard, SecHead, type SectionProps, useStatsStyles } from './cards';
import { cargoByVia, topSites } from '../../utils/stats/slice';
import { fmtCount, fmtSize } from '../../utils/stats/format';

const kindOf = (via: string): CargoKind => (via === '' ? 'unknown' : (via as CargoKind));
const nameOf = (via: string): string => (via === '' ? C.vias.unknown : C.vias[via as keyof typeof C.vias] ?? via);

export function CargoSection({ slice, kind }: SectionProps) {
  const { s, colors, ink } = useStatsStyles();
  const h = React.useMemo(() => makeStyles(colors), [colors]);
  const [measure, setMeasure] = useState<'size' | 'count'>('size');
  const [by, setBy] = useState<'count' | 'size'>('count');
  const [pick, setPick] = useState(-1);
  const cargo = cargoByVia(slice, measure);
  const sites = topSites(slice, by);
  const topSite = Math.max(1, ...sites.map((x) => (by === 'count' ? x.count : x.bytes)));
  const valueOf = (v: { bytes: number; count: number }) => (measure === 'size' ? fmtSize(v.bytes) : C.cargo.items(fmtCount(v.count)));
  const chosen = pick >= 0 && pick < cargo.rows.length ? cargo.rows[pick] : cargo.rows[0];
  const sel = pick >= 0 && pick < cargo.rows.length;
  void kind;
  return (
    <View>
      <SecHead
        title={C.cargo.title}
        right={
          <View style={h.seg}>
            <SegmentedControl
              options={[{ value: 'size', label: C.cargo.size }, { value: 'count', label: C.cargo.count }] as const}
              value={measure}
              onChange={setMeasure}
              accessibilityLabel={C.cargo.measureLabel}
            />
          </View>
        }
      />
      {cargo.empty ? (
        <EmptyCard e={empty.statsCargo} />
      ) : (
        <Card gap>
          <CargoTrain
            wagons={cargo.rows.map((r) => ({ kind: kindOf(r.via), pct: r.pct, label: nameOf(r.via) }))}
            selected={sel ? pick : -1}
            onSelect={setPick}
            label={cargo.rows.map((r) => `${nameOf(r.via)} ${r.pct}%`).join(', ')}
            ink={ink}
          />
          <Text style={s.cap}>
            {`${sel ? C.cargo.selected : C.cargo.biggest}: ${nameOf(chosen.via)}, ${chosen.pct}% ${measure === 'size' ? C.cargo.ofFinishedBytes : C.cargo.ofDownloads}`}
          </Text>
          {cargo.rows.map((r, i) => (
            <PressableScale
              key={r.via || 'unknown'}
              onPress={() => setPick(pick === i ? -1 : i)}
              accessibilityRole="button"
              accessibilityLabel={`${nameOf(r.via)}, ${r.pct}%, ${valueOf(r)}`}
              accessibilityState={{ selected: pick === i }}
              style={[h.leg, pick === i && h.legOn]}
            >
              <Text style={h.legName} numberOfLines={1}>
                {nameOf(r.via)}
              </Text>
              <Text style={h.legPct}>{`${r.pct}%`}</Text>
              <Text style={h.legVal}>{valueOf(r)}</Text>
            </PressableScale>
          ))}
          {cargo.olderLeftOut ? <Text style={s.cap}>{C.cargo.olderLeftOut}</Text> : null}
        </Card>
      )}
      <SecHead
        title={C.sites.title}
        right={
          <View style={h.seg}>
            <SegmentedControl
              options={[{ value: 'count', label: C.cargo.count }, { value: 'size', label: C.cargo.size }] as const}
              value={by}
              onChange={setBy}
              accessibilityLabel={C.sites.rankLabel}
            />
          </View>
        }
      />
      {sites.length === 0 ? (
        <EmptyCard e={empty.statsSites} />
      ) : (
        <Card gap>
          <Text style={s.cap}>{C.sites.lead}</Text>
          <RouteLine
            stops={sites.map((x, i) => ({
              name: x.host,
              note: x.debrid ? C.sites.debridTag : i === 0 ? C.sites.mainTag : undefined,
              valueText: by === 'count' ? C.cargo.items(fmtCount(x.count)) : fmtSize(x.bytes),
              fraction: (by === 'count' ? x.count : x.bytes) / topSite,
            }))}
            label={sites.map((x) => x.host).join(', ')}
            ink={ink}
          />
        </Card>
      )}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    seg: { width: 150 },
    leg: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.xs, borderTopWidth: 1, borderTopColor: c.border },
    legOn: { backgroundColor: c.surfaceRaised },
    legName: { ...type.body, fontSize: type.size.md, color: c.text, flex: 1 },
    legPct: { ...type.bodyStrong, fontSize: type.size.md, color: c.text, minWidth: 40, textAlign: 'right', fontVariant: ['tabular-nums'] },
    legVal: { ...type.body, fontSize: type.size.sm, color: c.textMuted, minWidth: 64, textAlign: 'right', fontVariant: ['tabular-nums'] },
  });
