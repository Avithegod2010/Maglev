import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { maglevEngine, type SignInStatus, type SignInUse } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { signInCopy } from '../../constants/copy';
import { Button, Dialog } from '../ui';
import { PixelIcon } from '../PixelIcon';
import { useBrowserPrefs } from '../../utils/prefs/browser';
import { openSignInTab, signInBlock, type SignInButtonId } from '../../utils/signIn';
import type { VideoSiteErrorDetails } from '../../utils/videoSites';

/** Where Other ways to sign in and Open cookies file go: the Sites that use your account page, with that section open. */
const OTHER_WAYS_ROUTE = '/settings/video-sites-sign-in?other=1';
/** Where Open settings goes: Settings, Browser, Privacy and site data. */
const PRIVACY_ROUTE = '/settings/browser-privacy';

/**
 * What the screen knows about your account for one site: `signInStatus`, read again each time the screen comes back
 * into view (Back to the video from the sign-in tab lands here, and "Signed in" must show without a tap). `null` while
 * unread or when the engine can't answer, which the block treats as a phone that can sign in.
 */
export function useSignInStatus(site: string | null | undefined): SignInStatus | null {
  const [status, setStatus] = useState<SignInStatus | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!site) return undefined;
      let alive = true;
      void maglevEngine.signInStatus(site).then((res) => {
        if (alive) setStatus(res.ok ? res : null);
      });
      return () => {
        alive = false;
      };
    }, [site]),
  );
  return status;
}

/**
 * True when private browsing is on and this phone has no private WebView profiles. The one place the screens read the
 * setting; every read decision is the engine's own marker.
 */
function usePrivateOnFallback(): boolean {
  const [prefs] = useBrowserPrefs();
  const [noProfiles, setNoProfiles] = useState(false);
  useEffect(() => {
    if (!prefs.privateBrowsing) return;
    let alive = true;
    void maglevEngine.browserPrivateIsolation().then((res) => {
      if (alive) setNoProfiles(res.ok && !res.profiles);
    });
    return () => {
      alive = false;
    };
  }, [prefs.privateBrowsing]);
  return prefs.privateBrowsing && noProfiles;
}

export interface SignInErrorBlockProps {
  /** The read's error code. Every word comes from it and `details`, never from an engine message. */
  code: string;
  details?: VideoSiteErrorDetails | null;
  /** The video's page, so the sign-in tab can open on it for a site other than YouTube. */
  pageUrl?: string | null;
  /** Try again with my account: read again with `signIn: 'on'` and `fresh: true`. */
  onTryWithAccount: () => void;
  /** Try again with the same account (`signIn: 'auto'`, `fresh: true`). */
  onRetry: () => void;
  onClose: () => void;
  /** More buttons under the block's own (Add a link's Paste another link). */
  below?: React.ReactNode;
}

/**
 * The error block of a video that needs your account, or that still failed with it: icon, title, body, the buttons for
 * the code (the first is filled) and the dialog of a phone where signing in can't last. One block on Add a link,
 * Download options and Choose videos.
 */
export function SignInErrorBlock({ code, details, pageUrl, onTryWithAccount, onRetry, onClose, below }: SignInErrorBlockProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const status = useSignInStatus(details?.site);
  const privateOnFallback = usePrivateOnFallback();
  const [privateAsk, setPrivateAsk] = useState(false);
  const model = useMemo(() => signInBlock({ code, details, status, privateOnFallback }), [code, details, status, privateOnFallback]);
  const site = details?.site?.trim() || '';

  const press = (id: SignInButtonId) => {
    haptic('tap');
    switch (id) {
      case 'signIn':
      case 'anotherAccount':
        if (!site) return;
        if (model.askPrivateFirst) setPrivateAsk(true);
        else openSignInTab(router, site, pageUrl);
        return;
      case 'tryWithAccount':
        onTryWithAccount();
        return;
      case 'retry':
        onRetry();
        return;
      case 'otherWays':
      case 'openCookiesFile':
        router.push(OTHER_WAYS_ROUTE as any);
        return;
      case 'openSettings':
        router.push(PRIVACY_ROUTE as any);
        return;
      case 'close':
        onClose();
        return;
    }
  };

  const tint = model.icon === 'clock' ? colors.textMuted : colors.warning;
  return (
    <View style={styles.wrap}>
      <View style={styles.tile}>
        <PixelIcon name={model.icon} size={24} color={tint} />
      </View>
      {/* One reading for the words: TalkBack says the same text the screen shows. */}
      <View style={styles.copy} accessible accessibilityLabel={model.a11yLabel}>
        <Text style={styles.title} accessibilityRole="header">{model.title}</Text>
        <Text style={styles.body}>{model.body}</Text>
        {model.signedInLine ? (
          <View style={styles.signedIn}>
            <PixelIcon name="check" size={16} color={colors.success} />
            <Text style={styles.signedInText}>{model.signedInLine}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.buttons}>
        {model.buttons.map((b) => (
          <View key={b.id} style={styles.buttonWrap}>
            <Button label={b.label} variant={b.primary ? 'primary' : 'secondary'} fullWidth onPress={() => press(b.id)} />
            {b.caption ? <Text style={styles.caption}>{b.caption}</Text> : null}
          </View>
        ))}
        {below}
      </View>
      <Dialog
        visible={privateAsk}
        onClose={() => setPrivateAsk(false)}
        title={signInCopy.privateSignInTitle}
        actions={
          <>
            <Button label={signInCopy.close} variant="primary" fullWidth onPress={() => setPrivateAsk(false)} />
            <Button
              label={signInCopy.openSettings}
              variant="secondary"
              fullWidth
              onPress={() => {
                setPrivateAsk(false);
                router.push(PRIVACY_ROUTE as any);
              }}
            />
          </>
        }
      >
        <Text style={styles.body}>{signInCopy.privateSignInBody}</Text>
      </Dialog>
    </View>
  );
}

/**
 * The next-time question's state. After a read that used your account worked, and the site is neither on the list nor
 * declined, `site` names the site to ask about. Yes adds it, No declines it for good; no answer asks again next time.
 */
export function useNextTimeQuestion(use: SignInUse | null | undefined): { site: string | null; answer: (yes: boolean) => void } {
  const [site, setSite] = useState<string | null>(null);
  const usedSite = use?.used ? use.site : null;
  useEffect(() => {
    setSite(null);
    if (!usedSite) return;
    let alive = true;
    void maglevEngine.signInStatus(usedSite).then((res) => {
      if (alive && res.ok && !res.listed && !res.declined) setSite(usedSite);
    });
    return () => {
      alive = false;
    };
  }, [usedSite]);
  const answer = useCallback(
    (yes: boolean) => {
      if (!site) return;
      haptic(yes ? 'commit' : 'tap');
      const done = yes ? maglevEngine.signInAddSite(site) : maglevEngine.signInDeclineSite(site);
      // The question goes away once the engine took the answer; a refusal leaves it for another try.
      void done.then((res) => {
        if (res.ok) setSite(null);
      });
    },
    [site],
  );
  return { site, answer };
}

/** "Use your account on {site} automatically next time?" with Yes and No, and for YouTube the risk line. */
export function NextTimeQuestion({ site, onAnswer }: { site: string; onAnswer: (yes: boolean) => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const question = signInCopy.askNextTime(site);
  return (
    <View style={styles.question}>
      <Text style={styles.questionTitle} accessibilityRole="header">{question}</Text>
      {site === 'youtube.com' ? <Text style={styles.questionRisk}>{signInCopy.ytRisk}</Text> : null}
      <View style={styles.questionButtons}>
        <View style={styles.questionButton}>
          <Button label={signInCopy.yes} variant="primary" fullWidth onPress={() => onAnswer(true)} />
        </View>
        <View style={styles.questionButton}>
          <Button label={signInCopy.no} variant="secondary" fullWidth onPress={() => onAnswer(false)} />
        </View>
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { alignItems: 'center', paddingHorizontal: spacing.xl, paddingVertical: spacing.xxxl },
    tile: {
      width: 56,
      height: 56,
      borderRadius: radius.lg,
      backgroundColor: c.surfaceRaised,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    copy: { alignItems: 'center', alignSelf: 'stretch' },
    title: { ...type.bodyStrong, fontSize: type.size.xl, color: c.text, marginTop: spacing.lg, textAlign: 'center' },
    body: { ...type.body, fontSize: type.size.md, lineHeight: 19, color: c.textMuted, marginTop: spacing.sm, textAlign: 'center', maxWidth: 300 },
    signedIn: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: spacing.lg },
    signedInText: { ...type.bodyStrong, fontSize: type.size.md, color: c.success },
    buttons: { alignSelf: 'stretch', marginTop: spacing.xl, gap: spacing.sm, maxWidth: 360, width: '100%' },
    buttonWrap: { gap: spacing.xs },
    caption: { ...type.body, fontSize: type.size.sm, color: c.textMuted, textAlign: 'center' },
    question: {
      gap: spacing.sm,
      padding: spacing.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.accent,
      borderRadius: radius.md,
    },
    questionTitle: { ...type.bodyStrong, fontSize: type.size.md, color: c.text },
    questionRisk: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    questionButtons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
    questionButton: { flex: 1 },
  });
