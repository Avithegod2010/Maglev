import React, { useState } from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { siteSheetCopy } from '../../constants/copy';
import { Card, ChipGroup, InputSheet, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { FocusAnchor, rowKey } from '../../components/settings/settingsFocus';
import { Button, ListRow, Toggle } from '../../components/ui';
import { hostFromAddress, popupOverride, popupOverridePatch, redirectSiteKey, setRedirectBlock, type PopupOverride } from '../../utils/browser/siteRules';
import { asciiAddress, redirectPair, sameRedirectPair } from '../../utils/browser/redirects';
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
  const [addOpen, setAddOpen] = useState(false);
  const host = hostFromAddress(typeof site === 'string' ? site : '');
  const key = redirectSiteKey(host);
  const mode = popupOverride(prefs, host);
  const redirectsBlocked = prefs.redirectBlockHosts.includes(key);
  const destinations = prefs.redirectAllowPairs.filter(([from]) => redirectSiteKey(from) === key);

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
          {redirectsBlocked ? (
            <Section title={copy.destinations}>
              <Card>
                {destinations.map(([from, to]) => (
                  <ListRow key={`${from}/${to}`} title={to} subtitle={copy.from(from)}
                    accessory={<Button label={copy.remove} variant="ghost" accessibilityLabel={copy.removeDestination(from, to)}
                      onPress={() => setPrefs((p) => ({
                        redirectAllowPairs: p.redirectAllowPairs.filter(([s, d]) => s !== from || d !== to),
                      }))} />} />
                ))}
                <FocusAnchor anchorKey={rowKey(copy.addDestination)}>
                  <ListRow title={copy.addDestination} icon="plus" onPress={() => setAddOpen(true)} />
                </FocusAnchor>
              </Card>
            </Section>
          ) : null}
          {mode !== 'default' || redirectsBlocked ? (
            <Button label={copy.reset} variant="secondary" onPress={() => {
              setPrefs((p) => ({ ...popupOverridePatch(p, host, 'default'), redirectBlockHosts: setRedirectBlock(p.redirectBlockHosts, key, false) }));
              router.back();
            }} />
          ) : null}
        </>
      ) : null}
      <InputSheet visible={addOpen && redirectsBlocked} title={copy.addDestination} subtitle={copy.addDestinationHint(host)}
        initial="" placeholder={copy.destinationPlaceholder} submitLabel={copy.addSubmit}
        validate={(raw) => {
          const target = hostFromAddress(asciiAddress(raw), true);
          if (!target) return copy.invalidSite;
          const pair = redirectPair(host, target);
          if (!pair) return copy.sameDestination;
          return destinations.some((saved) => sameRedirectPair(saved, pair)) ? copy.duplicateDestination : null;
        }}
        onClose={() => setAddOpen(false)}
        onSubmit={(raw) => {
          const pair = redirectPair(host, hostFromAddress(asciiAddress(raw), true));
          if (pair) setPrefs((p) => ({ redirectAllowPairs: [...p.redirectAllowPairs, pair] }));
          setAddOpen(false);
        }} />
    </SettingsPage>
  );
}
