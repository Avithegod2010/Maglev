/**
 * Saved: what the downloads were (video time, songs, photos, other files), the record holders, and the formats picked.
 * Record rows never show file names: a folded month keeps none, and the page reads the same either way.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { empty, statsCopy as C } from '../../constants/copy';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { BigValue, StatCard } from './StatCard';
import { Card, EmptyCard, Meter, SecHead, type SectionProps, useStatsStyles } from './cards';
import { fmtCount, fmtDuration, fmtSize, shortDate, sourceLabel } from '../../utils/stats/format';
import { dayKey, dayNumber } from '../../utils/stats/time';
import type { BestVal } from '../../utils/stats/parts';

const QUALITY_NAMES: Record<string, string> = { '2160': '4K', '1440': '1440p', '1080': '1080p', '720': '720p', '480': C.quality.lowest, mp3: 'MP3', opus: 'Opus', m4a: 'M4A', original: C.quality.original, jpeg: 'JPEG', png: 'PNG', webp: 'WebP', gif: 'GIF' };

/** "N h M min" for a length in seconds, rounded down to whole minutes. */
const watchText = (secs: number): string => fmtDuration(Math.max(60, Math.floor(secs / 60) * 60));

export function SavedSection({ cards }: SectionProps) {
  const { s, colors, ink } = useStatsStyles();
  const h = useMemo(() => makeStyles(colors), [colors]);
  const sv = cards.saved;
  const q = cards.quality;
  const dateOf = (at: number) => shortDate(dayNumber(dayKey(at * 1000)));
  const rec = (title: string, b: BestVal | null, value: string, who: string) =>
    b ? (
      <View key={title} style={h.rec} accessible accessibilityLabel={`${title}: ${value}, ${who} ${dateOf(b.at)}`}>
        <View style={h.recL}>
          <Text style={h.recT}>{title}</Text>
          <Text style={s.cap}>{`${who} · ${dateOf(b.at)}`}</Text>
        </View>
        <Text style={h.recV}>{value}</Text>
      </View>
    ) : null;
  const viaWord = (b: BestVal) => (b.via ? C.viaShort[b.via as keyof typeof C.viaShort] ?? sourceLabel(b.via) : '—');
  const rows = [
    rec(C.saved.biggest, cards.records.biggest, cards.records.biggest ? fmtSize(cards.records.biggest.value) : '', cards.records.biggest ? viaWord(cards.records.biggest) : ''),
    rec(C.saved.longestVideo, cards.records.longestVideo, cards.records.longestVideo ? fmtDuration(cards.records.longestVideo.value) : '', cards.records.longestVideo ? cards.records.longestVideo.host ?? viaWord(cards.records.longestVideo) : ''),
    rec(C.saved.longestWait, cards.records.longestWait, cards.records.longestWait ? fmtDuration(cards.records.longestWait.value) : '', cards.records.longestWait ? viaWord(cards.records.longestWait) : ''),
  ].filter(Boolean);
  const group = (title: string, unit: string, list: { key: string; count: number; pct: number }[]) => {
    const total = list.reduce((a, m) => a + m.count, 0);
    if (total === 0) return null;
    const top = Math.max(...list.map((m) => m.count));
    return (
      <View key={title} style={h.group}>
        <View style={h.qh}>
          <Text style={s.cap}>{title}</Text>
          <Text style={s.cap}>{`${fmtCount(total)} ${unit}`}</Text>
        </View>
        {list.map((m) => (
          <Meter key={m.key} label={QUALITY_NAMES[m.key] ?? m.key} pct={m.pct} top={m.count === top} valueText={`${m.pct}%`} />
        ))}
      </View>
    );
  };
  // The copy holds the whole sentence; the bucket name goes between its halves so it can be bold.
  const mostly = C.quality.mostly('|').split('|');
  const groups = [group(C.quality.video, C.quality.videos, q.video), group(C.quality.audio, C.quality.tracks, q.audio), group(C.quality.photo, C.quality.photosUnit, q.photo)].filter(Boolean);
  return (
    <View>
      <SecHead title={C.saved.title} />
      <View style={h.grid}>
        <StatCard
          title={C.saved.video}
          value={sv.videoSecs > 0 ? <BigValue text={watchText(sv.videoSecs)} /> : <BigValue />}
          sub={sv.videoSecs > 0 ? C.saved.videoSub : C.saved.videoOnly}
          box="none"
          icon="file-video"
          iconColor={sv.videoSecs > 0 ? ink.data : ink.lineStrong}
          accessibilityLabel={`${C.saved.video}: ${sv.videoSecs > 0 ? watchText(sv.videoSecs) : C.saved.videoOnly}`}
        />
        <StatCard
          title={C.saved.songs}
          value={<BigValue text={fmtCount(sv.songs)} tone={sv.songs ? 'normal' : 'dim'} />}
          sub={sv.albums > 0 ? C.saved.albums(fmtCount(sv.albums)) : ''}
          box="none"
          icon="file-audio"
          iconColor={sv.songs ? ink.data : ink.lineStrong}
          accessibilityLabel={`${C.saved.songs}: ${sv.songs}`}
        />
        <StatCard
          title={C.saved.photos}
          value={<BigValue text={fmtCount(sv.photos)} tone={sv.photos ? 'normal' : 'dim'} />}
          sub={C.saved.photosSub}
          box="none"
          icon="file-image"
          iconColor={sv.photos ? ink.data : ink.lineStrong}
          accessibilityLabel={`${C.saved.photos}: ${sv.photos}`}
        />
        <StatCard
          title={C.saved.files}
          value={<BigValue text={fmtCount(sv.files)} tone={sv.files ? 'normal' : 'dim'} />}
          sub={C.saved.filesSub}
          box="none"
          icon="file"
          iconColor={sv.files ? ink.data : ink.lineStrong}
          accessibilityLabel={`${C.saved.files}: ${sv.files}`}
        />
      </View>
      {rows.length > 0 ? (
        <View style={{ marginTop: spacing.sm }}>
          <Card>
            <View style={h.qh}>
              <Text style={h.recT}>{C.saved.records}</Text>
              <Text style={s.cap}>{C.saved.noNames}</Text>
            </View>
            {rows}
          </Card>
        </View>
      ) : null}
      <SecHead title={C.quality.title} />
      {groups.length === 0 ? (
        <EmptyCard e={empty.statsQuality} />
      ) : (
        <Card>
          {q.mostlyVideo ? (
            <Text style={s.cap}>
              {mostly[0]}
              <Text style={h.bold}>{QUALITY_NAMES[q.mostlyVideo]}</Text>
              {mostly[1]}
              {q.picked4k > 0 ? C.quality.picked4k(fmtCount(q.picked4k)) : ''}
            </Text>
          ) : null}
          {groups}
          <Text style={[s.cap, { marginTop: spacing.sm }]}>{C.quality.favouriteNote}</Text>
        </Card>
      )}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    rec: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 48, borderTopWidth: 1, borderTopColor: c.border },
    recL: { flex: 1 },
    recT: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    recV: { ...type.mono, fontSize: type.size.base, color: c.text, fontVariant: ['tabular-nums'] },
    group: { marginTop: spacing.md },
    qh: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    bold: { ...type.bodyStrong, color: c.text },
  });
