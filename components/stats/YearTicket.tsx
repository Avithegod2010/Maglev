/**
 * The year ticket: a card in Records (the teaser outside December and January), and a sheet that shows the ticket, lets the
 * person pick which lines it holds, and shares it as a PNG. The picture is drawn on the phone from the ticket view itself and
 * nothing is sent anywhere until the person picks a target in Android's share sheet.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findNodeHandle, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { maglevEngine } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useEngineActions } from '../../context/EngineContext';
import { ThemeColors, buildColors, radius, spacing, type } from '../../constants/theme';
import { notices, statsCopy as C } from '../../constants/copy';
import { Button, Sheet } from '../ui';
import { PressableScale } from '../ui/PressableScale';
import { PixelIcon } from '../PixelIcon';
import { Card, SecHead, type SectionProps, useStatsStyles } from './cards';
import { getStatsStore } from '../../utils/stats';
import { asSliceRange, type Slice } from '../../utils/stats/slice';
import {
  barcodeBars, getTicketOptions, setTicketOptions, ticketFileName, ticketLines, ticketWindow, yearRange, TICKET_OPTION_KEYS,
  type TicketLines, type TicketOptions, type TicketWindow,
} from '../../utils/stats/ticket';

/** Does that year have at least one finished download? Without one there is nothing to put on a ticket. */
export const yearHasFinishes = (daily: Slice['dailyAll'], year: number): boolean => daily.some((d) => d.day.startsWith(`${year}-`) && d.finished > 0);

/** The ticket window for now, and whether the screen has something to offer in it. */
export function useTicketOffer(daily: Slice['dailyAll'], now: number): TicketWindow & { ready: boolean } {
  const win = useMemo(() => ticketWindow(now), [now]);
  return { ...win, ready: win.offered && yearHasFinishes(daily, win.year) };
}

/** The ticket itself. Always the dark theme, so the shared image looks the same whatever the phone is set to. */
export function TicketView({ lines, width, viewRef }: { lines: TicketLines; width: number; viewRef?: React.Ref<React.ComponentRef<typeof View>> }) {
  const dark = useMemo(() => buildColors('oled', 'lime'), []);
  const t = useMemo(() => makeTicketStyles(dark), [dark]);
  const bars = useMemo(() => barcodeBars(Number(lines.year)), [lines.year]);
  return (
    <View ref={viewRef} collapsable={false} style={[t.ticket, { width }]} accessible accessibilityLabel={`${lines.band}. ${lines.admit}`}>
      <View style={t.band}>
        <Text style={t.bandText}>{lines.band}</Text>
        <PixelIcon name="download" size={16} color={dark.bg} />
      </View>
      <View style={t.body}>
        <View style={t.main}>
          <Text style={t.admit}>{lines.admit}</Text>
          {lines.big ? <Text style={t.big}>{lines.big}</Text> : null}
          {lines.summary ? <Text style={t.summary}>{lines.summary}</Text> : null}
          {lines.rows.map((r) => (
            <View key={r.label} style={t.row}>
              <Text style={t.rowL}>{r.label}</Text>
              <Text style={t.rowV}>{r.value}</Text>
            </View>
          ))}
        </View>
        <View style={t.perf} />
        <View style={t.stub}>
          <Text style={t.yr}>{lines.year}</Text>
          {lines.no ? <Text style={t.no}>{lines.no}</Text> : null}
          <View style={t.barcode}>
            {bars.map((w, i) => (
              <View key={i} style={{ width: w, backgroundColor: i % 2 === 0 ? dark.text : 'transparent' }} />
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

/** The Year in review card: the teaser, or a button that opens the ticket sheet. */
export function YearCard({ slice, off, onOpenTicket, now }: SectionProps & { off: boolean; onOpenTicket: () => void; now: number }) {
  const { s } = useStatsStyles();
  const win = useMemo(() => ticketWindow(now), [now]);
  const hasFinishes = yearHasFinishes(slice.dailyAll, win.year);
  return (
    <View>
      <SecHead title={C.year.title} scope={String(win.year)} />
      <Card gap>
        {!win.offered ? (
          <>
            <Text style={s.emptyTitle}>{C.year.teaser(String(win.year))}</Text>
            <Text style={s.cap}>{C.year.teaserSub}</Text>
          </>
        ) : !hasFinishes || off ? (
          <Text style={s.cap}>{C.year.nothing}</Text>
        ) : (
          <>
            <Text style={s.cap}>{C.year.here(String(win.year))}</Text>
            <Button label={C.year.shareTicket} variant="secondary" fullWidth onPress={onOpenTicket} />
          </>
        )}
      </Card>
    </View>
  );
}

/** The sheet: the ticket as it will look, a tick for each line, and Share image. */
export function TicketSheet({ visible, onClose, now }: { visible: boolean; onClose: () => void; now: number }) {
  const { s, colors } = useStatsStyles();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useEngineActions();
  const win = useMemo(() => ticketWindow(now), [now]);
  const [opts, setOpts] = useState<TicketOptions>(() => getTicketOptions());
  const [year, setYear] = useState<Slice | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<React.ComponentRef<typeof View>>(null);
  const { width: screenW } = useWindowDimensions();
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    getStatsStore()
      .then((st) => st.slice(asSliceRange(yearRange(win.year))))
      .then((sl) => alive && setYear(sl))
      .catch(() => alive && setYear(null));
    return () => {
      alive = false;
    };
  }, [visible, win.year]);
  const lines = useMemo(() => (year ? ticketLines(year, win, opts, now) : null), [year, win, opts, now]);
  const flip = useCallback((k: keyof TicketOptions) => {
    setOpts((cur) => {
      const next = { ...cur, [k]: !cur[k] };
      setTicketOptions(next);
      return next;
    });
  }, []);
  const share = useCallback(async () => {
    const tag = findNodeHandle(ref.current);
    if (tag == null || busy) return;
    setBusy(true);
    try {
      const res = await maglevEngine.shareViewPng(tag, 1080, ticketFileName(win.year));
      if (!res.ok) showNotice({ message: notices.statsTicketFailed });
    } catch {
      showNotice({ message: notices.statsTicketFailed });
    } finally {
      setBusy(false);
    }
  }, [busy, win.year, showNotice]);
  return (
    <Sheet visible={visible} onClose={onClose} title={C.year.sheetTitle(String(win.year))} subtitle={C.year.sheetLead}>
      {lines ? <TicketView lines={lines} width={Math.min(360, screenW - 2 * spacing.lg)} viewRef={ref} /> : null}
      <Text style={[s.cap, { marginTop: spacing.md }]}>{C.year.show}</Text>
      {TICKET_OPTION_KEYS.map((k) => (
        <PressableScale
          key={k}
          onPress={() => flip(k)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: opts[k] }}
          accessibilityLabel={C.year.options[k]}
          style={styles.opt}
        >
          <PixelIcon name={opts[k] ? 'check' : 'checkbox-empty'} size={20} color={colors.text} />
          <Text style={styles.optText}>{C.year.options[k]}</Text>
        </PressableScale>
      ))}
      <Text style={[s.cap, { marginVertical: spacing.sm }]}>{C.year.privacyNote}</Text>
      <Button label={C.year.shareImage} fullWidth disabled={!lines || busy} onPress={share} />
    </Sheet>
  );
}

const makeStyles = (_c: ThemeColors) =>
  StyleSheet.create({
  opt: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  optText: { ...type.body, fontSize: type.size.base, flex: 1 },
  });

const makeTicketStyles = (c: ThemeColors) =>
  StyleSheet.create({
    ticket: { backgroundColor: c.surfaceRaised, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, overflow: 'hidden', alignSelf: 'center' },
    band: { backgroundColor: c.accent, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
    bandText: { ...type.mono, fontSize: type.size.sm, color: c.bg, letterSpacing: 0.5 },
    body: { flexDirection: 'row' },
    main: { flex: 1, padding: spacing.md, gap: 2 },
    admit: { ...type.mono, fontSize: type.size.xs, color: c.textMuted },
    big: { ...type.heading, fontSize: type.size.xl, color: c.text, fontVariant: ['tabular-nums'] },
    summary: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginBottom: spacing.xs },
    row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, paddingVertical: 4, borderTopWidth: 1, borderTopColor: c.borderStrong },
    rowL: { ...type.mono, fontSize: type.size.xs, color: c.textMuted },
    rowV: { ...type.mono, fontSize: type.size.xs, color: c.text, flexShrink: 1, textAlign: 'right' },
    perf: { width: 2, backgroundColor: c.borderStrong, opacity: 0.6 },
    stub: { width: 84, padding: spacing.sm, alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
    yr: { ...type.mono, fontSize: type.size.lg, color: c.text },
    no: { ...type.mono, fontSize: type.size.xs, color: c.textMuted, textAlign: 'center' },
    barcode: { flexDirection: 'row', height: 30, gap: 1, alignSelf: 'stretch', overflow: 'hidden' },
  });
