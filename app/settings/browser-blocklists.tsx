import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import type { FilterListState, FilterUpdateResult } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { filterListName, filterListsCopy } from '../../constants/filterListsCopy';
import { notices } from '../../constants/copy';
import { Banner, Button, ListRow } from '../../components/ui';
import { Caption, Card, InputSheet, Section, SettingsPage } from '../../components/settings/SettingsParts';
import { FilterListRow, type FilterMetaPart } from '../../components/settings/FilterListRow';
import { useBrowserPrefs } from '../../utils/prefs/browser';
import { useListPrefs } from '../../utils/prefs/lists';
import { FILTER_LISTS, customListId, displayName, toggleFilterList, updateFiltersNow, useFilterStatus, useUboLists, type UboList } from '../../utils/filters';
import { relativeTime } from '../../utils/feeds';
import { isHttpsUrl } from '../../utils/browserUrl';

const c = filterListsCopy;

const listErrorText = (code: string): string =>
  (notices.browser.listError as Record<string, string>)[code] ?? notices.browser.listError.OTHER;

/** The row's last line: what is happening to the list, else when its text in use was updated. */
function metaOf(id: string, on: boolean, st: FilterListState | undefined): FilterMetaPart[] {
  if (st?.downloading) return [{ text: c.row.downloading, tone: 'download' }];
  if (st?.failed === 'waiting') return [{ text: c.row.waiting }];
  if (st?.failed === 'download') return [{ text: on ? c.row.couldntDownloadRetry : c.row.couldntDownload, tone: 'danger' }];
  if (st?.failed === 'refused') return [{ text: on ? c.row.unusableRetry : c.row.unusable, tone: 'danger' }];
  const parts: FilterMetaPart[] = [];
  if (st?.updatedAt != null) parts.push({ text: c.row.updated(relativeTime(st.updatedAt)) });
  if (st?.failed === 'update') parts.push({ text: c.row.couldntUpdate, tone: 'danger' });
  if (st?.rules != null && st.onPhone) parts.unshift({ text: c.row.rules(st.rules) });
  if (!parts.length && id === 'stevenblack' && !st?.onPhone && !on) parts.push({ text: c.notOnPhone });
  return parts;
}

/**
 * Settings › Browser › Blocking › Filter lists. A switch rebuilds the engine from the texts on the phone at once, with no
 * download; while it runs, the line under the title says so and a page opened meanwhile waits. Update now checks every
 * list that is on; "Updated" moves only for a list whose new text went live.
 */
export default function FilterListsSettings() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useMaglevEngine();
  const [prefs, setPrefs] = useBrowserPrefs();
  const [listPrefs] = useListPrefs();
  const status = useFilterStatus();
  const [running, setRunning] = useState(false);
  // Update now's own result line: not stored, and not a time.
  const [result, setResult] = useState<FilterUpdateResult | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [regionsOpen, setRegionsOpen] = useState(false);
  const catalog = useUboLists();
  // uBlock Origin's own group sits with Maglev's lists; the rest follow in its order.
  const groupLists = (g: UboList['group']) => catalog.filter((l) => l.group === g);
  const regions = groupLists('regions');

  const states = useMemo(() => new Map((status?.lists ?? []).map((l) => [l.id, l])), [status]);
  const isOn = (id: string) => prefs.filterLists.includes(id);
  const onCount = prefs.filterLists.length;
  const catalogRow = (l: UboList) => {
    const { name, codes } = displayName(l.title);
    return (
      <FilterListRow
        key={l.id}
        name={name}
        line={codes.length ? c.regions.codes(codes) : undefined}
        meta={metaOf(l.id, isOn(l.id), states.get(l.id))}
        on={isOn(l.id)}
        onToggle={(on) => toggle(l.id, on)}
      />
    );
  };

  // A change native couldn't apply: the switch already moved back; say which list.
  const seenRevert = useRef(status?.revertCount ?? 0);
  useEffect(() => {
    if (!status) return;
    if (status.revertCount > seenRevert.current && status.reverted?.length) {
      const names = status.reverted.map((id) => filterListName(id, states.get(id)?.url)).join(', ');
      showNotice({ message: c.couldntApply(names) }, 5000);
    }
    seenRevert.current = status.revertCount;
  }, [status, states, showNotice]);

  const toggle = (id: string, on: boolean) => {
    haptic('select');
    setResult(null);
    toggleFilterList(id, on);
  };

  const update = async () => {
    haptic('tap');
    setResult(null);
    setRunning(true);
    const res = await updateFiltersNow();
    setRunning(false);
    if (!res.ok) {
      haptic('fail');
      showNotice({ message: listErrorText(res.code) });
      return;
    }
    if (res.result.kind === 'failed' || res.result.kind === 'refused') haptic('fail');
    else haptic('done');
    setResult(res.result);
  };

  const applying = status?.state === 'applying';
  const updating = running || status?.state === 'updating';
  const head = !status
    ? { bold: null, rest: c.status.starting }
    : applying
      ? { bold: c.status.applying, rest: c.status.applyingBody }
      : updating
        ? { bold: c.status.updating(onCount), rest: c.status.updatingBody }
        : { bold: null, rest: c.status.ready(onCount, listPrefs.listsAutoCheck) };

  const nameOf = (id: string) => filterListName(id, states.get(id)?.url);
  const resultLine =
    result?.kind === 'upToDate' ? c.upToDate : result?.kind === 'refused' ? c.refused(result.lists.map(nameOf).join(', ')) : null;

  return (
    <SettingsPage title={browserSettingsCopy.sections.blocklists}>
      <Stack.Screen options={{ headerShown: false }} />

      <Text style={s.statusLine}>
        {head.bold ? <Text style={s.statusBold}>{`${head.bold}\n`}</Text> : null}
        {head.rest}
      </Text>

      {result?.kind === 'failed' ? (
        <Banner
          tone="danger"
          title={c.failedTitle(result.lists.length)}
          body={result.hosts.length ? c.failedBody(result.hosts.join(', ')) : c.failedBodyNoHost}
          actionLabel={c.tryAgain}
          onAction={() => void update()}
        />
      ) : null}

      <Section title={c.groups.builtIn}>
        <Card>
          {FILTER_LISTS.map((l) => (
            <FilterListRow
              key={l.id}
              name={c.lists[l.id].name}
              line={c.lists[l.id].line}
              meta={metaOf(l.id, isOn(l.id), states.get(l.id))}
              on={isOn(l.id)}
              onToggle={(on) => toggle(l.id, on)}
            />
          ))}
          {groupLists('default').map(catalogRow)}
          {prefs.customLists.map((url) => {
            const id = customListId(url);
            const name = filterListName(id, url);
            return (
              <FilterListRow
                key={id}
                name={name}
                line={c.customLine}
                meta={metaOf(id, isOn(id), states.get(id))}
                on={isOn(id)}
                onToggle={(on) => toggle(id, on)}
                removeLabel={c.remove(name)}
                onRemove={() => {
                  haptic('tap');
                  setPrefs((p) => ({ customLists: p.customLists.filter((x) => x !== url), filterLists: p.filterLists.filter((x) => x !== id) }));
                }}
              />
            );
          })}
          <ListRow icon="plus" title={c.addList} onPress={() => setAddOpen(true)} />
        </Card>
      </Section>

      {(['ads', 'privacy', 'malware', 'annoyances', 'multipurpose'] as const).map((g) => {
        const rows = groupLists(g);
        return rows.length ? (
          <Section key={g} title={c.groups[g]}>
            <Card>{rows.map(catalogRow)}</Card>
          </Section>
        ) : null;
      })}

      {regions.length ? (
        <Section title={c.groups.regions}>
          <Card>
            <ListRow
              title={c.regions.count(regions.length)}
              subtitle={regions.some((l) => isOn(l.id)) ? c.regions.on(regions.filter((l) => isOn(l.id)).length) : undefined}
              value={regionsOpen ? c.regions.hide : c.regions.show}
              onPress={() => {
                haptic('select');
                setRegionsOpen((o) => !o);
              }}
              accessibilityHint={regionsOpen ? undefined : 'Shows the lists for languages and countries'}
            />
            {regionsOpen ? regions.map(catalogRow) : null}
          </Card>
        </Section>
      ) : null}

      <View style={s.footer}>
        {resultLine ? <Text style={s.result}>{resultLine}</Text> : null}
        <Button
          label={updating ? c.updating : c.updateNow}
          icon="download"
          variant="secondary"
          fullWidth
          loading={updating}
          disabled={!status || updating || applying}
          onPress={() => void update()}
        />
        {status?.lists.some((l) => l.on && l.failed === 'waiting') ? <Caption>{c.updateNowHint}</Caption> : null}
        <Caption>{c.credit}</Caption>
        <Caption>{c.downloadedNote}</Caption>
      </View>

      <InputSheet
        visible={addOpen}
        title={c.addList}
        subtitle={c.addListSubtitle}
        initial="https://"
        placeholder="https://"
        submitLabel={c.addListSubmit}
        validate={(raw) => (isHttpsUrl(raw) ? null : c.addListInvalid)}
        onClose={() => setAddOpen(false)}
        onSubmit={(raw) => {
          setAddOpen(false);
          const id = customListId(raw);
          setPrefs((p) => ({
            customLists: p.customLists.includes(raw) ? p.customLists : [...p.customLists, raw],
            filterLists: p.filterLists.includes(id) ? p.filterLists : [...p.filterLists, id],
          }));
          showNotice({ message: notices.browser.listAddressAdded }, 2500);
        }}
      />
    </SettingsPage>
  );
}

const makeStyles = (col: ThemeColors) =>
  StyleSheet.create({
    statusLine: { ...type.body, fontSize: type.size.sm, lineHeight: 18, color: col.textMuted },
    statusBold: { ...type.body, fontSize: type.size.sm, color: col.text },
    footer: { gap: spacing.sm },
    result: { ...type.body, fontSize: type.size.sm, color: col.textMuted },
  });
