import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { browserTabs } from '../../constants/copy';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { spacing } from '../../constants/theme';
import { ListRow, RadioCard, Toggle } from '../../components/ui';
import { Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { FocusAnchor, rowKey } from '../../components/settings/settingsFocus';
import type { PixelIconName } from '../../components/PixelIcon';
import { blockedSiteRows, loadPopupLog, type PopupLog } from '../../utils/browser/popupLog';
import { relativeTime } from '../../utils/feeds';
import { configuredSiteHosts } from '../../utils/browser/siteRules';
import { useBrowserPrefs, type PopupPolicy } from '../../utils/prefs/browser';
import { newestUpdate, useFilterStatus } from '../../utils/filters';

const POPUP_CHOICES: { value: PopupPolicy; title: string; line: string; icon: PixelIconName }[] = [
  { value: 'ask', title: browserTabs.settings.ask, line: browserSettingsCopy.popupLines.ask, icon: 'bell' },
  { value: 'block', title: browserTabs.settings.block, line: browserSettingsCopy.popupLines.block, icon: 'shield' },
  { value: 'allow', title: browserTabs.settings.allow, line: browserSettingsCopy.popupLines.allow, icon: 'external' },
];

/** Trailing text for a site list row: the count, or None. */
const countText = (n: number) => (n === 0 ? 'None' : String(n));

/** Rows under a main switch that is off: dimmed, and still there to open. */
function Dim({ off, children }: { off: boolean; children: React.ReactNode }) {
  return <View style={off ? styles.dim : undefined}>{children}</View>;
}

/** Subtitle of the Blocked pop-ups row: "None", "1 site" or "N sites". */
const siteCountText = (n: number) => (n === 0 ? browserSettingsCopy.blockedPopups.none : n === 1 ? '1 site' : `${n} sites`);

export default function BrowserBlockingSettings() {
  const router = useRouter();
  const [prefs, setPrefs] = useBrowserPrefs();
  const [log, setLog] = useState<PopupLog>(() => loadPopupLog());
  const copy = browserSettingsCopy.blocking;
  // The log changes on the list and detail screens, so read it again whenever this screen comes back.
  useFocusEffect(useCallback(() => setLog(loadPopupLog()), []));
  // When the newest list in use was updated; unknown (no native engine yet) keeps the plain subtitle.
  const filters = useFilterStatus();
  const listUpdated = newestUpdate(filters);
  const blockedSites = blockedSiteRows(prefs.popupBlockHosts, log).length;
  const h = browserSettingsCopy.headers;

  return (
    <SettingsPage title={browserSettingsCopy.sections.blocking}>
      <Stack.Screen options={{ headerShown: false }} />

      <Section title={h.ads} caption={prefs.adBlock ? copy.hint : copy.offHint}>
        <Card>
          <ListRow
            title={copy.adBlock}
            subtitle={copy.adBlockSubtitle}
            accessory={<Toggle value={prefs.adBlock} onValueChange={(adBlock) => setPrefs({ adBlock })} accessibilityLabel={copy.adBlock} />}
          />
          <Dim off={!prefs.adBlock}>
            <ListRow
              title={copy.blocklists}
              subtitle={
                !prefs.adBlock
                  ? copy.offSummary
                  : filters
                    ? copy.listsSummary(prefs.filterLists.length, listUpdated != null ? relativeTime(listUpdated) : null)
                    : copy.blocklistsSubtitle
              }
              onPress={() => router.push('/settings/browser-blocklists' as never)}
            />
            <ListRow
              title={copy.adSites}
              subtitle={!prefs.adBlock ? copy.offSummary : undefined}
              value={copy.sitesCount(prefs.allowAdsHosts.length)}
              onPress={() => router.push('/settings/browser-ad-sites' as never)}
            />
          </Dim>
        </Card>
      </Section>

      <Section title={h.popups}>
        <View accessibilityRole="radiogroup" style={styles.radioGroup}>
          {POPUP_CHOICES.map((c) => (
            <FocusAnchor key={c.value} anchorKey={rowKey(c.title)}>
              <RadioCard
                icon={c.icon}
                title={c.title}
                description={c.line}
                selected={prefs.popupPolicy === c.value}
                onPress={() => setPrefs({ popupPolicy: c.value })}
              />
            </FocusAnchor>
          ))}
        </View>
        <Card>
          <ListRow
            title={browserSettingsCopy.blockedPopups.row}
            subtitle={siteCountText(blockedSites)}
            onPress={() => router.push('/settings/browser-blocked-popups' as never)}
          />
          <ListRow
            title={copy.siteRules}
            value={countText(configuredSiteHosts(prefs).length)}
            onPress={() => router.push('/settings/browser-redirect-sites')}
          />
        </Card>
      </Section>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  radioGroup: { gap: spacing.sm },
  dim: { opacity: 0.5 },
});
