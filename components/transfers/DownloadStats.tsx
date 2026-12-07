import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DownloadSnapshot } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { spacing, type, type ThemeColors } from '../../constants/theme';
import { networkCopy } from '../../constants/copy';
import { useSettings } from '../../context/SettingsContext';
import { PixelIcon } from '../PixelIcon';
import { formatBytes, formatEta, formatSpeed } from '../../constants/format';
import { StatGrid } from '../detail/StatGrid';
import { TimingRow } from '../detail/TimingRow';

/**
 * What the download page shows about a link download's numbers. Its own component so a later
 * Compact mode can swap it. A 2x2 grid (Speed, Time left, Downloaded, Connections), then the timing row in every state.
 * Nothing is invented: a value the engine does not know, or that has no meaning right now, reads "—".
 */
export type DownloadStatsInput = Pick<
  DownloadSnapshot,
  'state' | 'downBps' | 'eta' | 'size' | 'downloaded' | 'segmentsActive' | 'segmentsMobile' | 'boostOff' | 'activeSecs' | 'finishedAt' | 'addedAt' | 'sessionBytes' | 'bytesWifi' | 'bytesMobile'
>;

// This is the link page's Detailed block. It takes only the fields it draws, so the Download page
// sheet can render it from fixed sample data.
/** The muted line for a download Boost skips (a site that signs links for one address). Shown in Compact too. */
export function OneConnectionNote({ boostOff }: { boostOff?: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const boostOn = useSettings().settings.network.boost.enabled;
  if (!boostOn || !boostOff) return null;
  return (
    <View style={styles.note}>
      <PixelIcon name="about" size={16} color={colors.textMuted} />
      <Text style={styles.noteText}>{networkCopy.boost.oneConnection}</Text>
    </View>
  );
}

export function DownloadStats({ download: d }: { download: DownloadStatsInput }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const running = d.state === 'downloading';
  const mobile = d.segmentsMobile ?? 0;
  const connections = running ? String(d.segmentsActive) : '—';
  return (
    <View style={styles.wrap}>
      <StatGrid
        columns={2}
        stats={[
          { label: 'Speed', value: running ? formatSpeed(d.downBps) : '—', tint: colors.download },
          // Finished: "Done" here; the average speed is already on the timing row below, so Speed stays "—".
          { label: 'Time left', value: d.state === 'finished' ? 'Done' : running && d.eta >= 0 ? formatEta(d.eta) : '—' },
          { label: 'Downloaded', value: d.size ? `${formatBytes(d.downloaded)} of ${formatBytes(d.size)}` : formatBytes(d.downloaded) },
          { label: 'Connections', value: connections, note: running && mobile > 0 ? networkCopy.boost.connectionsOnMobile(mobile) : undefined },
        ]}
      />
      <OneConnectionNote boostOff={d.boostOff} />
      <TimingRow
        timing={{
          activeSecs: d.activeSecs,
          finishedAt: d.finishedAt,
          addedAt: d.addedAt,
          sessionBytes: d.sessionBytes,
          bytesWifi: d.bytesWifi,
          bytesMobile: d.bytesMobile,
        }}
      />
    </View>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  // The grid's own gap.
  wrap: { gap: spacing.sm },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  noteText: { ...type.body, flex: 1, fontSize: type.size.sm, lineHeight: 17, color: c.textMuted },
});
