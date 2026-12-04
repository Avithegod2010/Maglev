import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Linking, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import Constants from 'expo-constants';
import { useTheme } from '../context/ThemeContext';
import { useSettings } from '../context/SettingsContext';
import { ThemeColors, motion, radius, spacing, type } from '../constants/theme';
import { highlightCopy } from '../constants/copy';
import { HIGHLIGHTS, type Highlight } from '../constants/highlights';
import Animated from 'react-native-reanimated';
import { Button, Dialog, ExperimentalTag } from './ui';
import { DIALOG_GUTTER, DIALOG_MAX_WIDTH } from './ui/Dialog';
import { PixelIcon } from './PixelIcon';
import { Station } from './highlight/Station';
import { useEntrance, useStagger } from './highlight/useEntrance';
import { cardAt, scrimAt } from './highlight/timeline';
import { cardUnit } from './highlight/timing';
import { highlightPlan, isPlainLaunch } from '../utils/highlights';
import { clearSharedLaunch, onSharedLinkTaken, sharedLaunchFlag } from '../utils/shareHandoff';
import { getLastSeenVersion, setLastSeenVersion } from '../utils/prefs/highlights';
import { useUpdatePrefs } from '../utils/prefs/update';

/** Closing fades and shrinks the card a little over this long. */
const EXIT_MS = motion.duration.exit;

const INSTALLED = Constants.expoConfig?.version ?? '';

/**
 * Tells whether the app is being opened plainly. A share, magnet, file or deep link hands the app a URL at start
 * (or while it runs): the highlight then waits. `null` while the start URL is still unknown.
 *
 * The start URL is read from the activity's first intent, and Android never replaces that intent when a later one
 * arrives, so a process restored with an old share or notification intent keeps reporting it. A start URL
 * therefore only postpones the card for this stay in the foreground: the next time the app comes back from the
 * background without a new link, the launch counts as plain.
 */
function usePlainLaunch(): boolean | null {
  const [plain, setPlain] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    let wasBackground = false;
    let linkSinceBackground = false;
    let plainTimer: ReturnType<typeof setTimeout> | null = null;
    void Linking.getInitialURL()
      // A share card hands its link over through a native store, so the start URL is empty for it: a launch that
      // took a link from the store is not plain either, or the card would open over the shared link's screen.
      .then((url) => {
        const fromLink = sharedLaunchFlag();
        clearSharedLaunch(); // decided: the next start-up judges itself
        if (alive) setPlain((prev) => (prev === false ? false : isPlainLaunch(url) && !fromLink));
      })
      .catch(() => {
        const fromLink = sharedLaunchFlag();
        clearSharedLaunch();
        if (alive) setPlain((prev) => (prev === false ? false : !fromLink));
      });
    // A link that arrives while the app runs counts too: this visit wasn't a plain one.
    const link = Linking.addEventListener('url', () => {
      linkSinceBackground = true;
      setPlain(false);
    });
    // The same for a share card link taken from the store while the app runs.
    const stopTaken = onSharedLinkTaken(() => {
      linkSinceBackground = true;
      setPlain(false);
    });
    // Android delivers a new link before the app returns to the foreground, so a return with none is a plain one.
    const app = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        wasBackground = true;
        linkSinceBackground = false;
      } else if (next === 'active' && wasBackground && !linkSinceBackground) {
        // Wait a moment: on some phones the link event lands just after the app turns active, and the card must
        // never open over a share.
        if (plainTimer) clearTimeout(plainTimer);
        plainTimer = setTimeout(() => {
          if (!linkSinceBackground) setPlain(true);
        }, 800);
      }
    });
    return () => {
      alive = false;
      link.remove();
      stopTaken();
      app.remove();
      if (plainTimer) clearTimeout(plainTimer);
    };
  }, []);
  return plain;
}

/**
 * The new-feature dialog. Mounted once at the app root, after onboarding. On a plain launch it shows
 * the newest entry between the last seen and the installed version; any way of closing it records the installed
 * version. With no entry (or the switch off) the version moves forward without a sound.
 */
export function HighlightSheet() {
  const { settings } = useSettings();
  const [prefs] = useUpdatePrefs();
  const router = useRouter();
  const plain = usePlainLaunch();
  const [shown, setShown] = useState<{ highlight: Highlight; version: string; open: boolean } | null>(null);
  const [decided, setDecided] = useState(false);
  const onboarded = settings.onboarded;

  useEffect(() => {
    if (decided || plain !== true || !onboarded || !INSTALLED) return;
    setDecided(true);
    const plan = highlightPlan(INSTALLED, getLastSeenVersion(), false, prefs.showHighlights);
    if (plan.show) setShown({ highlight: plan.show.highlight, version: plan.show.version, open: true });
    else if (plan.advanceSilently) setLastSeenVersion(INSTALLED);
  }, [decided, plain, onboarded, prefs.showHighlights]);

  // Closing records the version and starts the exit; the dialog reports back when it is gone and only then is it dropped.
  const close = useCallback(() => {
    setLastSeenVersion(INSTALLED);
    setShown((cur) => (cur ? { ...cur, open: false } : cur));
  }, []);
  const gone = useCallback(() => setShown(null), []);
  const tryIt = useCallback(() => {
    if (!shown?.open) return; // already closing: a second tap does nothing
    const route = shown.highlight.tryRoute;
    close();
    if (route) router.push(route as never);
  }, [shown, close, router]);
  const notes = useCallback(() => {
    if (!shown?.open) return;
    close();
    router.push('/settings/whats-new' as never);
  }, [shown, close, router]);

  return shown ? <Body highlight={shown.highlight} version={shown.version} open={shown.open} onExited={gone} onTry={tryIt} onNotNow={close} onNotes={notes} /> : null;
}

function Body({ highlight, version, open, onExited, onTry, onNotNow, onNotes }: { highlight: Highlight; version: string; open: boolean; onExited: () => void; onTry: () => void; onNotNow: () => void; onNotes: () => void }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  // 1% of the design's phone width in points: the card is 86 of those, so the station and the motion scale with it.
  const cq = cardUnit(width, DIALOG_MAX_WIDTH, DIALOG_GUTTER);
  const { clock } = useEntrance(open);
  const intro = useMemo(() => ({ clock, unit: cq, card: cardAt, scrim: scrimAt }), [clock, cq]);
  // The entrance only fades and moves things; every button is tappable from the first frame.
  const iconIn = useStagger(clock, 0, cq);
  const titleIn = useStagger(clock, 1, cq);
  const bodyIn = useStagger(clock, 2, cq);
  const tryIn = useStagger(clock, 3, cq);
  const laterIn = useStagger(clock, 4, cq);
  const notesIn = useStagger(clock, 5, cq);
  return (
    <Dialog
      visible={open}
      onClose={onNotNow}
      intro={intro}
      exitMs={EXIT_MS}
      onExited={onExited}
      title={highlight.title}
      titleStyle={titleIn}
      testID="highlight-sheet"
      hero={
        <>
          <Station version={version} clock={clock} cq={cq} />
          <Animated.View style={[s.tile, iconIn]}>
            <PixelIcon name={highlight.icon} size={24} color={colors.accentText} />
          </Animated.View>
        </>
      }
      actions={
        <>
          <Animated.View style={tryIn}><Button label={highlight.tryLabel} onPress={onTry} fullWidth /></Animated.View>
          <Animated.View style={laterIn}><Button label={highlightCopy.notNow} variant="secondary" onPress={onNotNow} fullWidth /></Animated.View>
          <Animated.View style={notesIn}><Button label={highlight.notesLabel ?? highlightCopy.allNotes} variant="ghost" onPress={onNotes} fullWidth /></Animated.View>
        </>
      }
    >
      <Animated.View style={bodyIn}>
        {highlight.experimental ? <View style={s.tagRow}><ExperimentalTag /></View> : null}
        <Text style={s.text}>{highlight.body}</Text>
        {highlight.points?.length ? (
          <View style={s.points}>
            {highlight.points.map((p) => (
              <View key={p} style={s.point}>
                <View style={s.bullet} />
                <Text style={s.pointText}>{p}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {highlight.note ? <Text style={s.note}>{highlight.note}</Text> : null}
        <Text style={s.footer}>{highlightCopy.footer}</Text>
      </Animated.View>
    </Dialog>
  );
}

/** The highlight as it looks after an update, with no launch or version checks, for review on web or in a dev build. Closing it offers to show it again. */
export function HighlightPreview({ version = '1.0' }: { version?: string }) {
  const [open, setOpen] = useState(true);
  const [gone, setGone] = useState(false);
  const [run, setRun] = useState(0);
  const highlight = HIGHLIGHTS[version];
  const { colors } = useTheme();
  const close = useCallback(() => setOpen(false), []);
  const exited = useCallback(() => setGone(true), []);
  if (!highlight) return null;
  return !gone ? (
    <Body key={run} highlight={highlight} version={version} open={open} onExited={exited} onTry={close} onNotNow={close} onNotes={close} />
  ) : (
    <View style={{ padding: spacing.lg, backgroundColor: colors.bg }}>
      <Button label="Show again" onPress={() => { setRun((n) => n + 1); setOpen(true); setGone(false); }} />
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    tile: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.border, borderRadius: radius.md, backgroundColor: c.surfaceRaised, marginBottom: spacing.md },
    text: { ...type.body, fontSize: type.size.lg, color: c.text },
    tagRow: { marginBottom: spacing.sm },
    note: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: spacing.sm },
    points: { marginTop: spacing.sm, gap: spacing.xs },
    point: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
    // The same small accent square as the release notes page, centred on the first line of text.
    bullet: { width: 6, height: 6, marginTop: 6, backgroundColor: c.accent },
    pointText: { ...type.body, flex: 1, fontSize: type.size.md, color: c.text },
    footer: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: spacing.sm },
  });
