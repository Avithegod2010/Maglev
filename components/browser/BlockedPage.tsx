import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { blockedPageCopy } from '../../constants/copy';
import { filterListName } from '../../constants/filterListsCopy';
import { PixelIcon } from '../PixelIcon';
import { Button } from '../ui';

/** Lists of trackers: a page they block is usually a tracking link on the way somewhere else. */
const TRACKER_LISTS = new Set(['easyprivacy', 'ubo-privacy']);
const SCAM_LISTS = new Set(['ubo-badware']);

export interface BlockedPageProps {
  url: string;
  /** `list`: a filter list blocks the address as a page. `couldntStart`: the first engine never came. */
  reason: 'list' | 'couldntStart';
  /** The list that holds the rule, or null when Maglev can't tell. */
  list: string | null;
  onGoBack: () => void;
  onOpenAnyway: () => void;
  onTryAgain: () => void;
}

function hostOf(url: string): string {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url);
  return m ? m[1] : url;
}

/**
 * Shown in place of a page the lists block as a whole (a scam site, a tracking redirect), for link taps and typed
 * addresses: what was stopped (the address), why (the list, in one plain sentence), and two ways out. Go back is the
 * one lime button; Open anyway opens this address once and it is blocked again next time. Also the page "Blocking
 * couldn't start", which is never replaced by an unblocked page.
 */
export function BlockedPage({ url, reason, list, onGoBack, onOpenAnyway, onTryAgain }: BlockedPageProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const c = blockedPageCopy;
  const host = hostOf(url);

  if (reason === 'couldntStart') {
    return (
      <ScrollView style={s.root} contentContainerStyle={s.content}>
        <PixelIcon name="warning" size={48} color={colors.warning} />
        <Text style={s.title} accessibilityRole="header">
          {c.couldntStartTitle}
        </Text>
        <Text style={s.body}>{c.couldntStartBody}</Text>
        <View style={s.actions}>
          <Button label={c.tryAgain} icon="retry" fullWidth onPress={onTryAgain} />
          <Button label={c.goBack} variant="secondary" fullWidth onPress={onGoBack} />
        </View>
      </ScrollView>
    );
  }

  const name = list ? filterListName(list) : null;
  const tracker = list != null && TRACKER_LISTS.has(list);
  const body = !name
    ? c.unknownBody(host)
    : tracker
      ? c.trackerBody(host, name)
      : list != null && SCAM_LISTS.has(list)
        ? c.scamBody(host, name)
        : c.adBody(host, name);
  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <PixelIcon name="shield" size={48} color={colors.accent} />
      <Text style={s.title} accessibilityRole="header">
        {tracker ? c.linkTitle : c.siteTitle}
      </Text>
      <Text style={s.body}>{body}</Text>
      <View style={s.urlBox}>
        <Text style={s.url} selectable>
          {url}
        </Text>
      </View>
      <Text style={s.body}>{c.openOnce}</Text>
      <View style={s.actions}>
        <Button label={c.goBack} icon="back" fullWidth onPress={onGoBack} />
        <Button label={c.openAnyway} variant="secondary" fullWidth onPress={onOpenAnyway} />
      </View>
    </ScrollView>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { ...StyleSheet.absoluteFill, backgroundColor: c.bg },
    content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
    title: { ...type.heading, fontSize: type.size.xl, color: c.text },
    body: { ...type.body, fontSize: type.size.md, lineHeight: 21, color: c.textMuted },
    urlBox: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      backgroundColor: c.surface,
      padding: spacing.md,
    },
    url: { ...type.mono, fontSize: type.size.sm, color: c.text },
    actions: { gap: spacing.sm, marginTop: spacing.sm },
  });
