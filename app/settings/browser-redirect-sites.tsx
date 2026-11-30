import React, { useState } from 'react';
import { Stack } from 'expo-router';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { Card, InputSheet, SettingsPage } from '../../components/settings/SettingsParts';
import { HostList } from '../../components/browser/HostList';
import { ListRow } from '../../components/ui';
import { addSiteHost, normalizeSiteHost, removeSiteHost } from '../../utils/browser/popups';
import { useBrowserPrefs } from '../../utils/prefs/browser';

function hostFromAddress(raw: string): string {
  const site = /^(?:https?:\/\/)?(\[[a-f\d:.]+\]|[\w.-]+)(?::\d{1,5})?(?:[/?#][^\s\\]*)?$/i.exec(raw.trim());
  return site ? normalizeSiteHost(site[1]) : '';
}

export default function BrowserRedirectSites() {
  const [prefs, setPrefs] = useBrowserPrefs();
  const [addOpen, setAddOpen] = useState(false);
  const c = browserSettingsCopy.redirects;

  return (
    <SettingsPage title={browserSettingsCopy.blocking.redirectSites}>
      <Stack.Screen options={{ headerShown: false }} />
      <Card>
        <ListRow icon="plus" title={c.addSite} onPress={() => setAddOpen(true)} />
      </Card>
      <HostList
        hosts={prefs.redirectBlockHosts}
        empty={{ icon: 'shield', ...c.empty }}
        removeLabel={c.remove}
        onRemove={(host) => setPrefs((p) => ({ redirectBlockHosts: removeSiteHost(p.redirectBlockHosts, host) }))}
      />
      <InputSheet
        visible={addOpen}
        title={c.addSite}
        subtitle={c.addHint}
        initial=""
        placeholder="example.com"
        submitLabel="Add"
        validate={(raw) => (hostFromAddress(raw) ? null : c.invalidSite)}
        onClose={() => setAddOpen(false)}
        onSubmit={(raw) => {
          const host = hostFromAddress(raw);
          setPrefs((p) => ({ redirectBlockHosts: addSiteHost(p.redirectBlockHosts, host) }));
          setAddOpen(false);
        }}
      />
    </SettingsPage>
  );
}
