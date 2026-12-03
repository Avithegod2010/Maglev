import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { maglevEngine, type CookiesFileInfo, type SignInSite, type SignInStatusWord } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { signInCopy } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { Button, ListRow, PressableScale } from '../../components/ui';
import { PixelIcon } from '../../components/PixelIcon';
import { Caption, Card, SettingsPage } from '../../components/settings/SettingsParts';
import { SiteStatusLine } from '../../components/settings/SiteStatusLine';
import { SignInSiteSheet } from '../../components/settings/SignInSiteSheet';
import { AddSiteSheet } from '../../components/settings/AddSiteSheet';
import { signInStatusLabel } from '../../utils/signIn';
import { coveredList, importErrorLine, isSignInWarning, shortDate } from '../../utils/signInSettings';

interface ImportResult {
  sites: number;
  coversYouTube: boolean;
}

/**
 * Settings, Video sites, Sites that use your account. One row per site with its status word, Add a site, and the
 * Other ways to sign in block (a cookies.txt file from a computer). It opens expanded with `?other=1`, which the error
 * screens' Other ways to sign in and Open cookies file buttons use, and when a search result points at it.
 */
export default function VideoSitesSignIn() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { other, focus } = useLocalSearchParams<{ other?: string; focus?: string }>();
  const wantsOther = other === '1' || focus === 'video-sites-sign-in-other';

  const [sites, setSites] = useState<SignInSite[]>([]);
  const [file, setFile] = useState<CookiesFileInfo | null>(null);
  const [expanded, setExpanded] = useState(wantsOther);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportResult | null>(null);

  useEffect(() => {
    if (wantsOther) setExpanded(true);
  }, [wantsOther]);

  const load = useCallback(() => {
    maglevEngine
      .signInSites()
      .then((r) => {
        if (!r.ok) return;
        setSites(r.sites);
        setFile(r.file);
      })
      .catch(() => {});
  }, []);
  // The sign-in tab and the browser's private cleanup change the words, so read again on every return.
  useFocusEffect(load);

  const pickFile = async () => {
    if (importing) return;
    haptic('tap');
    setImporting(true);
    setImportErr(null);
    setImported(null);
    try {
      // No copy in the app's cache: the engine reads the content address itself and keeps only its encrypted store.
      const picked = await DocumentPicker.getDocumentAsync({ type: ['text/plain', 'text/*', 'application/octet-stream', '*/*'], copyToCacheDirectory: false });
      if (!picked.canceled && picked.assets?.length) {
        const r = await maglevEngine.signInImportCookies(picked.assets[0].uri);
        if (r.ok) {
          haptic('done');
          setImported({ sites: r.sites.length, coversYouTube: r.sites.includes('youtube.com') });
          load();
        } else {
          haptic('fail');
          setImportErr(importErrorLine(r.code));
        }
      }
    } catch {
      setImportErr(importErrorLine(undefined));
    }
    setImporting(false);
  };

  const removeFile = async () => {
    haptic('warn');
    try {
      await maglevEngine.signInRemoveCookies();
    } catch {
      // The next read shows what is left.
    }
    setImported(null);
    setImportErr(null);
    load();
  };

  const openStatus: SignInStatusWord | null = sites.find((x) => x.site === open)?.status ?? null;

  return (
    <SettingsPage title={signInCopy.settingsRow}>
      <Stack.Screen options={{ headerShown: false }} />
      <Text style={s.intro}>{signInCopy.pageIntro}</Text>

      <Card>
        {sites.map((site) => (
          <PressableScale
            key={site.site}
            onPress={() => setOpen(site.site)}
            accessibilityRole="button"
            accessibilityLabel={`${site.site}, ${signInStatusLabel(site.status)}`}
            style={(pressed) => [s.siteRow, pressed && s.pressed]}
          >
            <View style={s.siteText}>
              <Text style={s.siteName} numberOfLines={1}>
                {site.site}
              </Text>
              <SiteStatusLine label={signInStatusLabel(site.status)} warning={isSignInWarning(site.status)} />
            </View>
            <PixelIcon name="chevron-right" size={16} color={colors.textFaint} />
          </PressableScale>
        ))}
        <ListRow icon="plus" title={signInCopy.addSite} onPress={() => setAdding(true)} accessory={<View />} />
      </Card>

      <Card>
        <ListRow
          title={signInCopy.otherWays}
          subtitle={expanded ? undefined : signInCopy.otherWaysCaption}
          onPress={() => setExpanded((v) => !v)}
          accessory={
            <View style={expanded ? s.flipped : undefined}>
              <PixelIcon name="chevron-down" size={16} color={colors.textFaint} />
            </View>
          }
          accessibilityHint={expanded ? 'Collapse' : 'Expand'}
        />
        {expanded ? (
          <View style={s.other}>
            <Text style={s.body}>{signInCopy.otherIntro}</Text>
            {[signInCopy.otherStep1, signInCopy.otherStep2, signInCopy.otherStep3].map((step, i) => (
              <View key={step} style={s.step}>
                <View style={s.stepNumber}>
                  <Text style={s.stepNumberText}>{i + 1}</Text>
                </View>
                <Text style={[s.body, s.stepText]}>{step}</Text>
              </View>
            ))}
            {file ? (
              <View style={s.fileBlock}>
                <ListRow
                  title={signInCopy.fileRow}
                  subtitle={file.unreadable ? undefined : signInCopy.fileCovers(coveredList(file.sites), shortDate(file.importedAt))}
                />
                {file.unreadable ? <Caption tone="warning">{signInCopy.fileUnreadable}</Caption> : null}
                <View style={s.fileButtons}>
                  <View style={s.fileButton}>
                    <Button label={signInCopy.replace} variant="secondary" fullWidth loading={importing} onPress={pickFile} />
                  </View>
                  <View style={s.fileButton}>
                    <Button label={signInCopy.removeFile} variant="danger" fullWidth onPress={removeFile} />
                  </View>
                </View>
              </View>
            ) : (
              <>
                <Button label={signInCopy.importRow} icon="file" variant="secondary" fullWidth loading={importing} onPress={pickFile} />
                <Caption>{signInCopy.importCaption}</Caption>
              </>
            )}
            {importErr ? (
              <Text style={s.error} accessibilityLiveRegion="polite">
                {importErr}
              </Text>
            ) : null}
            {imported ? (
              <View style={s.result} accessibilityLiveRegion="polite">
                <Text style={s.body}>{signInCopy.imported(imported.sites)}</Text>
                {imported.coversYouTube ? <Caption>{signInCopy.ytRotation}</Caption> : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </Card>

      <SignInSiteSheet site={open} status={openStatus} onClose={() => setOpen(null)} onChanged={load} />
      <AddSiteSheet
        visible={adding}
        onClose={() => setAdding(false)}
        listed={sites.map((x) => x.site)}
        onAdded={load}
        onOpenExisting={(site) => setOpen(site)}
      />
    </SettingsPage>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    intro: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    siteRow: {
      minHeight: 56,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: radius.md,
    },
    pressed: { backgroundColor: c.surfaceRaised },
    siteText: { flex: 1 },
    siteName: { ...type.body, fontSize: type.size.lg, color: c.text },
    flipped: { transform: [{ rotate: '180deg' }] },
    other: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
    body: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    step: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
    stepNumber: {
      width: 24,
      height: 24,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepNumberText: { ...type.mono, fontSize: type.size.sm, color: c.text },
    stepText: { flex: 1, color: c.text },
    fileBlock: { gap: spacing.sm },
    fileButtons: { flexDirection: 'row', gap: spacing.sm },
    fileButton: { flex: 1, minHeight: touch.min },
    error: { ...type.body, fontSize: type.size.sm, color: c.danger },
    result: { gap: spacing.sm },
  });
