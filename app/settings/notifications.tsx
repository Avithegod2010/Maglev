import React from 'react';
import { Platform, View } from 'react-native';
import { Stack } from 'expo-router';
import { maglevEngine, type DownloadNoticeMode } from 'maglev-engine';
import { useMaglevEngine } from '../../context/EngineContext';
import { useSettings } from '../../context/SettingsContext';
import { ListRow, RadioCard, Toggle } from '../../components/ui';
import { Card, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { FocusAnchor, rowKey } from '../../components/settings/settingsFocus';
import { notificationsCopy as copy } from '../../constants/copy';
import { spacing } from '../../constants/theme';

/** Live Updates (promoted notifications) exist from Android 16 (API 36). */
const LIVE_UPDATES_API = 36;

export default function NotificationSettings() {
  const { permissionStatus, openLiveUpdateSettings } = useMaglevEngine();
  const showLiveUpdates = Platform.OS === 'android' && Number(Platform.Version) >= LIVE_UPDATES_API;
  const liveUpdatesOn = permissionStatus?.liveUpdates === 'granted';
  const { settings, updateSettings } = useSettings();
  const notices = settings.notifications;
  const setNotices = (p: Partial<typeof notices>) => updateSettings((prev) => ({ notifications: { ...prev.notifications, ...p } }));
  const mode = (downloads: DownloadNoticeMode) => () => setNotices({ downloads });

  return (
    <SettingsPage title="Notifications">
      <Stack.Screen options={{ headerShown: false }} />
      {Platform.OS === 'android' ? (
        <Section title={copy.downloadsTitle}>
          <FocusAnchor anchorKey={rowKey(copy.downloadsTitle)}>
            <View accessibilityRole="radiogroup" accessibilityLabel={copy.downloadsTitle} style={{ gap: spacing.sm }}>
              <RadioCard icon="bell" title={copy.summaryTitle} description={copy.summaryBody} selected={notices.downloads !== 'each'} onPress={mode('summary')} />
              <RadioCard icon="copy" title={copy.eachTitle} description={copy.eachBody} selected={notices.downloads === 'each'} onPress={mode('each')} />
            </View>
          </FocusAnchor>
          {notices.downloads !== 'each' ? (
            <Card>
              <ListRow
                title={copy.bigTitle}
                subtitle={copy.bigBody}
                accessory={<Toggle value={notices.bigOwn} onValueChange={(bigOwn) => setNotices({ bigOwn })} accessibilityLabel={copy.bigTitle} />}
              />
            </Card>
          ) : null}
        </Section>
      ) : null}
      {Platform.OS === 'android' ? (
        <Card>
          <ListRow
            title="Finished-download alerts"
            subtitle="Choose sound and banners in Android settings."
            onPress={() => void maglevEngine.openNotificationSettings('completed')}
            accessibilityHint="Opens Android settings"
          />
        </Card>
      ) : null}
      {showLiveUpdates ? (
        <Card>
          <ListRow
            title="Live progress in status bar"
            subtitle="Shows download progress at the top of your screen."
            value={liveUpdatesOn ? 'On' : 'Off'}
            onPress={() => void openLiveUpdateSettings()}
            accessibilityHint="Opens Android settings"
          />
        </Card>
      ) : null}
    </SettingsPage>
  );
}
