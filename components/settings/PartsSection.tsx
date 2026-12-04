import React from 'react';
import { Card, ChipGroup } from './SettingsParts';
import {
  DownloadParts,
  PART_CHOICES,
  STREAM_CHUNK_CHOICES,
  StreamChunks,
  useLinkDownloadPrefs,
} from '../../utils/prefs/linkDownloads';

const OPTIONS: { value: DownloadParts; label: string }[] = PART_CHOICES.map((n) => ({ value: n, label: String(n) }));
const CHUNK_OPTIONS: { value: StreamChunks; label: string }[] = STREAM_CHUNK_CHOICES.map((n) => ({ value: n, label: String(n) }));

/** Parts per download: links, video sites, the browser and playlists, and the video stream chunks that go with it. Rendered on Settings > Downloads. */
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
        minChipWidth={44}
      />
      <ChipGroup
        label="Video stream chunks at once"
        caption="More can be faster on a fast connection. It also uses more memory."
        options={CHUNK_OPTIONS}
        value={prefs.streamChunks}
        onChange={(v) => update({ streamChunks: v })}
        minChipWidth={44}
      />
    </Card>
  );
}
