/**
 * Speed: the fastest download and the average per place, the Boost card (hidden until a Boost download exists), the busiest
 * day and hour, and how fast downloads ran. The heatmap and the histogram answer taps and drags.
 */
import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { empty, statsCopy as C } from '../../constants/copy';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { Card, EmptyCard, HBar, SecHead, type SectionProps, useStatsStyles } from './cards';
import { Heatmap, Histogram, type HeatCell } from './charts';
import { Clock, Speedo, SPEEDO_FULL_SCALE } from './pictures';
import { SPEED_LABELS } from '../../utils/stats/slice';
import { fmtCount, fmtHour, fmtSize, fmtSpeed, shortDate, sourceLabel } from '../../utils/stats/format';
import { dayKey, dayNumber } from '../../utils/stats/time';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SHORT_DAYS = DAYS.map((d) => d.slice(0, 3));
const HOUR_LABELS = ['00', '06', '12', '18', '23'];
const MB = 1024 * 1024;

export function SpeedSection({ cards }: SectionProps) {
  const { s, colors, ink } = useStatsStyles();
  const h = useMemo(() => makeStyles(colors), [colors]);
  const [cell, setCell] = useState<HeatCell | null>(null);
  const [bar, setBar] = useState(-1);
  const heat = cards.heat;
  const hist = cards.hist;
  const f = cards.fastest;
  const avg = cards.speedByVia;
  const top = Math.max(1, ...avg.map((a) => a.bps));
  const boost = cards.boost;
  const viaName = (via: string) => C.vias[via as keyof typeof C.vias] ?? sourceLabel(via);

  const heatSel = cell ? heat.cells[cell.d][cell.h] : 0;
  const heatText = cell
    ? C.speed.heatRead(DAYS[cell.d], fmtHour(cell.h), fmtHour((cell.h + 1) % 24), fmtCount(heatSel), heat.busiest?.row === cell.d && heat.busiest?.hour === cell.h)
    : '';
  const range = (i: number): [string, string] => {
    const l = SPEED_LABELS[i];
    if (l.startsWith('<')) return ['0', l.slice(1)];
    if (l.endsWith('+')) return [l.slice(0, -1), ''];
    const [a, b] = l.split('–');
    return [a, b];
  };
  const tallest = hist.tallest;
  const histSentence = tallest == null ? '' : range(tallest)[1] === '' ? C.speed.histTop(range(tallest)[0]) : C.speed.histMost(range(tallest)[0], range(tallest)[1]);
  const histSel = bar >= 0 ? C.speed.histRead(SPEED_LABELS[bar], fmtCount(hist.counts[bar])) : '';

  return (
    <View>
      <SecHead title={C.speed.title} scope={C.speed.scope} />
      <Card gap>
        <View style={h.top}>
          <View style={h.topL}>
            <Text style={s.cap}>{C.speed.fastest}</Text>
            <Text style={h.big}>{f ? fmtSpeed(f.value) : '—'}</Text>
            {f ? (
              <Text style={s.cap}>{`${f.via ? C.viaShort[f.via as keyof typeof C.viaShort] ?? sourceLabel(f.via) : '—'} · ${shortDate(dayNumber(dayKey(f.at * 1000)))}`}</Text>
            ) : null}
          </View>
          <Speedo v={f ? f.value / MB : 0} max={SPEEDO_FULL_SCALE / MB} ink={ink} />
        </View>
        {avg.length > 0 ? <Text style={h.sub}>{C.speed.bySource}</Text> : null}
        {avg.map((a) => (
          <HBar key={a.via} label={viaName(a.via)} fraction={a.bps / top} valueText={fmtSpeed(a.bps)} />
        ))}
        {cards.debridFaster != null && cards.debridFaster >= 1 ? <Text style={s.cap}>{C.speed.debridFaster(cards.debridFaster.toFixed(1))}</Text> : null}
      </Card>

      {boost ? (
        <Card gap>
          <Text style={h.sub}>{`${C.speed.boost} · ${fmtCount(boost.downloads)} ${C.speed.boosted}`}</Text>
          <View style={h.boostBar} accessible accessibilityLabel={`${C.speed.wifi} ${fmtSize(boost.wifiBytes)}, ${C.speed.mobile} ${fmtSize(boost.mobileBytes)}`}>
            <View style={{ flex: Math.max(1, 100 - boost.mobilePct), backgroundColor: ink.data }} />
            <View style={{ flex: Math.max(1, boost.mobilePct), backgroundColor: ink.hi }} />
          </View>
          <View style={h.legend}>
            <Text style={s.cap}>{`${C.speed.wifi} ${fmtSize(boost.wifiBytes)}`}</Text>
            <Text style={s.cap}>{`${C.speed.mobile} ${fmtSize(boost.mobileBytes)}`}</Text>
          </View>
          <Text style={s.cap}>{C.speed.boostOf}</Text>
          {cards.boostFaster != null ? <Text style={s.cap}>{C.speed.boostFaster(cards.boostFaster.toFixed(1))}</Text> : null}
        </Card>
      ) : null}

      {heat.ready ? (
        <Card gap>
          <Text style={h.sub}>{C.speed.busiest}</Text>
          {heat.peakHour != null ? (
            <View style={h.top}>
              <Text style={[s.cap, h.topL]}>{C.speed.usually(fmtHour(heat.peakHour))}</Text>
              <Clock hour={heat.peakHour} ink={ink} />
            </View>
          ) : null}
          <Heatmap
            cells={heat.cells}
            dayLabels={SHORT_DAYS}
            hourLabels={HOUR_LABELS}
            selected={cell}
            onSelect={setCell}
            selectedText={heatText}
            label={C.speed.heatLabel}
            ink={ink}
          />
          <Text style={s.cap}>{heatText || C.speed.heatHint}</Text>
        </Card>
      ) : (
        <EmptyCard e={empty.statsSpeed} />
      )}

      {hist.total > 0 ? (
        <Card gap>
          <Text style={h.sub}>{C.speed.histTitle}</Text>
          <Histogram
            buckets={SPEED_LABELS.map((label, i) => ({ label, value: hist.counts[i] }))}
            selected={bar}
            onSelect={setBar}
            selectedText={histSel}
            label={C.speed.histTitle}
            ink={ink}
          />
          <Text style={s.cap}>{histSel || histSentence}</Text>
        </Card>
      ) : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    topL: { flex: 1, gap: 2 },
    big: { ...type.heading, fontSize: type.size.xl, color: c.text, fontVariant: ['tabular-nums'] },
    sub: { ...type.bodyStrong, fontSize: type.size.md, color: c.text },
    boostBar: { flexDirection: 'row', height: 10, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: c.surfaceRaised },
    legend: { flexDirection: 'row', justifyContent: 'space-between' },
  });
