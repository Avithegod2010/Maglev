import React, { useEffect, useMemo, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { Banner, Button, ListRow, ProgressBar, SectionHeader, SegmentedControl, TextField, Toggle } from '../../components/ui';
import { Caption, Card, SettingsPage } from '../../components/settings/SettingsParts';
import { useSubtitleSettings } from '../../components/subtitles-settings/useSubtitleSettings';
import { useListsVersion } from '../../utils/lists/hooks';
import { listSubtitleEntries } from '../../utils/lists/store';
import { subtitleSettingsCopy } from '../../constants/copy';
import { withSourceEnabled } from '../../utils/subtitles/prefs';
import { providerEnabled } from '../../utils/subtitles/providers';
import { openSubtitlesPrefs, useOpenSubtitlesPrefs } from '../../utils/subtitles/opensubtitlesApp';
import { effectiveAllowance, effectiveTokenState } from '../../utils/subtitles/opensubtitlesMachine';
import { formatResetClock } from '../../utils/subtitles/opensubtitlesPrefs';
import { loginOpenSubtitles, openSubtitlesProvider, probeOpenSubtitlesKey } from '../../utils/subtitles/providers/opensubtitles';

const copy = subtitleSettingsCopy.opensubtitles;

type AccountMode = 'anon' | 'account';

interface StatusBanner {
  tone: 'danger' | 'warning';
  title: string;
  body: string;
}

export default function OpenSubtitlesSettings() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [sub, patchSub] = useSubtitleSettings();
  const osPrefs = useOpenSubtitlesPrefs();
  const listsVersion = useListsVersion();

  const [keyDraft, setKeyDraft] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [accountMode, setAccountMode] = useState<AccountMode>(osPrefs.username || osPrefs.tokenState !== 'none' ? 'account' : 'anon');
  const [usernameDraft, setUsernameDraft] = useState(osPrefs.username ?? '');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [banner, setBanner] = useState<StatusBanner | null>(null);

  useEffect(() => {
    let alive = true;
    void openSubtitlesPrefs.load().then(async (loaded) => {
      if (!alive) return;
      if (loaded.hasKey) {
        const stored = await openSubtitlesPrefs.getApiKey();
        if (alive && stored) setKeyDraft(stored);
      }
      if (loaded.username) setUsernameDraft(loaded.username);
    });
    return () => {
      alive = false;
    };
  }, []);

  const now = Date.now();
  const allowance = effectiveAllowance(osPrefs, now);
  const tokenStatus = effectiveTokenState(osPrefs, now);
  const osEnabled = useMemo(
    () => providerEnabled(openSubtitlesProvider, sub, listSubtitleEntries()),
    // Re-evaluate when list overrides or subtitles prefs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sub, listsVersion],
  );

  const toggleSource = (next: boolean) => {
    if (!osPrefs.hasKey || osPrefs.keyState === 'rejected') return;
    haptic('select');
    patchSub({ sourceEnabled: withSourceEnabled(sub, openSubtitlesProvider.id, next) });
  };

  const handleTestKey = async () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) {
      haptic('fail');
      setBanner({ tone: 'danger', title: copy.banners.rejectedTitle, body: copy.banners.rejectedBody });
      return;
    }
    haptic('commit');
    setChecking(true);
    setBanner(null);
    const isRecheck = osPrefs.hasKey && !editingKey;
    const existingToken = isRecheck ? await openSubtitlesPrefs.getToken() : null;
    const res = await probeOpenSubtitlesKey({
      apiKey: trimmed,
      token: existingToken,
      baseUrl: isRecheck ? osPrefs.baseUrl : null,
    });
    setChecking(false);
    if (!res.ok) {
      haptic('fail');
      if (res.status === 401 || res.status === 403) {
        await openSubtitlesPrefs.markRejected(res.message);
        setBanner({ tone: 'danger', title: copy.banners.rejectedTitle, body: copy.banners.rejectedBody });
      } else {
        setBanner({ tone: 'danger', title: copy.banners.offlineTitle, body: copy.banners.offlineBody });
      }
      return;
    }
    if (isRecheck) {
      if (res.tokenExpired) {
        await openSubtitlesPrefs.markTokenExpired();
      }
      openSubtitlesPrefs.recordRecheck({
        remaining: res.remaining,
        limit: res.limit,
        resetAt: res.resetAt,
      });
    } else {
      const saved = await openSubtitlesPrefs.saveTestedKey(trimmed, {
        remaining: res.remaining,
        limit: res.limit,
        resetAt: res.resetAt,
      });
      if (!saved) {
        haptic('fail');
        setBanner({ tone: 'danger', title: copy.banners.saveFailedTitle, body: copy.banners.saveFailedBody });
        return;
      }
      setAccountMode('anon');
    }
    haptic('done');
    setEditingKey(false);
    patchSub({ sourceEnabled: withSourceEnabled(sub, openSubtitlesProvider.id, true) });
  };

  const handleRemoveKey = async () => {
    haptic('warn');
    await openSubtitlesPrefs.removeAll();
    setKeyDraft('');
    setPasswordDraft('');
    setEditingKey(false);
    setBanner(null);
    patchSub({ sourceEnabled: withSourceEnabled(sub, openSubtitlesProvider.id, false) });
  };

  const handleSignIn = async () => {
    const apiKey = (await openSubtitlesPrefs.getApiKey()) ?? keyDraft.trim();
    if (!apiKey || !usernameDraft.trim() || !passwordDraft) {
      haptic('fail');
      return;
    }
    haptic('commit');
    setSigningIn(true);
    setBanner(null);
    const pw = passwordDraft;
    // Clear password immediately so it never stays in memory after the one-time /login exchange.
    setPasswordDraft('');
    const res = await loginOpenSubtitles({
      apiKey,
      username: usernameDraft.trim(),
      password: pw,
      baseUrl: osPrefs.baseUrl,
    });
    setSigningIn(false);
    if (!res.ok) {
      haptic('fail');
      if (res.reason === 'key_rejected') {
        await openSubtitlesPrefs.markRejected(res.message);
        setBanner({ tone: 'danger', title: copy.banners.rejectedTitle, body: copy.banners.rejectedBody });
      } else if (res.reason === 'credentials' || res.status === 401 || res.status === 403) {
        setBanner({ tone: 'danger', title: copy.banners.badCredentialsTitle, body: copy.banners.badCredentialsBody });
      } else {
        setBanner({ tone: 'danger', title: copy.banners.offlineTitle, body: copy.banners.offlineBody });
      }
      return;
    }
    const stored = await openSubtitlesPrefs.saveLogin(res.token, {
      username: usernameDraft.trim(),
      expiresAt: res.expiresAt,
      baseUrl: res.baseUrl,
      limit: res.limit,
      remaining: res.remaining,
      resetAt: res.resetAt,
      userLevel: res.userLevel,
    });
    if (!stored) {
      haptic('fail');
      setBanner({ tone: 'danger', title: copy.banners.saveFailedTitle, body: copy.banners.saveFailedBody });
      return;
    }
    haptic('done');
  };

  const handleSignOut = async () => {
    haptic('select');
    await openSubtitlesPrefs.clearLogin();
    setAccountMode('anon');
  };

  const activeBanner: StatusBanner | null =
    banner ??
    (osPrefs.keyState === 'rejected'
      ? { tone: 'danger', title: copy.banners.rejectedTitle, body: copy.banners.rejectedBody }
      : allowance.state === 'exhausted'
        ? {
            tone: 'warning',
            title: copy.banners.exhaustedTitle,
            body: copy.banners.exhaustedBody(formatResetClock(allowance.resetAt)),
          }
        : tokenStatus === 'expired'
          ? { tone: 'warning', title: copy.banners.tokenExpiredTitle, body: copy.banners.tokenExpiredBody }
          : null);

  const keyReady = osPrefs.hasKey && osPrefs.keyState === 'working' && !editingKey;
  const quotaLimit = allowance.limit ?? (tokenStatus === 'valid' ? 20 : 5);
  const quotaLeft = allowance.remaining ?? (allowance.state === 'exhausted' ? 0 : quotaLimit);
  const quotaProgress = quotaLimit > 0 ? Math.max(0, Math.min(1, quotaLeft / quotaLimit)) : 0;

  return (
    <SettingsPage title={copy.pageTitle}>
      <Stack.Screen options={{ headerShown: false }} />

      <Card>
        <ListRow
          title={copy.enableTitle}
          subtitle={osPrefs.hasKey ? copy.enableSubtitle : copy.enableNeedKey}
          disabled={!osPrefs.hasKey || osPrefs.keyState === 'rejected'}
          accessory={
            <Toggle
              value={osPrefs.hasKey && osPrefs.keyState !== 'rejected' && osEnabled}
              disabled={!osPrefs.hasKey || osPrefs.keyState === 'rejected'}
              onValueChange={toggleSource}
              accessibilityLabel={copy.enableTitle}
            />
          }
        />
      </Card>

      <View style={s.section}>
        <SectionHeader
          title={copy.keySection}
          actionLabel="opensubtitles.com"
          onAction={() => void Linking.openURL('https://www.opensubtitles.com/consumers')}
        />
        <Card>
          <View style={s.cardBody}>
            {activeBanner ? <Banner tone={activeBanner.tone} title={activeBanner.title} body={activeBanner.body} /> : null}

            <TextField
              label={copy.keySection}
              value={keyDraft}
              onChangeText={(t) => {
                setKeyDraft(t);
                setEditingKey(true);
                setBanner(null);
              }}
              onSurface
              mono
              clearable
              clearLabel="Clear API key"
              secureTextEntry
              editable={!checking}
              placeholder="Paste your key"
              help={copy.keyHelp}
              testID="opensubtitles-key"
            />

            {keyReady ? (
              <View style={s.actionsRow}>
                <View style={s.flexBtn}>
                  <Button label={copy.removeKey} variant="danger" fullWidth onPress={() => void handleRemoveKey()} testID="opensubtitles-remove" />
                </View>
                <View style={s.flexBtn}>
                  <Button label={copy.recheck} variant="secondary" fullWidth loading={checking} onPress={() => void handleTestKey()} testID="opensubtitles-recheck" />
                </View>
              </View>
            ) : (
              <Button
                label={checking ? copy.testing : copy.testAndSave}
                variant="primary"
                fullWidth
                loading={checking}
                onPress={() => void handleTestKey()}
                testID="opensubtitles-test"
              />
            )}
          </View>
        </Card>
      </View>

      <View style={s.section}>
        <SectionHeader title={copy.accountSection} />
        <Card>
          <View style={s.cardBody}>
            <SegmentedControl
              options={[
                { value: 'anon', label: copy.modeKeyOnly },
                { value: 'account', label: copy.modeAccount },
              ]}
              value={accountMode}
              onChange={(next) => {
                haptic('select');
                setAccountMode(next);
              }}
              accessibilityLabel={copy.accountSection}
              testID="opensubtitles-account-mode"
            />

            {accountMode === 'anon' ? (
              <Caption>{copy.anonNote}</Caption>
            ) : tokenStatus === 'valid' && osPrefs.username ? (
              <View style={s.signedBox}>
                <Text style={s.mono}>{`Signed in as ${osPrefs.username}${osPrefs.userLevel ? ` · ${osPrefs.userLevel}` : ''}`}</Text>
                <Text style={s.meta}>{`Token renews at ${formatResetClock(osPrefs.tokenExpiresAt)}`}</Text>
                <View style={s.actionsRight}>
                  <Button label={copy.signOut} variant="secondary" onPress={() => void handleSignOut()} testID="opensubtitles-sign-out" />
                </View>
              </View>
            ) : (
              <View style={s.formGap}>
                <TextField
                  label="Username"
                  value={usernameDraft}
                  onChangeText={setUsernameDraft}
                  onSurface
                  clearable
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!signingIn}
                  placeholder="OpenSubtitles username"
                  testID="opensubtitles-username"
                />
                <TextField
                  label="Password"
                  value={passwordDraft}
                  onChangeText={setPasswordDraft}
                  onSurface
                  mono
                  secureTextEntry
                  editable={!signingIn}
                  placeholder="Used once for a 24 h token"
                  help={copy.passwordNote}
                  testID="opensubtitles-password"
                />
                <Button
                  label={signingIn ? copy.signingIn : copy.signIn}
                  variant="secondary"
                  fullWidth
                  loading={signingIn}
                  disabled={!osPrefs.hasKey || osPrefs.keyState !== 'working' || signingIn || !usernameDraft.trim() || !passwordDraft}
                  onPress={() => void handleSignIn()}
                  testID="opensubtitles-sign-in"
                />
              </View>
            )}
          </View>
        </Card>
      </View>

      {osPrefs.hasKey && osPrefs.keyState === 'working' ? (
        <View style={s.section}>
          <SectionHeader title={copy.quotaSection} />
          <Card>
            <View style={s.quotaBody}>
              <View style={s.quotaHeader}>
                <Text style={s.quotaCount}>
                  {allowance.remaining !== null || allowance.state === 'exhausted'
                    ? `${quotaLeft} of ${quotaLimit} downloads left`
                    : `${quotaLimit} downloads a day`}
                </Text>
                {allowance.resetAt ? <Text style={s.meta}>{`Resets ${formatResetClock(allowance.resetAt)}`}</Text> : null}
              </View>
              <ProgressBar
                progress={quotaProgress}
                tone={allowance.state === 'exhausted' ? 'error' : 'seed'}
                decorative
              />
            </View>
            <ListRow
              title={copy.useForAutoTitle}
              subtitle={copy.useForAutoSubtitle}
              accessory={
                <Toggle
                  value={osPrefs.useForAuto}
                  onValueChange={(v) => {
                    haptic('select');
                    openSubtitlesPrefs.setUseForAuto(v);
                  }}
                  accessibilityLabel={copy.useForAutoTitle}
                />
              }
            />
          </Card>
        </View>
      ) : null}

      <Caption>{copy.privacyCaption}</Caption>
    </SettingsPage>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    section: { gap: spacing.sm },
    cardBody: { padding: spacing.lg, gap: spacing.md },
    formGap: { gap: spacing.md },
    actionsRow: { flexDirection: 'row', gap: spacing.sm },
    flexBtn: { flex: 1 },
    actionsRight: { flexDirection: 'row', justifyContent: 'flex-end' },
    signedBox: { gap: spacing.sm },
    mono: { ...type.mono, fontSize: type.size.md, color: c.text },
    meta: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    quotaBody: { padding: spacing.lg, gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: c.border },
    quotaHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.sm },
    quotaCount: { ...type.monoBold, fontSize: type.size.md, color: c.text },
  });
