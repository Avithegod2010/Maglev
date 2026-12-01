import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import type { FilterErrorCode } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { listsCopy, notices } from '../../constants/copy';
import { Button, IconButton, ListRow } from '../../components/ui';
import { Card, InputSheet, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { useBrowserPrefs } from '../../utils/prefs/browser';
import { DEFAULT_FILTER_LISTS, customListId, newestUpdate, updateFiltersNow, useFilterStatus } from '../../utils/filters';
import { hostOf, isHttpsUrl } from '../../utils/browserUrl';

const listErrorText = (code: FilterErrorCode | string): string =>
  (notices.browser.listError as Record<string, string>)[code] ?? notices.browser.listError.OTHER;

function formatDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return new Date(ms).toDateString();
  }
}

/** The ad and tracker block list: what it holds, when it was updated, and where it comes from. */
export default function BrowserBlocklistSettings() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useMaglevEngine();
  const [prefs, setPrefs] = useBrowserPrefs();
  const filters = useFilterStatus();
  const unavailable = filters == null;
  const [updating, setUpdating] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const update = async () => {
    haptic('tap');
    setUpdating(true);
    const res = await updateFiltersNow();
    setUpdating(false);
    if (res.ok && (res.result.kind === 'upToDate' || res.result.kind === 'updated' || res.result.kind === 'stopped')) {
      haptic('done');
      showNotice({ message: res.result.kind === 'updated' ? notices.browser.listUpdated(String(filters?.lists.filter((l) => l.on).length ?? 0)) : listsCopy.browser.upToDate }, 3000);
    } else {
      haptic('fail');
      const code = res.ok ? (res.result.kind === 'refused' ? 'LIST_INVALID' : 'NETWORK') : res.code;
      showNotice({ message: listErrorText(code) });
    }
  };

  const reset = () => {
    haptic('tap');
    setPrefs({ filterLists: [...DEFAULT_FILTER_LISTS], customLists: [] });
    showNotice({ message: notices.browser.listReset }, 3000);
  };

  const listsOn = prefs.filterLists.length;
  const newest = newestUpdate(filters);
  const status = newest != null ? `Updated ${formatDate(newest)}` : '—';
  const source = `${listsOn} lists`;

  return (
    <SettingsPage title={browserSettingsCopy.sections.blocklists}>
      <Stack.Screen options={{ headerShown: false }} />

      <Section title={browserSettingsCopy.headers.blockList} caption={unavailable ? browserSettingsCopy.blocklists.unavailable : undefined}>
        <Card>
          <ListRow title="Domains" value={String(listsOn)} />
          <ListRow title="Status" value={status} />
          <ListRow title="Source" value={source} />
          <View style={s.actions}>
            <Button label="Update now" icon="download" loading={updating} disabled={unavailable || updating} onPress={() => void update()} />
          </View>
        </Card>
      </Section>

      <Section title={browserSettingsCopy.headers.listAddresses} caption={browserSettingsCopy.blocklists.addressesCaption}>
        <Card>
          {prefs.customLists.map((u) => (
            <View key={u} style={s.urlRow}>
              <Text style={s.url} numberOfLines={2}>
                {u}
              </Text>
              <IconButton
                icon="close"
                accessibilityLabel={`Remove ${hostOf(u)}`}
                onPress={() => {
                  haptic('tap');
                  setPrefs({ customLists: prefs.customLists.filter((x) => x !== u), filterLists: prefs.filterLists.filter((id) => id !== customListId(u)) });
                }}
              />
            </View>
          ))}
          <ListRow icon="plus" title="Add list address" onPress={() => setAddOpen(true)} />
          <ListRow icon="retry" title="Reset to built-in list" onPress={reset} />
        </Card>
      </Section>

      <InputSheet
        visible={addOpen}
        title="Add list address"
        subtitle="A link to a hosts file or a domain list."
        initial="https://"
        placeholder="https://"
        submitLabel="Add"
        validate={(raw) => (isHttpsUrl(raw) ? null : 'Use an address that starts with https.')}
        onClose={() => setAddOpen(false)}
        onSubmit={(raw) => {
          setAddOpen(false);
          if (!prefs.customLists.includes(raw)) setPrefs({ customLists: [...prefs.customLists, raw], filterLists: [...prefs.filterLists, customListId(raw)] });
          showNotice({ message: notices.browser.listAddressAdded }, 2500);
        }}
      />
    </SettingsPage>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    actions: { padding: spacing.lg, flexDirection: 'row' },
    urlRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.lg, paddingRight: spacing.xs, minHeight: 56 },
    url: { ...type.mono, flex: 1, fontSize: type.size.sm, color: c.text },
  });
