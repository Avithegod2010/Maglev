/**
 * Blocker: how many requests the browser's ad blocker stopped, overall (never per site). The data and time it saved are
 * estimates and say so. Rows for trackers and cookie notices only show once something counts them.
 */
import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { empty, statsCopy as C } from '../../constants/copy';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { Button } from '../ui';
import { Card, EmptyCard, HBar, SecHead, Tag, type SectionProps, useStatsStyles } from './cards';
import { fmtCount, fmtDuration, fmtSize, shortDate } from '../../utils/stats/format';
import { dayNumber } from '../../utils/stats/time';

export function BlockerSection({ cards }: SectionProps) {
  const { s, colors } = useStatsStyles();
  const h = useMemo(() => makeStyles(colors), [colors]);
  const [how, setHow] = useState(false);
  const b = cards.blocker;
  const total = b.blocked + b.cookies;
  const split = b.trackers > 0 || b.cookies > 0;
  const sub = b.cookies > 0 ? C.blocker.sub : C.tiles.blockedSub;
  const est = (title: string, value: string) => (
    <View style={h.est} accessible accessibilityLabel={`${title}, ${C.blocker.about} ${value}, ${C.blocker.estimate}`}>
      <View style={{ flex: 1 }}>
        <Text style={s.cap}>{title}</Text>
        <Text style={h.estV}>{`${C.blocker.about} ${value}`}</Text>
      </View>
      <Tag label={C.blocker.estimate} strong />
    </View>
  );
  return (
    <View>
      <SecHead title={C.blocker.title} />
      {total === 0 ? (
        <EmptyCard e={empty.statsBlocker} />
      ) : (
        <Card gap>
          <Text style={s.cap}>{C.blocker.lead}</Text>
          <Text style={h.big} accessibilityLabel={`${fmtCount(total)} ${sub}`}>
            {fmtCount(total)}
          </Text>
          <Text style={s.cap}>{sub}</Text>
          {split ? (
            <>
              <HBar label={C.blocker.ads} fraction={b.ads / total} valueText={fmtCount(b.ads)} />
              <HBar label={C.blocker.trackers} fraction={b.trackers / total} valueText={fmtCount(b.trackers)} />
              {b.cookies > 0 ? <HBar label={C.blocker.cookies} fraction={b.cookies / total} valueText={fmtCount(b.cookies)} /> : null}
            </>
          ) : (
            <HBar label={C.blocker.adsAndTrackers} fraction={1} valueText={fmtCount(b.blocked)} />
          )}
          {est(C.blocker.dataSaved, fmtSize(b.dataBytes))}
          {est(C.blocker.timeSaved, fmtDuration(Math.round(b.secs)))}
          {b.startsBeforeSince && b.since ? <Text style={s.cap}>{C.blocker.since(shortDate(dayNumber(b.since)))}</Text> : null}
        </Card>
      )}
      <View style={h.howRow}>
        <Button label={C.blocker.howTitle} variant="secondary" fullWidth onPress={() => setHow((v) => !v)} />
      </View>
      {how ? <Text style={[s.cap, h.how]}>{C.blocker.how}</Text> : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    big: { ...type.heading, fontSize: type.size.display, lineHeight: 37, color: c.text, fontVariant: ['tabular-nums'] },
    est: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52, borderTopWidth: 1, borderTopColor: c.border, paddingTop: spacing.sm },
    estV: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    howRow: { marginTop: spacing.xs },
    how: { marginTop: spacing.sm, paddingHorizontal: spacing.xs },
  });
