import React from 'react';
import { Stack } from 'expo-router';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { ListRow, Toggle } from '../../components/ui';
import { Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { useBrowserPrefs } from '../../utils/prefs/browser';

/** The two browser switches too small for a page each: hiding small files in Find videos, and trying https first. */
export default function BrowserMoreSettings() {
  const [prefs, setPrefs] = useBrowserPrefs();
  const c = browserSettingsCopy.media;
  const a = browserSettingsCopy.advanced;

  return (
    <SettingsPage title={browserSettingsCopy.sections.extras}>
      <Stack.Screen options={{ headerShown: false }} />

      <Section title={browserSettingsCopy.headers.foundFiles}>
        <Card>
          <ListRow
            title={c.hideSmall}
            subtitle={c.hideSmallSubtitle}
            accessory={<Toggle value={prefs.hideSmallFiles} onValueChange={(hideSmallFiles) => setPrefs({ hideSmallFiles })} accessibilityLabel={c.hideSmall} />}
          />
        </Card>
      </Section>

      <Section title={browserSettingsCopy.headers.security}>
        <Card>
          <ListRow
            title={a.httpsFirst}
            subtitle={a.httpsFirstSubtitle}
            accessory={<Toggle value={prefs.httpsFirst} onValueChange={(httpsFirst) => setPrefs({ httpsFirst })} accessibilityLabel={a.httpsFirst} />}
          />
        </Card>
      </Section>
    </SettingsPage>
  );
}
