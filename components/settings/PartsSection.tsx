import React from 'react';
import { Card, ChipGroup } from './SettingsParts';
import { DownloadParts, PART_CHOICES, useLinkDownloadPrefs } from '../../utils/prefs/linkDownloads';

const OPTIONS: { value: DownloadParts; label: string }[] = PART_CHOICES.map((n) => ({ value: n, label: String(n) }));

/** Parts per download: links, video sites, the browser and playlists. Rendered on Settings > Downloads. */
export function PartsSection() {
  const [prefs, update] = useLinkDownloadPrefs();
  return (
    <Card>
      <ChipGroup
        label="Parts per download"
        caption="More parts can be faster. Some servers refuse many at once, and Maglev then uses one."
        options={OPTIONS}
        value={prefs.downloadParts}
        onChange={(v) => update({ downloadParts: v })}
      />
    </Card>
  );
}
