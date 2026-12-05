/**
 * The card kit's pixel pictures. One rule for all of them: a 20 x 20 art grid at 2 dp a pixel, so every picture sits in the same
 * 40 dp box (bottom-right of its card), strokes one art pixel, structure muted at 60% plus one accent colour for the part that
 * means something (lime for done and finish, cyan for time and speed). No text inside pictures. With nothing to show they draw an
 * empty outline, never sample data.
 *
 * The bigger pictures further down (cargo train, route line, flaps, ticket stubs) are laid out to their card's width instead. They
 * take finished text and numbers as props, never read the store, and draw nothing that moves except the flaps, which show their final
 * text at once when Remove animations is on.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { alpha, motion, radius, spacing, touch, type, type ThemeColors } from '../../constants/theme';
import { useTheme } from '../../context/ThemeContext';
import { MaglevMark } from '../brand/MaglevMark';
import { MARK_RATIO } from '../brand/markPaths';
import { useReduceMotion } from '../motion/useReduceMotion';
import { PixelIcon } from '../PixelIcon';
import { PressableScale } from '../ui/PressableScale';
import { crateUnit, fmtCount } from '../../utils/stats/format';
import { handTip, isPm } from './clockMath';
import { Pix, PixelPic, rectD } from './pixels';
import { statsInk, type StatsInk } from './ink';
import type { FireStage } from '../../utils/stats/delight';

const N = 20;
const SCALE = 2;
const pic = (p: Pix, structure: string, accent: string, label: string) => <PixelPic w={N} h={N} scale={SCALE} layers={p.layers(structure, accent)} label={label} />;

/** How many crates the Finished picture shows at most. */
export const CRATE_CAP = 6;

/** A wagon of crates, one crate per `crateUnit` finished downloads (never more than six). */
export function Crates({ finished, ink }: { finished: number; ink: StatsInk }) {
  const per = crateUnit(finished, CRATE_CAP);
  const n = finished > 0 ? Math.min(CRATE_CAP, Math.ceil(finished / per)) : 0;
  const P = new Pix(N);
  P.h(0, 19, 16, 's').fill(3, 17, 3, 2, 's').fill(14, 17, 3, 2, 's').p(19, 15, 's');
  for (let i = 0; i < n; i++) {
    const x = 1 + (i % 3) * 6;
    const y = i < 3 ? 11 : 5;
    P.frame(x, y, 5, 5, 'a').h(x + 1, x + 3, y + 2, 'a');
  }
  return pic(P, ink.pic, ink.hi, `${fmtCount(finished)} finished, one crate per ${per === 1 ? 'download' : `${per} downloads`}`);
}

/** Sand in the bottom bulb: this range's time against the most in one range. */
export function Hourglass({ fraction, ink }: { fraction: number; ink: StatsInk }) {
  const o = 2;
  const sides: Record<number, number> = { 3: 2, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6, 9: 6, 10: 5, 11: 4, 12: 3, 13: 2, 14: 2 };
  const P = new Pix(N);
  P.h(o + 1, o + 14, o + 2, 's').h(o + 1, o + 14, o + 15, 's');
  Object.keys(sides).forEach((ys) => {
    const y = Number(ys);
    P.p(o + sides[y], o + y, 's').p(o + 15 - sides[y], o + y, 's');
  });
  const bottom = [14, 13, 12, 11, 10];
  const top = [7, 6, 5, 4, 3];
  const f = Math.max(0, Math.min(1, fraction));
  const k = f > 0 ? Math.max(1, Math.min(5, Math.round(f * 5))) : 0;
  for (let i = 0; i < k; i++) P.h(o + sides[bottom[i]] + 1, o + 14 - sides[bottom[i]], o + bottom[i], 'a');
  for (let j = 0; j < 5 - k && f > 0; j++) P.h(o + sides[top[j]] + 1, o + 14 - sides[top[j]], o + top[j], 'a');
  if (f > 0 && f < 1) P.v(o + 7, o + 8, o + bottom[k - 1] - 1, 'a');
  return pic(P, ink.pic, ink.data, 'Time against your busiest period');
}

/** A compact gauge: a one-pixel arc lit up to the value, and a needle. `v` and `max` in the same unit. */
export function Speedo({ v, max, ink }: { v: number; max: number; ink: StatsInk }) {
  const cx = 10;
  const cy = 16;
  const f = max > 0 && v > 0 ? Math.min(1, v / max) : 0;
  const P = new Pix(N);
  for (let y = cy - 7; y <= cy; y++) {
    for (let x = cx - 7; x <= cx + 7; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d > 7.35 || d <= 6.15) continue;
      const t = 1 - Math.atan2(cy - y, x - cx) / Math.PI;
      P.p(x, y, f > 0 && t <= f + 0.02 ? 'a' : 's');
    }
  }
  P.h(3, 17, 17, 's');
  const ang = Math.PI * (1 - f);
  P.line(cx, cy, Math.round(cx + 5 * Math.cos(ang)), Math.round(cy - 5 * Math.sin(ang)), f > 0 ? 'a' : 's');
  return pic(P, ink.pic, ink.data, 'Speedometer');
}

/** A 12-hour face with one lime hand, and a tiny moon (pm) or sun (am) in the corner. `hour` null: not enough data, no accent. */
export function Clock({ hour, ink }: { hour: number | null; ink: StatsInk }) {
  const cx = 9;
  const cy = 11;
  const P = new Pix(N);
  P.ring(cx, cy, 6, () => 's');
  if (hour != null) {
    const tip = handTip(hour, 4);
    P.line(cx, cy, cx + tip.dx, cy + tip.dy, 'a');
    if (isPm(hour)) P.p(16, 2, 's').p(15, 3, 's').p(16, 4, 's');
    else P.p(16, 2, 's').p(15, 3, 's').p(17, 3, 's').p(16, 4, 's');
  } else P.p(cx, cy, 's');
  return pic(P, ink.pic, ink.hi, hour == null ? 'Not enough downloads yet' : `Usually around ${hour}:00`);
}

const FIRE_SHAPES: Record<1 | 2, string[]> = {
  1: ['', '', '', '', '', '', '.......X', '.......XX', '......XXX', '......XXXX', '.....XXXXX', '.....XXXXXX', '.....XXXXXX', '.....XXXXXX'],
  2: ['', '', '.......X', '.......X....X', '......XX...XX', '...X..XXX..XX', '...X..XXX.XXX', '...XX.XXXXXXX', '..XXX.XXXXXXX', '..XXXXXXXXXXXX', '..XXXXXXXXXXXX', '..XXXXXXXXXXXX', '...XXXXXXXXXX', '....XXXXXXXX'],
};
const FIRE_CORE: Record<1 | 2, [number, number][]> = {
  1: [[7, 10], [7, 11], [8, 11], [7, 12], [8, 12]],
  2: [[7, 8], [7, 9], [8, 9], [6, 10], [7, 10], [8, 10], [9, 10], [6, 11], [7, 11], [8, 11], [9, 11]],
};

/** Pixel fire on muted logs: an ember, a flame, a full fire. A broken streak is just the ember again. */
export function Fire({ stage, ink }: { stage: FireStage; ink: StatsInk }) {
  const o = 2;
  const P = new Pix(N);
  P.h(o + 2, o + 13, o + 14, 's').h(o + 1, o + 3, o + 15, 's').h(o + 12, o + 14, o + 15, 's').p(o + 5, o + 13, 's').p(o + 10, o + 13, 's');
  if (stage === 0) {
    // An ember: three pixels on the logs.
    P.p(o + 7, o + 12, 'a').p(o + 8, o + 12, 'a').p(o + 8, o + 11, 'a');
  } else {
    const rows = FIRE_SHAPES[stage];
    const on = (x: number, y: number) => y >= 0 && y < rows.length && rows[y].charAt(x) === 'X';
    for (let y = 0; y < rows.length; y++) {
      for (let x = 0; x < 16; x++) {
        if (!on(x, y)) continue;
        if (!on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1)) P.p(o + x, o + y, 'a');
      }
    }
    for (const [x, y] of FIRE_CORE[stage]) P.p(o + x, o + y, 'a');
  }
  return pic(P, ink.pic, ink.hi, ['An ember: no streak right now', 'A flame: a streak has started', 'A full fire: a week or more in a row'][stage]);
}

/** Mobile data against the monthly limit: a battery. */
export function Battery({ used, limit, ink }: { used: number; limit: number; ink: StatsInk }) {
  const over = used > limit;
  const n = over ? 5 : Math.min(5, Math.round((5 * used) / limit));
  const P = new Pix(N);
  P.frame(1, 5, 16, 10, 's').fill(17, 8, 2, 4, 's');
  for (let i = 0; i < n; i++) P.fill(3 + i * 3, 7, 2, 6, 'a');
  return pic(P, ink.pic, over ? ink.danger : ink.data, 'Mobile data against your monthly limit');
}

/** A phone, when there is no limit to measure against. */
export function Phone({ ink }: { ink: StatsInk }) {
  const P = new Pix(N);
  P.frame(5, 1, 10, 18, 's').h(8, 11, 16, 'a');
  return pic(P, ink.pic, ink.data, 'Mobile');
}

/** Downloaded against uploaded: two bars under two arrows. */
export function UpDown({ down, up, ink }: { down: number; up: number; ink: StatsInk }) {
  const hd = down > 0 ? 12 : 0;
  const hu = down > 0 ? Math.max(up > 0 ? 1 : 0, Math.round(12 * Math.min(1, up / down))) : 0;
  const P = new Pix(N);
  P.h(1, 18, 18, 's');
  // Down arrow over the left bar, up arrow over the right.
  P.h(3, 9, 1, 'a').h(4, 8, 2, 'a').h(5, 7, 3, 'a').p(6, 4, 'a');
  P.p(13, 1, 's').h(12, 14, 2, 's').h(11, 15, 3, 's').p(13, 4, 's');
  if (hd) P.fill(4, 18 - hd, 5, hd, 'a');
  if (hu) P.fill(11, 18 - hu, 5, hu, 's');
  return pic(P, ink.pic, ink.data, 'Downloaded against uploaded');
}

/** The speedometer's full scale: a download at this speed (60 MB/s) lights the whole arc. */
export const SPEEDO_FULL_SCALE = 60 * 1024 * 1024;

const crisp = { shapeRendering: 'crispEdges' } as object;

/** What a cargo wagon is made of, one pattern each so the colours are never the only clue. */
export type CargoKind = 'torrent' | 'video' | 'link' | 'browser' | 'debrid' | 'share' | 'unknown';

export interface CargoWagon {
  kind: CargoKind;
  /** Share of the whole, 0 to 100. A wagon is never narrower than a 2% share. */
  pct: number;
  /** For example "Torrents". */
  label: string;
}

const WAGON_H = 22;
const WAGON_MIN_PCT = 2;

/** The pixel pattern of one wagon, `w` wide and `WAGON_H` tall, as one path per colour. */
export function wagonLayers(kind: CargoKind, w: number, ink: StatsInk): { d: string; fill: string }[] {
  const wide = Math.max(0, Math.round(w));
  const h = WAGON_H;
  const stripes = (vertical: boolean, size: number, fill: string, alt: string) => {
    let a = '';
    let b = '';
    const span = vertical ? wide : h;
    for (let i = 0; i < span; i += size * 2) {
      a += vertical ? rectD(i, 0, Math.min(size, wide - i), h) : rectD(0, i, wide, Math.min(size, h - i));
      const j = i + size;
      if (j < span) b += vertical ? rectD(j, 0, Math.min(size, wide - j), h) : rectD(0, j, wide, Math.min(size, h - j));
    }
    return [{ d: a, fill }, { d: b, fill: alt }];
  };
  switch (kind) {
    case 'torrent':
      return [{ d: rectD(0, 0, wide, h), fill: ink.data }];
    case 'video':
      return stripes(true, 3, ink.data, ink.dataSoft);
    case 'link':
      return [{ d: rectD(0, 0, wide, h), fill: ink.dataSoft }];
    case 'browser':
      return [{ d: rectD(0, 0, wide, h), fill: ink.text }];
    case 'debrid':
      return stripes(false, 2, ink.text, alpha(ink.text, 0.35));
    case 'share':
      return [{ d: rectD(0, 0, wide, h), fill: ink.muted }];
    default: {
      // Unknown: a raised wagon with a diagonal hatch and a one-pixel outline.
      let hatch = '';
      for (let y = 1; y < h - 1; y++) for (let x = ((4 - (y % 4)) % 4) + 1; x < wide - 1; x += 4) hatch += rectD(x, y, 1, 1);
      return [
        { d: rectD(0, 0, wide, h), fill: ink.raised },
        { d: hatch, fill: ink.lineStrong },
        { d: rectD(0, 0, wide, 1) + rectD(0, h - 1, wide, 1) + rectD(0, 1, 1, h - 2) + rectD(wide - 1, 1, 1, h - 2), fill: ink.lineStrong },
      ];
    }
  }
}

function Wagon({ wagon, selected, onPress, ink, label }: { wagon: CargoWagon; selected: boolean; onPress?: () => void; ink: StatsInk; label: string }) {
  const [w, setW] = useState(0);
  const layers = useMemo(() => wagonLayers(wagon.kind, w, ink), [wagon.kind, w, ink]);
  const wheels = useMemo(() => {
    let d = '';
    for (let x = 2; x + 2 <= w - 2; x += 4) d += rectD(x, 0, 2, 2);
    return d;
  }, [w]);
  return (
    <PressableScale
      onPress={onPress}
      // A narrow wagon still gets a 44 dp wide target: the slop makes up what its own width lacks (a 2% share can be 6 dp).
      hitSlop={{ top: 11, bottom: 11, left: Math.max(0, Math.ceil((touch.min - w) / 2)), right: Math.max(0, Math.ceil((touch.min - w) / 2)) }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      style={{ flex: Math.max(wagon.pct, WAGON_MIN_PCT), minWidth: 6 }}
    >
      <View
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
        style={[{ height: WAGON_H }, selected ? { borderWidth: 2, borderColor: ink.text, margin: -2 } : null]}
      >
        {w > 0 ? (
          <Svg width={w} height={WAGON_H} viewBox={`0 0 ${Math.round(w)} ${WAGON_H}`} {...crisp}>
            {layers.map((l, i) => (l.d ? <Path key={i} d={l.d} fill={l.fill} {...crisp} /> : null))}
          </Svg>
        ) : null}
      </View>
      {w > 0 ? (
        <Svg width={w} height={4} viewBox={`0 0 ${Math.round(w)} 4`} style={{ marginTop: spacing.xs }} {...crisp}>
          <Path d={wheels} fill={ink.lineStrong} {...crisp} />
        </Svg>
      ) : null}
    </PressableScale>
  );
}

/** The two actions of an adjustable element. */
export const STEP_ACTIONS = [{ name: 'increment' }, { name: 'decrement' }];

/** The index one step from `i` (or the first, when none is picked), kept inside 0..n-1; -1 when there is nothing to pick. */
export function stepIndex(i: number, delta: 1 | -1, n: number): number {
  if (n <= 0) return -1;
  if (i < 0 || i >= n) return delta > 0 ? 0 : n - 1;
  return Math.max(0, Math.min(n - 1, i + delta));
}

export interface CargoTrainProps {
  wagons: readonly CargoWagon[];
  /** Index of the picked wagon, or -1 for none. */
  selected: number;
  onSelect?: (index: number) => void;
  /** One sentence for screen readers, for example "Torrents 62%, Video sites 20%". */
  label: string;
  ink?: StatsInk;
}

/** The real Maglev train pulling a wagon per source, each as wide as its share. Still: it never cruises. */
export function CargoTrain({ wagons, selected, onSelect, label, ink: given }: CargoTrainProps) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  const locoH = 19;
  return (
    <View
      style={cargoStyles.row}
      accessible
      // With a pick handler the train is one adjustable element: TalkBack steps wagon by wagon, since the wagons themselves are hidden.
      accessibilityRole={onSelect ? 'adjustable' : 'image'}
      accessibilityLabel={label}
      accessibilityValue={onSelect && wagons[selected] ? { text: `${wagons[selected].label} ${wagons[selected].pct}%` } : undefined}
      accessibilityActions={onSelect ? STEP_ACTIONS : undefined}
      onAccessibilityAction={onSelect ? (e) => onSelect(stepIndex(selected, e.nativeEvent.actionName === 'increment' ? 1 : -1, wagons.length)) : undefined}
    >
      <View style={cargoStyles.wagons} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {wagons.map((w, i) => (
          <Wagon key={`${w.kind}${i}`} wagon={w} selected={selected === i} onPress={onSelect ? () => onSelect(i) : undefined} ink={ink} label={`${w.label} ${w.pct}%`} />
        ))}
      </View>
      <View style={{ width: Math.round(locoH * MARK_RATIO), height: 30, marginLeft: 3, justifyContent: 'flex-start', paddingTop: 8 }}>
        <MaglevMark height={locoH} />
      </View>
    </View>
  );
}

const cargoStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end', marginTop: spacing.sm, marginBottom: spacing.xs },
  wagons: { flex: 1, flexDirection: 'row', gap: 3, height: 30, minWidth: 0 },
});

export interface RouteStop {
  /** The site's host name, for example "youtube.com". */
  name: string;
  /** A small note after the name, such as a service label. */
  note?: string;
  /** The value, already formatted. */
  valueText: string;
  /** Bar length, 0 to 1 against the longest. */
  fraction: number;
}

export interface RouteLineProps {
  stops: readonly RouteStop[];
  /** One sentence for screen readers. */
  label: string;
  ink?: StatsInk;
}

/** Sites as stations on a line: square stops, the first filled in the accent, each with a bar for its share. */
export function RouteLine({ stops, label, ink: given }: RouteLineProps) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  const s = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={s.route} accessible accessibilityRole="list" accessibilityLabel={label}>
      <View style={[s.rail, { backgroundColor: ink.line }]} />
      {stops.map((st, i) => (
        <View key={`${st.name}${i}`} style={s.stopRow}>
          <View style={[s.stop, { backgroundColor: i === 0 ? ink.hi : colors.surface, borderColor: i === 0 ? ink.hi : ink.lineStrong }]} />
          <View style={s.mid}>
            <Text style={s.name} numberOfLines={1}>
              {st.name}
              {st.note ? <Text style={s.note}>{`  ${st.note}`}</Text> : null}
            </Text>
            <View style={[s.bar, { backgroundColor: ink.raised }]}>
              <View style={{ width: `${Math.max(3, Math.min(100, st.fraction * 100))}%`, height: '100%', backgroundColor: ink.data }} />
            </View>
          </View>
          <Text style={s.value}>{st.valueText}</Text>
        </View>
      ))}
    </View>
  );
}

const FLAP_CHARS = 'ABCDEF0123456789';
const FLAP_TICKS = 8;
// The whole shuffle stays inside the one-off animation ceiling.
const FLAP_STEP_MS = Math.floor(motion.duration.max / FLAP_TICKS);

/** What the flaps show at one tick of the shuffle: letters and digits spin until their turn, spaces and punctuation stay put. */
export function flapFrame(text: string, tick: number, rand: () => number = Math.random): string {
  return Array.from(text)
    .map((ch, i) => (/[0-9A-Za-z]/.test(ch) && tick < FLAP_TICKS - (text.length - 1 - i) % FLAP_TICKS ? FLAP_CHARS[Math.floor(rand() * FLAP_CHARS.length)] : ch))
    .join('');
}

export interface FlapProps {
  text: string;
  ink?: StatsInk;
  /** Skip the shuffle. Remove animations does the same on its own. */
  still?: boolean;
}

/** A departure-board number: one cell per character, shuffled into place when the text changes, shown straight with Remove animations. */
export function Flap({ text, ink: given, still }: FlapProps) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  const s = useMemo(() => makeStyles(colors), [colors]);
  const reduce = useReduceMotion();
  const quiet = still || reduce;
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (quiet) {
      setShown(text);
      return;
    }
    let tick = 0;
    setShown(flapFrame(text, tick));
    const id = setInterval(() => {
      tick += 1;
      setShown(flapFrame(text, tick));
      if (tick >= FLAP_TICKS) clearInterval(id);
    }, FLAP_STEP_MS);
    return () => clearInterval(id);
  }, [text, quiet]);
  return (
    <View style={s.flap} accessible accessibilityLabel={text}>
      {Array.from(quiet ? text : shown).map((ch, i) => (
        <Text key={i} style={[s.flapCell, { color: ink.data, backgroundColor: ink.raised }]} importantForAccessibility="no">
          {ch === ' ' ? '\u00A0' : ch}
        </Text>
      ))}
    </View>
  );
}

export type TicketState = 'earned' | 'new' | 'locked';

export interface TicketStubProps {
  /** The big line, for example "100 GB". */
  title: string;
  /** What it was for, for example "First 100 GB". Locked tickets show their progress here. */
  sub: string;
  /** The day it was reached. Locked tickets have none. */
  date?: string;
  state: TicketState;
  /** The words on the chip: "New" or "Not yet". */
  chip?: string;
  ink?: StatsInk;
}

/** A milestone as a ticket stub: notches on both sides, dashed and plain when it is not reached yet. No motion, ever. */
export function TicketStub({ title, sub, date, state, chip, ink: given }: TicketStubProps) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  const s = useMemo(() => makeStyles(colors), [colors]);
  const locked = state === 'locked';
  const notch = { backgroundColor: colors.surface, borderColor: ink.line };
  return (
    <View
      style={[s.stub, locked ? { backgroundColor: colors.surface, borderStyle: 'dashed' } : { backgroundColor: ink.raised }]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={[title, sub, date, chip].filter(Boolean).join(', ')}
    >
      <View style={[s.notch, { left: -5 }, notch]} />
      <View style={[s.notch, { right: -5 }, notch]} />
      <Text style={[s.stubTitle, locked ? { color: ink.muted } : null]}>{title}</Text>
      <Text style={s.stubSub}>{sub}</Text>
      {date ? <Text style={s.stubSub}>{date}</Text> : null}
      {chip ? (
        <View style={[s.stateTag, state === 'new' ? { borderColor: ink.hi } : { borderColor: ink.line }]}>
          {locked ? <PixelIcon name="lock" size={16} color={ink.muted} /> : null}
          <Text style={[s.stateTagText, { color: state === 'new' ? ink.hi : ink.muted }]}>{chip}</Text>
        </View>
      ) : null}
    </View>
  );
}

export interface MilestoneTicket extends Omit<TicketStubProps, 'ink'> {
  key: string;
}

/** The milestone row: stubs side by side, scrolling sideways when they do not fit. */
export function MilestoneTickets({ tickets, label, ink: given }: { tickets: readonly MilestoneTicket[]; label: string; ink?: StatsInk }) {
  const { colors } = useTheme();
  const ink = useMemo(() => given ?? statsInk(colors), [given, colors]);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="list" accessibilityLabel={label} contentContainerStyle={{ gap: spacing.sm, paddingVertical: spacing.xs, paddingHorizontal: 2 }}>
      {tickets.map(({ key, ...t }) => (
        <TicketStub key={key} {...t} ink={ink} />
      ))}
    </ScrollView>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    route: { marginTop: spacing.sm, position: 'relative' },
    rail: { position: 'absolute', left: 10, top: 22, bottom: 22, width: 2 },
    stopRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: touch.min },
    stop: { width: 12, height: 12, marginLeft: 5, borderWidth: 2 },
    mid: { flex: 1, minWidth: 0 },
    name: { color: c.text, fontSize: type.size.md, ...type.mono },
    note: { color: c.textMuted, fontSize: type.size.xs, ...type.body },
    bar: { height: 6, borderRadius: radius.sm / 2, marginTop: spacing.xs, overflow: 'hidden' },
    value: { minWidth: 64, textAlign: 'right', color: c.text, fontSize: type.size.md, ...type.mono },
    flap: { flexDirection: 'row', gap: 1 },
    flapCell: { minWidth: 9, textAlign: 'center', paddingVertical: 1, borderRadius: 1, fontSize: type.size.md, ...type.mono },
    stub: { width: 118, minHeight: 84, borderWidth: 1, borderColor: c.border, borderRadius: radius.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, gap: 2, justifyContent: 'flex-start' },
    notch: { position: 'absolute', top: '50%', width: 8, height: 8, marginTop: -4, borderWidth: 1 },
    stubTitle: { color: c.text, fontSize: type.size.lg, ...type.monoBold },
    stubSub: { color: c.textMuted, fontSize: type.size.xs, ...type.body },
    stateTag: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: spacing.xs, marginTop: 'auto', borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: spacing.xs, minHeight: 20 },
    stateTagText: { fontSize: type.size.xs, ...type.bodyStrong },
  });
