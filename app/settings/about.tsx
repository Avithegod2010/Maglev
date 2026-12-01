import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter, type Href } from 'expo-router';
import Constants from 'expo-constants';
import { maglevEngine } from 'maglev-engine';
import { ThemeColors, spacing, touch, type } from '../../constants/theme';
import { useTheme } from '../../context/ThemeContext';
import { Button, Dialog, ListRow, PressableScale } from '../../components/ui';
import { useMaglevEngine } from '../../context/EngineContext';
import { Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { Wordmark } from '../../components/settings/Wordmark';
import { MaglevMark } from '../../components/brand/MaglevMark';
import { errorScreenCopy, updateCopy } from '../../constants/copy';
import { clearCrashLog, copyCrashReport, getCrashLog } from '../../utils/crashLog';
import * as Clipboard from 'expo-clipboard';
import { REPO_URL } from '../../components/settings/StarTicket';
import { AboutCarousel } from '../../components/settings/AboutCarousel';
import { UpiSheet } from '../../components/settings/UpiSheet';
import { PixelIcon } from '../../components/PixelIcon';
import { useReduceMotion } from '../../components/motion';
import { SPONSORS_URL, aboutExtrasCopy } from '../../constants/aboutCopy';
import { openBugReport } from '../../utils/update/reportBug';
import { useHasUpdate } from '../../components/settings/updates/useHasUpdate';

type Extra = { homepage?: string; privacyUrl?: string };

export default function AboutSettings() {
  const { colors } = useTheme();
  const router = useRouter();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [crashCount, setCrashCount] = useState(() => getCrashLog().length);
  const [engine, setEngine] = useState<string>('—');
  const appVersion = Constants.expoConfig?.version ?? '—';
  const extra = (Constants.expoConfig?.extra ?? {}) as Extra;
  const { hasUpdate, version } = useHasUpdate();

  useEffect(() => {
    let alive = true;
    maglevEngine
      .version()
      .then((v) => {
        if (!alive) return;
        setEngine(v.engine === 'unavailable' || !v.version ? 'Unavailable' : `${v.engine} ${v.version}`);
      })
      .catch(() => alive && setEngine('Unavailable'));
    return () => {
      alive = false;
    };
  }, []);

  const links = [
    extra.homepage && { title: 'Website', url: extra.homepage },
    extra.privacyUrl && { title: 'Privacy policy', url: extra.privacyUrl },
  ].filter(Boolean) as { title: string; url: string }[];

  const openUpdates = () => router.push('/settings/updates');

  const { showNotice } = useMaglevEngine();
  const [logWarning, setLogWarning] = useState(false);
  const [sharing, setSharing] = useState(false);
  const shareLog = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const made = await maglevEngine.exportDebugLog();
      if (!made.ok) throw new Error(made.code);
      const shared = await maglevEngine.shareDebugLog(made.uri);
      if (!shared.ok) throw new Error(shared.code);
    } catch {
      showNotice({ message: aboutExtrasCopy.debugLog.failed });
    } finally {
      setSharing(false);
      setLogWarning(false);
    }
  };

  const reduceMotion = useReduceMotion();
  const scrollToRef = useRef<((y: number, animated: boolean) => void) | null>(null);
  const supportY = useRef(0);
  const scrollToSupport = () => scrollToRef.current?.(Math.max(0, supportY.current - spacing.lg), !reduceMotion);

  const copyText = async (text: string) => {
    try {
      await Clipboard.setStringAsync(text);
      return true;
    } catch {
      return false;
    }
  };
  // A phone with no browser to take the link must not leave a dead tap: copy the link, or show it if copying fails too.
  const openSponsors = () => {
    Linking.openURL(SPONSORS_URL).catch(async () => {
      const sp = aboutExtrasCopy.support.sponsors;
      showNotice({ message: (await copyText(SPONSORS_URL)) ? sp.linkCopied : sp.linkFailed(SPONSORS_URL) });
    });
  };
  const [upiOpen, setUpiOpen] = useState(false);
  const releaseCarousel = useRef<(() => void) | null>(null);
  const external = <PixelIcon name="external" size={16} color={colors.textFaint} />;

  return (
    <SettingsPage title="About" scrollToRef={scrollToRef} onScrollBeginDrag={() => releaseCarousel.current?.()}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={s.brand}>
        <MaglevMark height={64} cruising tappable />
        <Wordmark />
        <Text style={s.tagline}>{aboutExtrasCopy.tagline}</Text>
      </View>
      <AboutCarousel onSupport={scrollToSupport} releaseRef={releaseCarousel} />
      <Card>
        {hasUpdate && version ? (
          <ListRow title={updateCopy.available(version)} icon="download" onPress={openUpdates} />
        ) : null}
        <ListRow title={updateCopy.report.title} subtitle={updateCopy.report.subtitle} icon="external" onPress={openBugReport} />
        <ListRow
          title={aboutExtrasCopy.debugLog.title}
          subtitle={aboutExtrasCopy.debugLog.subtitle}
          icon="copy"
          onPress={() => setLogWarning(true)}
        />
        <ListRow
          title="Built by Kaos"
          subtitle="Source code on GitHub"
          icon="code"
          onPress={() => void Linking.openURL(REPO_URL)}
          accessibilityHint="Opens the Maglev source code on GitHub"
        />
        <ListRow
          title={aboutExtrasCopy.licence.title}
          value={aboutExtrasCopy.licence.value}
          icon="file"
          onPress={() => router.push('/settings/licenses' as Href)}
          accessibilityHint={aboutExtrasCopy.licence.hint}
        />
        <ListRow
          title={aboutExtrasCopy.releaseNotes}
          value={appVersion}
          icon="clock"
          onPress={() => router.push('/settings/whats-new' as Href)}
        />
        {links.map((l) => (
          <ListRow key={l.url} title={l.title} onPress={() => void Linking.openURL(l.url)} />
        ))}
      </Card>
      <View onLayout={(e) => (supportY.current = e.nativeEvent.layout.y)}>
        <Section title={aboutExtrasCopy.support.title}>
          <Card>
            <Text style={s.supportIntro}>{aboutExtrasCopy.support.intro}</Text>
            <ListRow
              title={aboutExtrasCopy.support.sponsors.title}
              subtitle={aboutExtrasCopy.support.sponsors.subtitle}
              icon="heart"
              accessory={external}
              onPress={openSponsors}
              accessibilityHint={aboutExtrasCopy.support.sponsors.hint}
            />
            <ListRow
              title={aboutExtrasCopy.support.upi.title}
              subtitle={aboutExtrasCopy.support.upi.subtitle}
              icon="upi"
              accessory={external}
              onPress={() => setUpiOpen(true)}
              accessibilityHint={aboutExtrasCopy.support.upi.hint}
            />
          </Card>
        </Section>
      </View>
      {crashCount > 0 ? (
        <Card>
          <ListRow
            title={errorScreenCopy.copy}
            subtitle={errorScreenCopy.about.subtitle}
            icon="copy"
            onPress={() => void copyCrashReport()}
          />
          <ListRow
            title={errorScreenCopy.about.clear}
            icon="trash"
            onPress={() => {
              clearCrashLog();
              setCrashCount(0);
            }}
          />
        </Card>
      ) : null}
      <PressableScale
        onPress={openUpdates}
        style={s.footer}
        accessibilityRole="button"
        accessibilityLabel={`Version ${appVersion}. Opens Updates`}
      >
        <Text style={s.footerText}>{`Version ${appVersion} · ${engine}`}</Text>
      </PressableScale>
      <UpiSheet visible={upiOpen} onClose={() => setUpiOpen(false)} />
      <Dialog
        visible={logWarning}
        onClose={() => setLogWarning(false)}
        title={aboutExtrasCopy.debugLog.dialogTitle}
        actions={
          <>
            <Button label={aboutExtrasCopy.debugLog.share} fullWidth loading={sharing} onPress={() => void shareLog()} />
            <Button
              label={aboutExtrasCopy.debugLog.cancel}
              variant="secondary"
              fullWidth
              onPress={() => setLogWarning(false)}
            />
          </>
        }
      >
        <Text style={s.dialogBody}>{aboutExtrasCopy.debugLog.dialogBody}</Text>
      </Dialog>
    </SettingsPage>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    brand: { alignItems: 'center', gap: spacing.lg, paddingVertical: spacing.xxl },
    tagline: { ...type.body, fontSize: type.size.base, color: c.textMuted, textAlign: 'center', paddingHorizontal: spacing.lg },
    footer: { minHeight: touch.min, alignItems: 'center', justifyContent: 'center', paddingVertical: spacing.md },
    supportIntro: { ...type.body, fontSize: type.size.sm, lineHeight: 17, color: c.textMuted, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
    dialogBody: { ...type.body, color: c.textMuted },
    footerText: { ...type.mono, fontSize: type.size.md, color: c.textMuted, textAlign: 'center' },
  });
