/**
 * Stats: a range (Week, Month, Year or All), six sections under one sticky bar, and the Privacy and year ticket sheets.
 * Every figure comes from one `store.slice(range)` read of the local stats tables; nothing leaves the phone.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, ScrollViewInstance, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTheme } from '../context/ThemeContext';
import { ThemeColors, motion, spacing, type } from '../constants/theme';
import { empty, statsCopy as C } from '../constants/copy';
import { Button, IconButton, Screen, SegmentedControl } from '../components/ui';
import { PressableScale } from '../components/ui/PressableScale';
import { useMotion } from '../components/ui/useMotion';
import { CountUpProvider, useStartCountUp } from '../components/stats/CountUp';
import { SECTION_KEYS, type SectionKey, type StatsKind } from '../components/stats/cards';
import { OverviewSection } from '../components/stats/OverviewSection';
import { CargoSection } from '../components/stats/CargoSection';
import { SavedSection } from '../components/stats/SavedSection';
import { SpeedSection } from '../components/stats/SpeedSection';
import { BlockerSection } from '../components/stats/BlockerSection';
import { RecordsSection } from '../components/stats/RecordsSection';
import { PrivacySheets } from '../components/stats/PrivacySheets';
import { TicketSheet, useTicketOffer } from '../components/stats/YearTicket';
import { getLiveCounts, getStatsStore, subscribeLive } from '../utils/stats';
import type { LiveCounts } from '../utils/stats/recorder';
import { setStatsPrefs, useStatsPrefs } from '../utils/stats/prefs';
import { allRange, asSliceRange, cardsOf, type Slice, type SliceRange } from '../utils/stats/slice';
import { canStepRange, rangeOf, stepRange, switchRangeKind, type StatsRange } from '../utils/stats/insights';
import { rangeTitle } from '../utils/stats/format';
import { dayKey, dayNumber } from '../utils/stats/time';

const KINDS = [
  { value: 'week', label: C.ranges.week },
  { value: 'month', label: C.ranges.month },
  { value: 'year', label: C.ranges.year },
  { value: 'all', label: C.ranges.all },
] as const;

const NO_LIVE: LiveCounts = { days: {}, running: false };
const emptySlice = (range: SliceRange): Slice => ({
  range, firstDay: null, dailyAll: [], daily: [], rows: [], monthly: [], parts: {}, best: {}, milestones: [], blockedSince: null,
});

/** What is on screen: a week, month or year, or All (no range object). */
interface View_ {
  kind: StatsKind;
  range: StatsRange | null;
}

/** One slice of the stats tables, reloaded (at most twice a second) whenever the store changes. Null until the first read. */
function useStatsSlice(sr: SliceRange): { slice: Slice | null; failed: boolean; live: LiveCounts; now: number } {
  const [slice, setSlice] = useState<Slice | null>(null);
  // Today's bytes and seconds the recorder has counted but not written yet, so today moves while a download runs.
  const [live, setLive] = useState<LiveCounts>(NO_LIVE);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    let unsub: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLive(getLiveCounts());
    let liveTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubLive = subscribeLive(() => {
      if (liveTimer) return;
      liveTimer = setTimeout(() => {
        liveTimer = undefined;
        if (alive) setLive(getLiveCounts());
      }, 500);
    });
    getStatsStore()
      .then((store) => {
        const load = () =>
          store
            .slice(sr)
            .then((s) => {
              if (!alive) return;
              setSlice(s);
              setNow(Date.now());
              setFailed(false);
            })
            .catch(() => alive && setFailed(true));
        void load();
        unsub = store.subscribe(() => {
          if (timer) return;
          timer = setTimeout(() => {
            timer = undefined;
            void load();
          }, 500);
        });
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      unsub?.();
      unsubLive();
      if (timer) clearTimeout(timer);
      if (liveTimer) clearTimeout(liveTimer);
    };
  }, [sr.kind, sr.start, sr.end]); // eslint-disable-line react-hooks/exhaustive-deps
  return { slice, failed, live, now };
}

const isSection = (v: unknown): v is SectionKey => typeof v === 'string' && (SECTION_KEYS as readonly string[]).includes(v);

function StatsBody() {
  const router = useRouter();
  const params = useLocalSearchParams<{ section?: string; sheet?: string }>();
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const m = useMotion();
  const prefs = useStatsPrefs();
  const off = !prefs.keepStats;
  const today0 = useMemo(() => dayNumber(dayKey(Date.now())), []);

  // The screen opens on Week and Overview; neither is remembered after it closes. A route may ask for a section or a sheet.
  const [view, setView] = useState<View_>(() => ({ kind: 'week', range: rangeOf('week', today0) }));
  const [shown, setShown] = useState<View_>(view);
  const [section, setSection] = useState<SectionKey>(() => (isSection(params.section) ? params.section : 'overview'));
  const [privacy, setPrivacy] = useState(params.sheet === 'privacy');
  const [forget, setForget] = useState(false);
  const [ticket, setTicket] = useState(false);

  const sr: SliceRange = shown.range ? asSliceRange(shown.range) : allRange(today0);
  const { slice: loaded, failed, live, now } = useStatsSlice(sr);
  useStartCountUp(loaded != null || failed);
  const today = useMemo(() => dayNumber(dayKey(now)), [now]);
  const slice = loaded ?? emptySlice(sr);
  const cards = useMemo(() => cardsOf(slice, { today, live }), [slice, today, live]);
  const firstDay = slice.firstDay;
  const offer = useTicketOffer(slice.dailyAll, now);

  // `view` follows the controls at once; `shown` is what the sections draw, swapped mid cross-fade.
  const pending = useRef<View_>(view);
  const fade = useSharedValue(1);
  const fadeStyle = useAnimatedStyle(() => ({ opacity: fade.value }));
  const commit = useCallback(() => setShown(pending.current), []);
  useEffect(() => {
    if (!m.disabled) fade.value = withTiming(1, { duration: motion.duration.fast, easing: m.easing });
    // Fade back in once the new range is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  const go = useCallback(
    (next: View_) => {
      pending.current = next;
      setView(next);
      if (m.disabled) {
        setShown(next);
        return;
      }
      fade.value = withTiming(0, { duration: motion.duration.exit, easing: m.easing }, (done) => {
        if (done) scheduleOnRN(commit);
      });
    },
    [m, fade, commit],
  );
  const pickKind = (k: StatsKind) => {
    if (off || k === view.kind) return;
    go(k === 'all' ? { kind: 'all', range: null } : { kind: k, range: view.range ? switchRangeKind(view.range, k, today, firstDay) : rangeOf(k, today) });
  };
  const step = (dir: 1 | -1) => view.range && go({ kind: view.kind, range: stepRange(view.range, dir) });

  // The section slides in from the side it sits on, unless the system asks for no animation.
  const slide = useSharedValue(0);
  const slideStyle = useAnimatedStyle(() => ({ transform: [{ translateX: slide.value }] }));
  const lastIndex = useRef(SECTION_KEYS.indexOf(section));
  const scroll = useRef<ScrollViewInstance>(null);
  const scrollY = useRef(0);
  const barY = useRef(0);
  const pickSection = useCallback(
    (k: SectionKey) => {
      const i = SECTION_KEYS.indexOf(k);
      if (!m.disabled && k !== section) {
        slide.value = i > lastIndex.current ? 16 : -16;
        slide.value = withTiming(0, { duration: motion.duration.base, easing: m.easing });
      }
      lastIndex.current = i;
      setSection(k);
      // Scrolled past the bar's place: bring the top of the new section into view.
      if (scrollY.current > barY.current) scroll.current?.scrollTo({ y: barY.current, animated: !m.disabled });
    },
    [m, section, slide],
  );

  const props = { slice, cards, today, kind: shown.kind };
  const title = view.range ? rangeTitle(view.range, today) : C.allTitle;
  let body: React.ReactNode;
  if (failed && loaded == null) {
    body = (
      <View style={s.offCard}>
        <Text style={s.emptyTitle}>{C.failedRead.title}</Text>
        <Text style={s.offText}>{C.failedRead.body}</Text>
      </View>
    );
  } else if (off && section !== 'overview') {
    body = <OffCard s={s} />;
  } else {
    body = (
      <>
        {section === 'overview' ? <OverviewSection {...props} range={shown.range} live={live} off={off} onGo={pickSection} /> : null}
        {section === 'cargo' ? <CargoSection {...props} /> : null}
        {section === 'saved' ? <SavedSection {...props} /> : null}
        {section === 'speed' ? <SpeedSection {...props} /> : null}
        {section === 'blocker' ? <BlockerSection {...props} /> : null}
        {section === 'records' ? <RecordsSection {...props} off={off} now={now} onTicket={() => setTicket(true)} /> : null}
        {off && section === 'overview' ? <OffCard s={s} /> : null}
      </>
    );
  }

  return (
    <Screen
      title={C.title}
      onBack={() => router.back()}
      edges={['top', 'left', 'right', 'bottom']}
      actions={offer.ready && !off ? <IconButton icon="share" accessibilityLabel={C.year.shareLabel} onPress={() => setTicket(true)} /> : undefined}
    >
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView
        ref={scroll}
        contentContainerStyle={s.content}
        stickyHeaderIndices={[1]}
        scrollEventThrottle={32}
        onScroll={(e) => {
          scrollY.current = e.nativeEvent.contentOffset.y;
        }}
      >
        <View>
          <SegmentedControl options={KINDS} value={view.kind} onChange={pickKind} accessibilityLabel={C.tabsLabel} />
          <View style={s.rnav}>
            {view.range ? (
              <View style={s.flip}>
                <IconButton
                  icon="chevron-right"
                  size={24}
                  accessibilityLabel={C.prev(view.kind)}
                  disabled={off || !canStepRange(view.range, -1, firstDay, today)}
                  onPress={() => step(-1)}
                />
              </View>
            ) : (
              <View style={s.navGap} />
            )}
            <Text style={s.rl} accessibilityLiveRegion="polite">
              {title}
            </Text>
            {view.range ? (
              <IconButton
                icon="chevron-right"
                size={24}
                accessibilityLabel={C.next(view.kind)}
                disabled={off || !canStepRange(view.range, 1, firstDay, today)}
                onPress={() => step(1)}
              />
            ) : (
              <View style={s.navGap} />
            )}
          </View>
        </View>

        <View
          style={s.bar}
          onLayout={(e) => {
            barY.current = e.nativeEvent.layout.y;
          }}
        >
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} accessibilityLabel={C.sectionBarLabel}>
            {SECTION_KEYS.map((k) => (
              <PressableScale
                key={k}
                onPress={() => pickSection(k)}
                accessibilityRole="tab"
                accessibilityState={{ selected: section === k }}
                accessibilityLabel={C.sections[k]}
                style={[s.chip, section === k && s.chipOn]}
              >
                <Text style={[s.chipText, section === k && s.chipTextOn]}>{C.sections[k]}</Text>
              </PressableScale>
            ))}
          </ScrollView>
        </View>

        <Animated.View style={[fadeStyle, slideStyle]}>{body}</Animated.View>

        <View style={s.footRow}>
          <Text style={s.foot}>{C.footer}</Text>
          <PressableScale onPress={() => setPrivacy(true)} accessibilityRole="link" accessibilityLabel={C.privacyLink} style={s.link}>
            <Text style={s.linkText}>{C.privacyLink}</Text>
          </PressableScale>
        </View>
      </ScrollView>

      <PrivacySheets privacy={privacy} onClosePrivacy={() => setPrivacy(false)} onOpenForget={() => setForget(true)} forget={forget} onCloseForget={() => setForget(false)} />
      <TicketSheet visible={ticket} onClose={() => setTicket(false)} now={now} />
    </Screen>
  );
}

function OffCard({ s }: { s: ReturnType<typeof makeStyles> }) {
  return (
    <View style={s.offCard}>
      <Text style={s.offText}>{C.off.card}</Text>
      <Button label={C.off.turnOn} variant="secondary" onPress={() => setStatsPrefs({ keepStats: true })} />
    </View>
  );
}
void empty;

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
    rnav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: -spacing.sm, marginVertical: spacing.xs },
    flip: { transform: [{ scaleX: -1 }] },
    navGap: { width: 44, height: 44 },
    rl: { ...type.bodyStrong, fontSize: type.size.lg, color: c.text, fontVariant: ['tabular-nums'] },
    bar: { backgroundColor: c.bg, marginHorizontal: -spacing.lg, paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: c.border },
    chips: { gap: spacing.sm, paddingHorizontal: spacing.lg },
    chip: { minHeight: 44, paddingHorizontal: spacing.lg, borderRadius: 999, borderWidth: 1, borderColor: c.borderStrong, justifyContent: 'center' },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    chipText: { ...type.bodyStrong, fontSize: type.size.md, color: c.text },
    chipTextOn: { color: c.onAccent },
    offCard: { marginTop: spacing.xxl, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: 14, padding: spacing.lg, gap: spacing.md },
    emptyTitle: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    offText: { ...type.body, fontSize: type.size.base, lineHeight: 20, color: c.textMuted },
    footRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: spacing.lg, paddingHorizontal: spacing.xs },
    foot: { ...type.body, fontSize: type.size.sm, color: c.textFaint, flex: 1 },
    link: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: spacing.sm },
    linkText: { ...type.body, fontSize: type.size.md, color: c.text, textDecorationLine: 'underline' },
  });

export { ErrorBoundary } from '../components/ErrorScreen';

/** Stats, with its totals counting up once when it opens. */
export default function StatsScreen() {
  return (
    <CountUpProvider>
      <StatsBody />
    </CountUpProvider>
  );
}
