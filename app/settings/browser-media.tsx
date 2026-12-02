import React from 'react';
import { Stack } from 'expo-router';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { ListRow, Toggle } from '../../components/ui';
import { Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { useBrowserPrefs } from '../../utils/prefs/browser';

/** Found files: the same "hide small files" setting the Find videos list uses. Video quality moved to Settings → Video sites. */
export default function BrowserMediaSettings() {
  const [prefs, setPrefs] = useBrowserPrefs();
  const c = browserSettingsCopy.media;

  return (
    <SettingsPage title={browserSettingsCopy.sections.media}>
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
    </SettingsPage>
  );
}
