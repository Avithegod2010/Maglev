/**
 * Records: streaks and milestone tickets (all time), the year in review, and the Departure board of raw numbers.
 * A ticket's New chip stays until the person leaves this section, then the ticket is marked seen.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { empty, statsCopy as C } from '../../constants/copy';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { PressableScale } from '../ui/PressableScale';
import { PixelIcon } from '../PixelIcon';
import { Card, EmptyCard, SecHead, type SectionProps, useStatsStyles } from './cards';
import { Fire, Flap, MilestoneTickets, UpDown, type MilestoneTicket } from './pictures';
import { YearCard } from './YearTicket';
import { fireStage } from '../../utils/stats/delight';
import { getStatsStore } from '../../utils/stats';
import { fmtCount, fmtDays, fmtDuration, fmtSize, shortDate, spanLabel } from '../../utils/stats/format';
import { recordsOf } from '../../utils/stats/slice';
import { dayKey, dayNumber } from '../../utils/stats/time';
import { useMotion } from '../ui/useMotion';

const GB = 1024 ** 3;
const TITLES: Record<string, string> = { gb100: '100 GB', dl1000: '1,000', first4k: '4K', firstDebrid: 'Debrid', night50: 'Night train', tb1: '1 TB', dl5000: '5,000' };
const ORDER = ['gb100', 'dl1000', 'first4k', 'streak', 'firstDebrid', 'night50', 'tb1', 'dl5000'] as const;

export function RecordsSection({ slice, cards, today, kind, off, now, onTicket }: SectionProps & { off: boolean; now: number; onTicket: () => void }) {
  const { s, colors, ink } = useStatsStyles();
  const h = useMemo(() => makeStyles(colors), [colors]);
  const m = useMotion();
  const [board, setBoard] = useState(false);
  const rec = useMemo(() => recordsOf(slice, today), [slice, today]);
  const hasStreak = slice.dailyAll.some((d) => d.finished > 0);
  const dateOf = (at: number) => shortDate(dayNumber(dayKey(at * 1000)));

  const view = (key: string) => (key === 'streak' ? rec.streak : rec.tickets.find((t) => t.key === key));
  const tickets: MilestoneTicket[] = [];
  for (const key of ORDER) {
    const t = view(key);
    if (!t) continue;
    if (key === 'streak') {
      if (t.reached && t.from != null && t.to != null) tickets.push({ key, title: `${t.days} days`, sub: C.streak.milestones.streak, date: spanLabel(t.from, t.to), state: 'earned' });
      continue;
    }
    if (t.reached) {
      tickets.push({ key, title: TITLES[key], sub: C.streak.milestones[key as 'gb100'] as string, date: t.at != null ? dateOf(t.at) : undefined, state: t.fresh ? 'new' : 'earned', chip: t.fresh ? C.streak.fresh : undefined });
    } else if (t.progress) {
      const sub = key === 'tb1' ? C.streak.milestones.tb1(fmtCount(Math.floor(t.progress.have / GB))) : C.streak.milestones.dl5000(fmtCount(t.progress.have));
      tickets.push({ key, title: TITLES[key], sub, state: 'locked', chip: C.streak.notYet });
    }
  }

  // Mark the new tickets seen when the person leaves this section (or the screen), not while they are looking at them.
  const fresh = useRef<string[]>([]);
  fresh.current = rec.tickets.filter((t) => t.fresh).map((t) => t.key);
  useEffect(
    () => () => {
      if (fresh.current.length > 0) void getStatsStore().then((st) => st.markMilestonesSeen(fresh.current)).catch(() => {});
    },
    [],
  );

  const b = cards.board;
  const rows = (title: string, list: [string, string][], picture?: React.ReactNode) => (
    <View key={title}>
      <View style={h.grpRow}>
        <Text style={h.grp}>{title}</Text>
        {picture}
      </View>
      {list.map(([k, v]) => (
        <View key={k} style={h.brow} accessible accessibilityLabel={`${k}: ${v}`}>
          <Text style={h.bk}>{k}</Text>
          <Flap text={v} ink={ink} still={m.disabled} />
        </View>
      ))}
    </View>
  );
  const bd = C.board;
  return (
    <View>
      <SecHead title={C.streak.title} scope={C.streak.scope} />
      {!hasStreak ? (
        <Card gap>
          <View style={h.fireRow}>
            <Fire stage={0} ink={ink} />
            <View style={{ flex: 1 }}>
              <Text style={s.emptyTitle}>{empty.statsStreak.title}</Text>
              <Text style={s.cap}>{empty.statsStreak.body}</Text>
            </View>
          </View>
          <MilestoneTickets tickets={tickets} label={C.streak.ticketsLabel} ink={ink} />
        </Card>
      ) : (
        <Card gap>
          <View style={h.fireRow}>
            <Fire stage={fireStage(rec.current)} ink={ink} />
            <View style={{ flex: 1 }}>
              <Text style={s.cap}>{C.streak.inARow}</Text>
              <Text style={h.big}>{fmtDays(rec.current)}</Text>
              {rec.longest.days >= 2 && rec.longest.from != null && rec.longest.to != null ? (
                <Text style={s.cap}>{C.streak.longest(fmtDays(rec.longest.days), spanLabel(rec.longest.from, rec.longest.to))}</Text>
              ) : null}
            </View>
          </View>
          <View style={h.strip} accessible accessibilityLabel={C.streak.stripLabel}>
            {rec.strip.map((on, i) => (
              <View key={i} style={[h.sq, { backgroundColor: on ? ink.data : ink.raised }, i === rec.strip.length - 1 && { borderWidth: 2, borderColor: ink.hi }]} />
            ))}
          </View>
          <MilestoneTickets tickets={tickets} label={C.streak.ticketsLabel} ink={ink} />
          <Text style={s.cap}>{C.streak.quiet}</Text>
        </Card>
      )}

      <YearCard slice={slice} cards={cards} today={today} kind={kind} off={off} now={now} onOpenTicket={onTicket} />

      <SecHead title={bd.title} />
      <Card flush>
        <PressableScale onPress={() => setBoard((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: board }} accessibilityLabel={`${bd.button}. ${bd.sub}`} style={h.boardBtn}>
          <PixelIcon name="grid" size={20} color={colors.text} />
          <View style={{ flex: 1 }}>
            <Text style={h.bk}>{bd.button}</Text>
            <Text style={s.cap}>{bd.sub}</Text>
          </View>
          <PixelIcon name={board ? 'chevron-down' : 'chevron-right'} size={16} color={colors.textMuted} />
        </PressableScale>
        {board ? (
          <View style={h.board}>
            {rows(bd.p1, [[bd.downloaded, fmtSize(b.torrentDownloaded)], [bd.uploaded, fmtSize(b.torrentUploaded)], [bd.ratio, b.shareRatio == null ? '—' : b.shareRatio.toFixed(2)]], <UpDown down={b.torrentDownloaded} up={b.torrentUploaded} ink={ink} />)}
            {rows(bd.p2, [
              [bd.wifi, fmtSize(b.wifi)],
              [bd.mobile, fmtSize(b.mobile)],
              ...(b.boostMobile > 0 ? ([[bd.boost, fmtSize(b.boostMobile)]] as [string, string][]) : []),
              [bd.debrid, fmtSize(b.throughDebrid)],
            ])}
            {rows(bd.p3, [[bd.firstTry, fmtCount(b.firstTry)], [bd.retried, fmtCount(b.retried)], [bd.failed, fmtCount(b.failed)], [bd.cancelled, fmtCount(b.cancelled)]])}
            {rows(bd.p4, [
              [bd.downloading, b.downloadingSecs > 0 ? fmtDuration(b.downloadingSecs) : '0 min'],
              [bd.avgWait, b.avgWaitSecs == null ? '—' : fmtDuration(Math.max(1, Math.round(b.avgWaitSecs)))],
              [bd.kept, fmtCount(b.recordsKept)],
            ])}
          </View>
        ) : null}
      </Card>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    fireRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    big: { ...type.heading, fontSize: type.size.xl, color: c.text, fontVariant: ['tabular-nums'] },
    strip: { flexDirection: 'row', gap: 2 },
    sq: { flex: 1, aspectRatio: 1 },
    boardBtn: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 56, paddingHorizontal: spacing.lg },
    board: { borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg, paddingHorizontal: spacing.md, paddingBottom: spacing.md },
    grpRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    grp: { ...type.bodyStrong, fontSize: type.size.sm, color: c.textMuted, paddingTop: spacing.md },
    brow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 36, borderBottomWidth: 1, borderBottomColor: c.border },
    bk: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
  });
