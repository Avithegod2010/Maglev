/**
 * Overview: the Pixel city with the big total, then four tiles that each lead to the section that explains them.
 * The city picks a building with a tap or a drag; the readout under it says what that building holds.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { empty, statsCopy as C } from '../../constants/copy';
import { IconButton } from '../ui';
import { PixelCity } from './PixelCity';
import { BigValue, StatCard } from './StatCard';
import { Crates, Hourglass } from './pictures';
import { useCountUp } from './CountUp';
import { type SectionKey, type SectionProps, useStatsStyles } from './cards';
import { allBuckets } from '../../utils/stats/slice';
import { hourReady, mergeLive, vsPrevious } from '../../utils/stats/delight';
import { bucketsFor, busiestBucket, firstBucketIndex, mostInOneRange, rangeHolds, type StatsRange } from '../../utils/stats/insights';
import { bucketReadout, durationParts, fmtCount, fmtDuration, fmtSize, rangeCaption, rangeTitle, shortDate } from '../../utils/stats/format';
import type { LiveCounts } from '../../utils/stats/recorder';

export interface OverviewProps extends SectionProps {
  /** The week, month or year on screen. Null on All. */
  range: StatsRange | null;
  live: LiveCounts;
  off: boolean;
  onGo: (section: SectionKey) => void;
}

export function OverviewSection({ slice, cards, today, kind, range, live, off, onGo }: OverviewProps) {
  const { s, colors, ink } = useStatsStyles();
  const h = useMemo(() => makeStyles(colors), [colors]);
  const [info, setInfo] = useState(false);
  const daily = useMemo(() => mergeLive(slice.dailyAll, live), [slice.dailyAll, live]);
  const buckets = useMemo(() => (range ? bucketsFor(range, daily, today) : allBuckets(slice, today)), [range, daily, slice, today]);
  const busiest = useMemo(() => busiestBucket(buckets), [buckets]);
  const minIndex = useMemo(() => firstBucketIndex(buckets, slice.firstDay), [buckets, slice.firstDay]);
  const inert = off || cards.empty;
  const unit = kind === 'year' ? 'week' : kind === 'all' ? 'month' : 'day';

  const [sel, setSel] = useState(-1);
  // Live counts refresh the buckets about twice a second while something downloads, so the pick is only redone when the range
  // itself changes. Otherwise the train would jump back to today a second after the user moved it.
  const pickedFor = useRef<string | null>(null);
  useEffect(() => {
    const key = `${kind}:${slice.range.start}:${slice.range.end}:${inert ? 1 : 0}`;
    if (pickedFor.current === key) {
      setSel((cur) => (cur >= buckets.length ? buckets.length - 1 : cur));
      return;
    }
    pickedFor.current = key;
    const cur = buckets.findIndex((b) => b.current);
    setSel(inert ? -1 : cur >= 0 ? cur : busiest);
  }, [buckets, busiest, inert, kind, slice.range]);

  const nudge = useCallback(
    (d: number) => {
      if (inert) return;
      setSel((cur) => Math.max(minIndex, Math.min(buckets.length - 1, (cur < 0 ? Math.max(minIndex, busiest) : cur) + d)));
    },
    [inert, minIndex, buckets.length, busiest],
  );

  const title = range ? rangeTitle(range, today) : C.allTitle;
  const b = sel >= 0 ? buckets[sel] : null;
  let r1 = '';
  let r2 = '';
  if (off) {
    r1 = C.off.title;
    r2 = C.off.body;
  } else if (cards.empty) {
    r1 = kind === 'all' ? empty.statsAll.title : `Nothing downloaded in ${title}`;
    r2 = kind === 'all' ? empty.statsAll.body : 'When a download finishes, its building goes up';
  } else if (b) {
    r1 = `${b.label}${b.current ? ' · so far' : ''}${sel === busiest ? ` · busiest ${b.noun}` : ''}`;
    r2 = bucketReadout(b);
  }
  const hint = !inert && b ? `Drag the train to read each ${unit}` : '';

  const vs = useMemo(() => {
    if (off || !range) return null;
    return vsPrevious(daily, range, today)?.text ?? null;
  }, [off, range, daily, today]);
  const caption = off ? C.off.title : range ? rangeCaption(range, today) : C.hero.all;
  const total = useCountUp(fmtSize(cards.downloaded));
  const peak = !inert && cards.heat.ready ? cards.heat.peakHour : null;
  const mostSecs = useMemo(
    () => (range ? mostInOneRange([], range, undefined, slice.firstDay, slice.dailyAll) : cards.activeSecs),
    [range, slice.firstDay, slice.dailyAll, cards.activeSecs],
  );
  const places = cards.topPlace;

  return (
    <View>
      <View style={[s.card, s.flush, { marginTop: spacing.md }]}>
        <View style={h.hero}>
          <Text style={h.big} accessibilityLabel={off ? C.off.title : fmtSize(cards.downloaded)}>
            {off ? '—' : total}
          </Text>
          <View style={h.lblRow}>
            <Text style={h.lbl}>{caption}</Text>
            <IconButton icon="about" size={16} color={colors.textMuted} accessibilityLabel="What is this?" onPress={() => setInfo((v) => !v)} />
          </View>
          {vs ? <Text style={h.vs}>{vs}</Text> : null}
          {kind === 'all' && slice.firstDay != null ? <Text style={h.vs}>{C.hero.since(shortDate(slice.firstDay))}</Text> : null}
          {info ? <Text style={h.cap}>{`Each building is one ${unit}. Taller means more downloaded. The train shows the ${unit}: drag it along the rail.`}</Text> : null}
        </View>
        <PixelCity
          kind={kind === 'all' ? 'year' : kind}
          buckets={buckets}
          busiest={inert ? -1 : busiest}
          selected={sel}
          minIndex={minIndex}
          peakHour={peak}
          finished={inert ? 0 : cards.finished}
          live={live.running && (range ? rangeHolds(range, today) : true)}
          inert={inert}
          onPick={setSel}
          busiestLabel={`Busiest ${unit}`}
          accessibilityLabel={`Pixel city for ${title}. Each building is one ${unit}.`}
          valueText={[r1, r2].filter(Boolean).join(', ')}
        />
        <View style={h.readRow}>
          {inert ? null : (
            <View style={h.flip}>
              <IconButton icon="chevron-right" size={24} accessibilityLabel={`Previous ${unit}`} disabled={sel <= minIndex} onPress={() => nudge(-1)} />
            </View>
          )}
          <View style={h.readout} accessibilityLiveRegion="polite">
            <Text style={h.r1}>{r1}</Text>
            {r2 ? <Text style={h.r2}>{r2}</Text> : null}
            {hint ? <Text style={h.hint}>{hint}</Text> : null}
          </View>
          {inert ? null : (
            <IconButton icon="chevron-right" size={24} accessibilityLabel={`Next ${unit}`} disabled={sel >= buckets.length - 1} onPress={() => nudge(1)} />
          )}
        </View>
      </View>

      <View style={h.grid}>
          <StatCard
            title={C.tiles.finished}
            value={<BigValue text={fmtCount(cards.finished)} tone={cards.finished ? 'normal' : 'dim'} />}
            sub={cards.finished > 0 ? (cards.failed > 0 ? C.tiles.failed(fmtCount(cards.failed)) : C.tiles.noneFailed) : ''}
            picture={<Crates finished={cards.finished} ink={ink} />}
            onPress={() => onGo('saved')}
            accessibilityLabel={`Finished: ${cards.finished}${cards.failed ? `, ${cards.failed} failed` : ''}`}
          />
          <StatCard
            title={C.tiles.time}
            value={cards.activeSecs > 0 ? <BigValue parts={durationParts(cards.activeSecs)} /> : <BigValue text="0 min" tone="dim" />}
            sub={C.tiles.timeSub}
            picture={<Hourglass fraction={mostSecs > 0 ? Math.min(1, cards.activeSecs / mostSecs) : 0} ink={ink} />}
            onPress={() => onGo('speed')}
            accessibilityLabel={`Time spent downloading: ${cards.activeSecs > 0 ? fmtDuration(cards.activeSecs) : '0 min'}`}
          />
          <StatCard
            title={C.tiles.topSource}
            value={<BigValue text={places ? C.viaShort[places.via as keyof typeof C.viaShort] ?? '—' : '—'} tone={places ? 'normal' : 'dim'} />}
            sub={places ? C.tiles.ofBytes(places.pct) : C.tiles.notEnough}
            box="none"
            icon="download"
            iconColor={places ? ink.data : ink.lineStrong}
            onPress={() => onGo('cargo')}
            accessibilityLabel={places ? `Top place: ${C.viaShort[places.via as keyof typeof C.viaShort]}, ${C.tiles.ofBytes(places.pct)}` : `Top place: ${C.tiles.notEnough}`}
          />
          <StatCard
            title={C.tiles.blocked}
            value={<BigValue text={fmtCount(cards.blocker.blocked + cards.blocker.cookies)} tone={cards.blocker.blocked ? 'normal' : 'dim'} />}
            sub={cards.blocker.blocked === 0 && !slice.blockedSince ? C.tiles.countingFromToday : C.tiles.blockedSub}
            box="none"
            icon="shield"
            iconColor={cards.blocker.blocked ? ink.data : ink.lineStrong}
            onPress={() => onGo('blocker')}
            accessibilityLabel={`Blocked: ${cards.blocker.blocked}, ${C.tiles.blockedSub}`}
          />
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    hero: { paddingTop: 14, paddingHorizontal: 14, paddingBottom: 10, gap: 2 }, // design-exception: hero padding is tuned to the 37 px big-number line height
    big: { ...type.heading, fontSize: type.size.display, lineHeight: 37, color: c.text, fontVariant: ['tabular-nums'] },
    lblRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginRight: -10, minHeight: 28 }, // design-exception: pulls the info button to the card edge
    lbl: { ...type.body, fontSize: type.size.md, color: c.textMuted, flex: 1 },
    cap: { ...type.body, fontSize: type.size.md, color: c.text, marginTop: spacing.xs },
    vs: { ...type.body, fontSize: type.size.md, color: c.textMuted, fontVariant: ['tabular-nums'] },
    readRow: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 2, minHeight: 64 }, // design-exception: 2 px optical inset for the readout dividers, 64 px row is chart geometry
    readout: { flex: 1, paddingVertical: spacing.md, paddingHorizontal: spacing.xs, alignItems: 'center', gap: 2 },
    flip: { transform: [{ scaleX: -1 }] },
    r1: { ...type.bodyStrong, fontSize: type.size.base, color: c.text, textAlign: 'center' },
    r2: { ...type.mono, fontSize: type.size.sm, color: c.textMuted, textAlign: 'center' },
    hint: { ...type.body, fontSize: type.size.sm, color: c.textMuted, textAlign: 'center' },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  });
