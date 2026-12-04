import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import type { DebridAccount, DebridService } from 'maglev-engine';
import { useSettings } from '../../context/SettingsContext';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, type } from '../../constants/theme';
import { debridSettingsCopy as copy } from '../../constants/debridSettingsCopy';
import { Banner, ListRow, SectionHeader, Toggle } from '../../components/ui';
import { Card, ChipGroup, SettingsPage } from '../../components/settings/SettingsParts';
import { DebridAccountSheet } from '../../components/settings/DebridAccountSheet';
import { DEBRID_NAMES } from '../../utils/debridCopy';
import { DEBRID_SERVICES, serviceSubtitle, useDebridAccounts } from '../../utils/debridAccounts';
import { DEBRID_SHOW_ALLDEBRID } from '../../constants/debridFlags';

const NOT_CACHED = [
  { value: 'ask', label: copy.notCachedAsk },
  { value: 'fetch', label: copy.notCachedFetch },
  { value: 'maglev', label: copy.notCachedMaglev },
] as const;

export default function DebridSettings() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { settings, updateSettings } = useSettings();
  const d = settings.debrid;
  const { accounts, loaded, reload, refresh } = useDebridAccounts();
  const [open, setOpen] = useState<DebridService | null>(null);

  // Show what Kotlin saved at once, then ask each connected service for fresh details (at most every 10 minutes).
  useFocusEffect(
    useCallback(() => {
      void reload().then(refresh);
    }, [reload, refresh]),
  );

  const by = (service: DebridService): DebridAccount | null => accounts.find((a) => a.service === service) ?? null;
  const subtitleOf = (service: DebridService) => {
    const a = by(service);
    return a ? serviceSubtitle(a) : { text: loaded ? copy.notConnected : '', danger: false };
  };
  const anyConnected = accounts.some((a) => a.connected);
  const signedOut = DEBRID_SERVICES.find((service) => {
    const a = by(service);
    return !!a?.connected && a.state === 'sign_in';
  });
  const setDebrid = (patch: Partial<typeof d>) => updateSettings((prev) => ({ debrid: { ...prev.debrid, ...patch } }));
  const torbox = subtitleOf('torbox');
  const alldebrid = subtitleOf('alldebrid');
  // Where Add torrent starts: Ask, this phone, or a connected service.
  const downloadWith = [
    { value: 'ask', label: copy.downloadWithAsk },
    { value: 'maglev', label: copy.downloadWithPhone },
    ...DEBRID_SERVICES.filter((service) => by(service)?.connected).map((service) => ({ value: service, label: DEBRID_NAMES[service] })),
  ] as const;

  return (
    <SettingsPage title={copy.pageTitle}>
      <Stack.Screen options={{ headerShown: false }} />
      <Text style={s.body}>{copy.intro}</Text>

      {signedOut ? (
        <Banner
          tone="warning"
          title={copy.bannerTitle(DEBRID_NAMES[signedOut])}
          body={copy.bannerBody}
          actionLabel={copy.bannerAction}
          onAction={() => setOpen(signedOut)}
        />
      ) : null}

      <SectionHeader title={copy.servicesHeader} />
      <Card>
        <ListRow
          icon="cloud"
          title="TorBox"
          subtitle={torbox.text}
          subtitleTone={torbox.danger ? 'danger' : undefined}
          onPress={() => setOpen('torbox')}
        />
        {DEBRID_SHOW_ALLDEBRID ? (
          <ListRow
            icon="cloud"
            title={DEBRID_NAMES.alldebrid}
            subtitle={alldebrid.text}
            subtitleTone={alldebrid.danger ? 'danger' : undefined}
            onPress={() => setOpen('alldebrid')}
          />
        ) : null}
      </Card>

      {anyConnected ? (
        <>
          <SectionHeader title={copy.addingHeader} />
          <Card>
            <ChipGroup
              label={copy.downloadWithTitle}
              caption={copy.downloadWithCaption}
              options={downloadWith}
              value={d.downloadWith}
              onChange={(v) => setDebrid({ downloadWith: v })}
            />
            <ChipGroup
              label={copy.notCachedTitle}
              caption={copy.notCachedCaption}
              options={NOT_CACHED}
              value={d.notCached}
              onChange={(v) => setDebrid({ notCached: v })}
            />
            <ListRow
              title={copy.removeDoneTitle}
              subtitle={copy.removeDoneSubtitle}
              accessory={
                <Toggle
                  value={d.removeDone}
                  onValueChange={(v) => setDebrid({ removeDone: v })}
                  accessibilityLabel={copy.removeDoneTitle}
                />
              }
            />
          </Card>
          <Text style={s.muted}>{copy.seesNote}</Text>
        </>
      ) : null}

      {DEBRID_SERVICES.map((service) => (
        <DebridAccountSheet
          key={service}
          visible={open === service}
          service={service}
          account={by(service)}
          onClose={() => setOpen(null)}
          onChanged={() => void reload()}
        />
      ))}
    </SettingsPage>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { ...type.body, fontSize: type.size.base, color: c.text },
    muted: { ...type.body, fontSize: type.size.md, color: c.textMuted },
  });
