import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Stack, useFocusEffect } from 'expo-router';
import type { DebridAccount, DebridService } from 'maglev-engine';
import { useSettings } from '../../context/SettingsContext';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { debridSettingsCopy as copy } from '../../constants/debridSettingsCopy';
import { Banner, ListRow, SectionHeader, Toggle } from '../../components/ui';
import { Card, ChipGroup, SettingsPage } from '../../components/settings/SettingsParts';
import { DebridAccountSheet } from '../../components/settings/DebridAccountSheet';
import { DEBRID_NAMES, isExperimentalService } from '../../utils/debridCopy';
import { DEBRID_SERVICES, isFreeTorBox, serviceSubtitle, sheetSubtitle, useDebridAccounts } from '../../utils/debridAccounts';
import { DebridChoiceLine } from '../../components/add/DebridChoice';
import { debridOn } from '../../utils/debridAdd';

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
  const torboxAccount = by('torbox');
  const torboxFree = !!torboxAccount && isFreeTorBox(torboxAccount);
  const signedOut = DEBRID_SERVICES.find((service) => {
    const a = by(service);
    return !!a?.connected && a.state === 'sign_in';
  });
  const setDebrid = (patch: Partial<typeof d>) => updateSettings((prev) => ({ debrid: { ...prev.debrid, ...patch } }));
  const enabled = debridOn(d);
  // Where Add torrent starts: Direct, or a connected service.
  // A Free TorBox account can't be picked: Maglev can't use it, so Add torrent would never offer it.
  const connectedServices = DEBRID_SERVICES.filter((service) => {
    const a = by(service);
    return !!a?.connected && !isFreeTorBox(a);
  });
  const sheetSubs: Partial<Record<DebridService, string>> = {};
  for (const service of connectedServices) {
    const a = by(service);
    if (a) sheetSubs[service] = sheetSubtitle(a);
  }

  return (
    <SettingsPage title={copy.pageTitle}>
      <Stack.Screen options={{ headerShown: false }} />
      <Text style={s.body}>{copy.intro}</Text>

      <Card>
        <ListRow
          title={copy.useDebridTitle}
          subtitle={copy.useDebridSubtitle}
          accessory={
            <Toggle value={enabled} onValueChange={(v) => setDebrid({ enabled: v })} accessibilityLabel={copy.useDebridTitle} />
          }
        />
      </Card>

      {enabled && signedOut ? (
        <Banner
          tone="warning"
          title={copy.bannerTitle(DEBRID_NAMES[signedOut])}
          body={copy.bannerBody}
          actionLabel={copy.bannerAction}
          onAction={() => setOpen(signedOut)}
        />
      ) : null}

      {enabled ? (
        <>
          <SectionHeader title={copy.servicesHeader} />
          <Card>
            {DEBRID_SERVICES.map((service) => {
              const sub = subtitleOf(service);
              return (
                <ListRow
                  key={service}
                  icon="cloud"
                  title={DEBRID_NAMES[service]}
                  experimental={isExperimentalService(service)}
                  subtitle={sub.text}
                  subtitleTone={sub.danger ? 'danger' : undefined}
                  onPress={() => setOpen(service)}
                />
              );
            })}
          </Card>
          {torboxFree ? <Text style={s.muted}>{copy.torboxFreeNote}</Text> : null}
          {DEBRID_SERVICES.some(isExperimentalService) ? <Text style={s.muted}>{copy.experimentalNote}</Text> : null}
        </>
      ) : null}

      {enabled && connectedServices.length > 0 ? (
        <>
          <SectionHeader title={copy.addingHeader} />
          <Card>
            <ChipGroup
              label={copy.defaultTitle}
              caption={copy.defaultCaption}
              control={
                <DebridChoiceLine
                  services={connectedServices}
                  value={d.downloadWith}
                  onChange={(v) => setDebrid({ downloadWith: v })}
                  subtitles={sheetSubs}
                  caption={false}
                />
              }
            />
            <Text style={[s.muted, s.privacy]}>{copy.defaultPrivacy}</Text>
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
    privacy: { paddingHorizontal: spacing.lg },
    muted: { ...type.body, fontSize: type.size.md, color: c.textMuted },
  });
