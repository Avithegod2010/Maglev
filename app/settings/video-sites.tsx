import React from 'react';
import { Stack } from 'expo-router';
import { Card, ChipGroup, SettingsPage } from '../../components/settings/SettingsParts';
import { useBrowserPrefs, type SoundLanguage, type StreamQuality, type VideoType } from '../../utils/prefs/browser';

const TYPES: readonly { value: VideoType; label: string }[] = [
  { value: 'video', label: 'Video' },
  { value: 'audio', label: 'Audio' },
];

// The list goes up to 2160p and has no "Best available": 4K only when it is picked here. Default 1080p.
const QUALITIES: readonly { value: StreamQuality; label: string }[] = [
  { value: '2160', label: '2160p' },
  { value: '1440', label: '1440p' },
  { value: '1080', label: '1080p' },
  { value: '720', label: '720p' },
  { value: '480', label: '480p' },
  { value: '360', label: '360p' },
  { value: 'ask', label: 'Ask each time' },
];

const LANGUAGES: readonly { value: SoundLanguage; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'phone', label: "Phone's language" },
];

/**
 * The defaults for video links. They reach the Quick card, its background job and the playlist queue through the
 * governance push in SettingsContext, and Download options reads them as its starting values. "Add title and cover"
 * is not here: nothing writes tags into the saved file yet, and a switch that does nothing must not ship.
 */
export default function VideoSitesSettings() {
  const [prefs, setPrefs] = useBrowserPrefs();

  return (
    <SettingsPage title="Video sites">
      <Stack.Screen options={{ headerShown: false }} />
      <Card>
        <ChipGroup
          label="Download saves"
          caption="You can switch it for each download on the Quick card."
          options={TYPES}
          value={prefs.videoType}
          onChange={(videoType) => setPrefs({ videoType })}
        />
      </Card>
      <Card>
        <ChipGroup
          label="Video quality"
          caption="Maglev takes this height, or the closest one below it. YouTube's 1440p and 4K can't be saved yet, so those give 1080p there."
          options={QUALITIES}
          value={prefs.streamQuality}
          onChange={(streamQuality) => setPrefs({ streamQuality })}
        />
      </Card>
      <Card>
        <ChipGroup
          label="Sound language"
          caption="Used when a video has more than one. If it has none in your language, you get the original."
          options={LANGUAGES}
          value={prefs.soundLanguage}
          onChange={(soundLanguage) => setPrefs({ soundLanguage })}
        />
      </Card>
    </SettingsPage>
  );
}
