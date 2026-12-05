import React from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { siteSheetCopy } from '../../constants/copy';
import { Card, ChipGroup, SettingsPage } from '../../components/settings/SettingsParts';
import { Button, ListRow, Toggle } from '../../components/ui';
import { hostFromAddress, popupOverride, popupOverridePatch, redirectSiteKey, setRedirectBlock, type PopupOverride } from '../../utils/browser/siteRules';
import { useBrowserPrefs } from '../../utils/prefs/browser';

const copy = browserSettingsCopy.siteRules;
const popupChoices: { value: PopupOverride; label: string }[] = [
  { value: 'default', label: copy.useDefault },
  { value: 'allow', label: siteSheetCopy.allow },
  { value: 'block', label: siteSheetCopy.block },
];

export default function BrowserSiteRules() {
  const { site } = useLocalSearchParams<{ site?: string }>();
  const router = useRouter();
  const [prefs, setPrefs] = useBrowserPrefs();
  const host = hostFromAddress(typeof site === 'string' ? site : '');
  const key = redirectSiteKey(host);
  const mode = popupOverride(prefs, host);
  const redirectsBlocked = prefs.redirectBlockHosts.includes(key);

  return (
    <SettingsPage title={host || browserSettingsCopy.blocking.siteRules}>
      <Stack.Screen options={{ headerShown: false }} />
      {host ? (
        <>
          <Card>
            <ChipGroup label={browserSettingsCopy.siteRules.popups} options={popupChoices} value={mode}
              onChange={(value) => setPrefs((p) => popupOverridePatch(p, host, value))} />
          </Card>
          <Card>
            <ListRow title={siteSheetCopy.redirectToggle} subtitle={siteSheetCopy.redirectHint}
              accessory={<Toggle value={redirectsBlocked} accessibilityLabel={siteSheetCopy.redirectToggle}
                onValueChange={(blocked) => setPrefs((p) => ({ redirectBlockHosts: setRedirectBlock(p.redirectBlockHosts, key, blocked) }))} />} />
          </Card>
          {mode !== 'default' || redirectsBlocked ? (
            <Button label={copy.reset} variant="secondary" onPress={() => {
              setPrefs((p) => ({ ...popupOverridePatch(p, host, 'default'), redirectBlockHosts: setRedirectBlock(p.redirectBlockHosts, key, false) }));
              router.back();
            }} />
          ) : null}
        </>
      ) : null}
    </SettingsPage>
  );
}
