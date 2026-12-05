import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { maglevEngine } from 'maglev-engine';
import { useTheme } from '../context/ThemeContext';
import { useSettings } from '../context/SettingsContext';
import { effectiveDefault } from '../utils/debridAdd';
import { useMaglevEngine } from '../context/EngineContext';
import { ThemeColors, radius, spacing, touch, type } from '../constants/theme';
import { haptic } from '../constants/haptics';
import { linkBatchCopy as C } from '../constants/copy';
import { Banner, Button, Chip, EmptyBlock, Screen } from '../components/ui';
import { PixelIcon, type PixelIconName } from '../components/PixelIcon';
import { Checkbox } from '../components/detail/Checkbox';
import { MAX_LINKS, matchTransfers, type FoundKind, type FoundLink } from '../utils/linkBatch';
import { takeLinkBatch } from '../utils/linkBatchHandoff';

type Filter = 'all' | 'ticked' | 'notTicked';

const ICONS: Record<FoundKind, PixelIconName> = {
  torrent: 'magnet',
  hash: 'magnet',
  torrent_file: 'magnet',
  video: 'file-video',
  stream: 'stream',
  file: 'file',
  link: 'link',
  playlist: 'queue',
  own_network: 'network',
  unsupported: 'warning',
};

/** Kinds this version adds from the list. Video pages, streams and other web links need the batch queue. */
const ADDABLE: ReadonlySet<FoundKind> = new Set(['torrent', 'hash', 'torrent_file', 'file']);
/** Every kind that would join the torrent network: a magnet, a bare hash, and a .torrent link alike. */
const TORRENT_KINDS: ReadonlySet<FoundKind> = new Set(['torrent', 'hash', 'torrent_file']);
/** Kinds that can never be ticked, whatever the version. */
const NEVER: ReadonlySet<FoundKind> = new Set(['playlist', 'own_network', 'unsupported']);

function hostOf(url: string): string {
  return /^[a-z]+:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url)?.[1]?.replace(/^www\./i, '') ?? '';
}

/** The name a row shows: what the link carries, else a plain word for its kind. */
function nameOf(l: FoundLink): string {
  if (l.name) return l.name;
  if (l.kind === 'hash') return C.lines.hashName;
  if (l.kind === 'torrent') return C.lines.torrent;
  return l.url.replace(/^[a-z]+:\/\/(?:www\.)?/i, '');
}

function lineOf(l: FoundLink, have: boolean, serviceOn: boolean): string {
  if (have) return C.lines.inTransfers;
  if (serviceOn && TORRENT_KINDS.has(l.kind)) return C.lines.serviceOn;
  const host = hostOf(l.url);
  switch (l.kind) {
    case 'torrent': return C.lines.torrent;
    case 'hash': return C.lines.hash;
    case 'torrent_file': return C.lines.torrentFile(host);
    case 'playlist': return C.lines.playlist;
    case 'own_network': return C.lines.ownNetwork;
    case 'unsupported': return C.lines.unsupported;
    case 'file': return C.lines.file(host);
    default: return C.lines.later;
  }
}

interface Row {
  link: FoundLink;
  have: boolean;
  /** Can be ticked at all. */
  canTick: boolean;
  line: string;
}

/**
 * Review links. The text was already read into a list of links; the person ticks what to add. This version adds
 * torrents and file links one after another; video pages, streams and other web links are listed but wait for the batch queue.
 */
export default function AddLinksScreen() {
  const params = useLocalSearchParams<{ batch?: string; via?: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { telemetry, downloads, showNotice } = useMaglevEngine();
  const { settings } = useSettings();
  // A download service is a privacy choice made for magnets: this list never sends one to peers behind it. The
  // choice made on the paste screen wins; without one, the saved setting decides.
  const via = typeof params.via === 'string' && params.via ? params.via : null;
  const serviceOn = via ? via !== 'maglev' : effectiveDefault(settings.debrid) !== 'maglev';
  const [links, setLinks] = useState<FoundLink[] | null>(null);
  const taken = useRef(false);
  useEffect(() => {
    if (taken.current) return;
    taken.current = true;
    setLinks(takeLinkBatch(typeof params.batch === 'string' ? params.batch : '') ?? []);
  }, [params.batch]);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.dismissTo('/');
  }, [router]);

  const haveKeys = useMemo(
    () => matchTransfers(links ?? [], telemetry.torrents.map((t) => t.id), downloads),
    [links, telemetry.torrents, downloads],
  );
  const rows: Row[] = useMemo(
    () =>
      (links ?? []).map((link) => {
        const have = haveKeys.has(link.key);
        const magnet = TORRENT_KINDS.has(link.kind);
        const canTick = !NEVER.has(link.kind) && ADDABLE.has(link.kind) && !(serviceOn && magnet);
        return { link, have, canTick, line: lineOf(link, have, serviceOn) };
      }),
    [links, haveKeys, serviceOn],
  );

  // What was ticked by hand is kept when the Transfers marks change; the first look ticks every plain row.
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const tickedNow = useMemo(() => {
    if (ticked) return ticked;
    const first = new Set<string>();
    for (const r of rows) if (r.canTick && r.link.ticked && !r.have && first.size < MAX_LINKS) first.add(r.link.key);
    return first;
  }, [ticked, rows]);

  const [filter, setFilter] = useState<Filter>('all');
  const [adding, setAdding] = useState(false);

  const toggle = useCallback(
    (key: string, on: boolean) => {
      haptic('select');
      const next = new Set(tickedNow);
      if (on && next.size >= MAX_LINKS) return;
      if (on) next.add(key);
      else next.delete(key);
      setTicked(next);
    },
    [tickedNow],
  );
  const selectAll = () => {
    haptic('select');
    const next = new Set<string>();
    for (const r of rows) if (r.canTick && !r.have && r.link.kind !== 'hash' && next.size < MAX_LINKS) next.add(r.link.key);
    setTicked(next);
  };
  const clear = () => {
    haptic('select');
    setTicked(new Set());
  };

  const cantAdd = rows.filter((r) => !r.canTick).length;
  const inTransfers = rows.filter((r) => r.have).length;
  const shown = rows.filter((r) => (filter === 'all' ? true : filter === 'ticked' ? tickedNow.has(r.link.key) : !tickedNow.has(r.link.key)));
  const n = tickedNow.size;

  const add = useCallback(async () => {
    if (adding || !n) return;
    setAdding(true);
    haptic('tap');
    const picked = rows.filter((r) => tickedNow.has(r.link.key));
    let ok = 0;
    // One at a time, in the order shown. A failed one is counted and the rest carry on.
    for (const r of picked) {
      try {
        const res =
          r.link.kind === 'file'
            ? await maglevEngine.addDownload(r.link.url, {})
            : await maglevEngine.addTorrent(r.link.kind === 'hash' ? `magnet:?xt=urn:btih:${r.link.key.slice(5)}` : r.link.url, {});
        if (res.ok) ok++;
      } catch {
        // counted below
      }
    }
    router.dismissTo('/');
    showNotice({ message: ok === picked.length ? C.notices.added(ok, picked.length) : `${C.notices.added(ok, picked.length)} ${C.notices.someFailed(picked.length - ok)}` });
  }, [adding, n, rows, tickedNow, router, showNotice]);

  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      const on = tickedNow.has(item.link.key);
      const label = `${nameOf(item.link)}, ${item.line}`;
      return (
        <View style={[styles.row, !item.canTick && styles.rowDim]} accessible={!item.canTick} accessibilityLabel={!item.canTick ? label : undefined}>
          <View style={styles.tick}>
            {item.canTick ? <Checkbox checked={on} onChange={(v) => toggle(item.link.key, v)} accessibilityLabel={label} /> : null}
          </View>
          <View style={styles.icon}>
            <PixelIcon name={ICONS[item.link.kind]} size={20} color={colors.textMuted} />
          </View>
          <View style={styles.text}>
            <Text style={styles.name} numberOfLines={1} ellipsizeMode="middle">
              {nameOf(item.link)}
              {item.link.times > 1 ? `  ${item.link.times}×` : ''}
            </Text>
            <Text style={styles.line}>{item.line}</Text>
          </View>
        </View>
      );
    },
    [tickedNow, toggle, styles, colors.textMuted],
  );

  if (links === null) return <Screen title={C.title} onBack={close} />;
  if (!links.length) {
    return (
      <Screen title={C.title} onBack={close}>
        <EmptyBlock icon="link" title={C.noneFound} />
      </Screen>
    );
  }
  return (
    <Screen title={C.title} onBack={close} edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.sum}>
        <Text style={styles.counts}>
          {[C.counts.found(rows.length), C.counts.ticked(n), inTransfers ? C.counts.inTransfers(inTransfers) : null, cantAdd ? C.counts.cantAdd(cantAdd) : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <View style={styles.chips}>
          <Chip label={C.filters.all} selected={filter === 'all'} onPress={() => setFilter('all')} />
          <Chip label={C.filters.ticked} selected={filter === 'ticked'} onPress={() => setFilter('ticked')} />
          <Chip label={C.filters.notTicked} selected={filter === 'notTicked'} onPress={() => setFilter('notTicked')} />
          <Chip label={C.filters.selectAll} onPress={selectAll} />
          <Chip label={C.filters.clear} onPress={clear} />
        </View>
        {links.length > MAX_LINKS ? <Banner tone="warning" title={C.capNote(MAX_LINKS)} /> : null}
      </View>
      <FlatList data={shown} keyExtractor={(r) => r.link.key} renderItem={renderItem} style={styles.list} initialNumToRender={20} windowSize={9} />
      <View style={styles.foot}>
        <Button label={n ? C.add(n) : C.addNone} size="lg" fullWidth disabled={!n || adding} onPress={() => void add()} />
      </View>
    </Screen>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    sum: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: spacing.sm, borderBottomWidth: 1, borderBottomColor: c.border },
    counts: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    list: { flex: 1 },
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingRight: spacing.lg, borderBottomWidth: 1, borderBottomColor: c.border },
    rowDim: { opacity: 0.6 },
    tick: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    icon: { width: 28, alignItems: 'center' },
    text: { flex: 1, paddingLeft: spacing.sm, paddingVertical: spacing.sm },
    name: { ...type.mono, fontSize: type.size.md, color: c.text },
    line: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    foot: { padding: spacing.lg, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg },
  });
