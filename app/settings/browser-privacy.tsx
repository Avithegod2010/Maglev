import React, { useRef, useState } from 'react';
import { Text } from 'react-native';
import { Stack } from 'expo-router';
import { historyCopy } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { maglevEngine } from 'maglev-engine';
import { signInCopy } from '../../constants/copy';
import { Button, Dialog, ListRow, Toggle } from '../../components/ui';
import { Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { ClearHistorySheet, type ClearMode } from '../../components/browser/ClearHistorySheet';
import { useTheme } from '../../context/ThemeContext';
import { type } from '../../constants/theme';
import { useBrowserPrefs } from '../../utils/prefs/browser';

export default function BrowserPrivacySettings() {
  const [prefs, setPrefs] = useBrowserPrefs();
  const [clearMode, setClearMode] = useState<ClearMode | null>(null);
  const [askTurnOff, setAskTurnOff] = useState(false);
  const { colors } = useTheme();
  // The sheet keeps its last mode while it slides out.
  const lastMode = useRef<ClearMode>('browsing-data');
  if (clearMode) lastMode.current = clearMode;

  // On phones without separate private profiles, private tabs share the normal cookie jar, so turning the switch off
  // wipes every site's sign-in. Those phones ask first; phones with profiles turn it off with no dialog.
  const onPrivateChange = async (privateBrowsing: boolean) => {
    if (!privateBrowsing && prefs.privateBrowsing) {
      try {
        const r = await maglevEngine.browserPrivateIsolation();
        if (r.ok && !r.profiles) {
          haptic('warn');
          setAskTurnOff(true);
          return;
        }
      } catch {
        // No answer: treat it like a phone with profiles.
      }
    }
    setPrefs({ privateBrowsing });
  };

  return (
    <SettingsPage title={browserSettingsCopy.sections.privacy}>
      <Stack.Screen options={{ headerShown: false }} />

      <Section title={browserSettingsCopy.headers.history}>
        <Card>
          <ListRow
            title={historyCopy.settings.private}
            subtitle={historyCopy.settings.privateSubtitle}
            accessory={<Toggle value={prefs.privateBrowsing} onValueChange={onPrivateChange} accessibilityLabel={historyCopy.settings.private} />}
          />
          <ListRow
            title={historyCopy.settings.keepSiteChoices}
            subtitle={historyCopy.settings.keepSiteChoicesSubtitle}
            // Only private tabs read it, so it is greyed out (still visible) while Private browsing is off.
            disabled={!prefs.privateBrowsing}
            accessory={
              <Toggle
                value={prefs.keepPrivateSiteChoices}
                onValueChange={(keepPrivateSiteChoices) => setPrefs({ keepPrivateSiteChoices })}
                accessibilityLabel={historyCopy.settings.keepSiteChoices}
                disabled={!prefs.privateBrowsing}
              />
            }
          />
          <ListRow
            title={historyCopy.settings.save}
            subtitle={historyCopy.settings.saveSubtitle}
            accessory={<Toggle value={prefs.saveHistory} onValueChange={(saveHistory) => setPrefs({ saveHistory })} accessibilityLabel={historyCopy.settings.save} />}
          />
          <ListRow
            title={historyCopy.settings.suggest}
            subtitle={historyCopy.settings.suggestSubtitle}
            accessory={<Toggle value={prefs.suggestFromHistory} onValueChange={(suggestFromHistory) => setPrefs({ suggestFromHistory })} accessibilityLabel={historyCopy.settings.suggest} />}
          />
          <ListRow
            title={historyCopy.settings.clearOnClose}
            subtitle={historyCopy.settings.clearOnCloseSubtitle}
            accessory={<Toggle value={prefs.clearHistoryOnClose} onValueChange={(clearHistoryOnClose) => setPrefs({ clearHistoryOnClose })} accessibilityLabel={historyCopy.settings.clearOnClose} />}
          />
          <ListRow
            icon="trash"
            title={historyCopy.settings.clear}
            destructive
            onPress={() => {
              haptic('warn');
              setClearMode('range');
            }}
          />
        </Card>
      </Section>

      <Section title={browserSettingsCopy.headers.cookies}>
        <Card>
          <ListRow
            title={browserSettingsCopy.privacy.blockCookies}
            subtitle={browserSettingsCopy.privacy.blockCookiesSubtitle}
            accessory={<Toggle value={prefs.blockThirdPartyCookies} onValueChange={(blockThirdPartyCookies) => setPrefs({ blockThirdPartyCookies })} accessibilityLabel={browserSettingsCopy.privacy.blockCookies} />}
          />
          <ListRow
            title={browserSettingsCopy.privacy.gpc}
            subtitle={browserSettingsCopy.privacy.gpcSubtitle}
            accessory={<Toggle value={prefs.globalPrivacyControl} onValueChange={(globalPrivacyControl) => setPrefs({ globalPrivacyControl })} accessibilityLabel={browserSettingsCopy.privacy.gpc} />}
          />
          <ListRow
            icon="trash"
            title="Clear browsing data"
            destructive
            onPress={() => {
              haptic('warn');
              setClearMode('browsing-data');
            }}
          />
        </Card>
      </Section>

      <Dialog
        visible={askTurnOff}
        onClose={() => setAskTurnOff(false)}
        title={signInCopy.privateOffTitle}
        actions={
          <>
            <Button
              label={signInCopy.privateOffYes}
              variant="danger"
              fullWidth
              onPress={() => {
                setAskTurnOff(false);
                setPrefs({ privateBrowsing: false });
              }}
            />
            <Button label={signInCopy.privateOffNo} variant="secondary" fullWidth onPress={() => setAskTurnOff(false)} />
          </>
        }
      >
        <Text style={{ ...type.body, fontSize: type.size.md, color: colors.textMuted }}>{signInCopy.privateOffBody}</Text>
      </Dialog>

      <ClearHistorySheet visible={clearMode != null} mode={lastMode.current} onClose={() => setClearMode(null)} />
    </SettingsPage>
  );
}
