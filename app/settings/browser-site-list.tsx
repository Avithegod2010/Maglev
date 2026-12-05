import React, { useState } from 'react';
import { Stack, useRouter } from 'expo-router';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { siteSheetCopy } from '../../constants/copy';
import { Card, InputSheet, SettingsPage } from '../../components/settings/SettingsParts';
import { FocusAnchor, rowKey } from '../../components/settings/settingsFocus';
import { HostList } from '../../components/browser/HostList';
import { ListRow } from '../../components/ui';
import { configuredSiteHosts, hostFromAddress, popupOverride, redirectSiteKey } from '../../utils/browser/siteRules';
import { useBrowserPrefs } from '../../utils/prefs/browser';

export default function BrowserConfiguredSites() {
  const [prefs] = useBrowserPrefs();
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const copy = browserSettingsCopy.siteRules;
  const openSite = (site: string) => router.push({ pathname: '/settings/browser-site-rules', params: { site } });
  const summary = (host: string) => {
    const popup = popupOverride(prefs, host);
    const redirect = prefs.redirectBlockHosts.includes(redirectSiteKey(host));
    return [
      popup === 'allow' ? copy.popupAllowed : null,
      popup === 'block' ? copy.popupBlocked : null,
      redirect ? copy.redirectsBlocked : null,
    ].filter(Boolean).join(' · ');
  };

  return (
    <SettingsPage title={browserSettingsCopy.blocking.siteRules}>
      <Stack.Screen options={{ headerShown: false }} />
      <Card>
        <FocusAnchor anchorKey={rowKey(siteSheetCopy.redirectToggle)}>
          <FocusAnchor anchorKey={rowKey(copy.popups)}>
            <FocusAnchor anchorKey={rowKey(copy.addDestination)}>
              <ListRow icon="plus" title={copy.add} onPress={() => setAddOpen(true)} />
            </FocusAnchor>
          </FocusAnchor>
        </FocusAnchor>
      </Card>
      <HostList hosts={configuredSiteHosts(prefs)} empty={{ icon: 'shield', ...copy.empty }} onOpen={openSite} subtitle={summary} />
      <InputSheet
        visible={addOpen}
        title={copy.add}
        subtitle={copy.addHint}
        initial=""
        placeholder="example.com"
        submitLabel="Add"
        validate={(raw) => (hostFromAddress(raw) ? null : copy.invalidSite)}
        onClose={() => setAddOpen(false)}
        onSubmit={(raw) => {
          setAddOpen(false);
          openSite(hostFromAddress(raw));
        }}
      />
    </SettingsPage>
  );
}
