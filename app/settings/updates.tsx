import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import { getBlocklistInfo, maglevEngine, type BlocklistInfo } from 'maglev-engine';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { Button, Dialog, ExperimentalTag, ListRow, RadioCard, SectionHeader, Sheet, Toggle } from '../../components/ui';
import { Caption, Card, SettingsPage } from '../../components/settings/SettingsParts';
import { highlightCopy, listsCopy, updateCopy } from '../../constants/copy';
import { updateInfoOf, useHasUpdate } from '../../components/settings/updates/useHasUpdate';
import { androidName, isSigned, plainNotes } from '../../utils/update/check';
import { clockTime, dropsFind } from '../../utils/update/rules';
import { formatBytes } from '../../constants/format';
import type { UpdateState } from '../../utils/update/machine';
import {
  checkNow,
  checkUnsignedNow,
  dismissFailure,
  downloadNow,
  firstUpdateAsks,
  getBlockedBy,
  getFailure,
  getInstallStalled,
  getManagedBy,
  getManagedCheck,
  getUpdateState,
  installNow,
  isForeignBuild,
  openInstallPermission,
  recheckNow,
  RELEASES_PAGE_URL,
  skipThisVersion,
  syncUpdateSchedule,
  useCheckNote,
  recheckWifiWait,
  useRechecking,
  wifiOnlyIsOn,
} from '../../utils/update';
import { useUpdatePrefs } from '../../utils/prefs/update';
import { useListPrefs } from '../../utils/prefs/lists';
import { checkListsNow, setListsAutoCheck, useListsState } from '../../utils/lists';
import { getVideoSitesReport, type VideoSitesReport } from '../../utils/videoSitesStatus';
import { adListTimeCopy, videoSitesCopy } from '../../constants/selfUpdateCopy';
import { adBusy, sourcesBusy, type AdState, type SourcesState } from '../../utils/lists/machine';
import { relativeTime } from '../../utils/feeds';
import type { PixelIconName } from '../../components/PixelIcon';

const WHEN_FOUND = 'When an update is found';
const LISTS_CAPTION = 'Ad block list, search sources and trackers. Updated without an app update.';

const MODE_ICONS: Record<'ask' | 'download' | 'auto', PixelIconName> = { ask: 'bell', download: 'download', auto: 'retry' };

/** The result line under the "Search sources and trackers" row, or null before any check. */
function sourcesResult(st: SourcesState): string | null {
  switch (st.kind) {
    case 'checking':
    case 'verifying':
      return listsCopy.checking;
    case 'unchanged':
      return listsCopy.values.upToDate;
    case 'applied':
      return st.changed > 0 ? listsCopy.values.updatedSources(st.changed) : listsCopy.values.updated;
    case 'rejected':
      return listsCopy.hints.rejected;
    case 'failed':
      return st.why === 'blocked' ? listsCopy.hints.blocked : listsCopy.values.failed;
    default:
      return null;
  }
}

/** The result line under the "Ad block list" row, or null before any check or when the automatic check skipped it. */
function adResult(st: AdState): string | null {
  switch (st.kind) {
    case 'downloading':
      return listsCopy.checking;
    case 'notModified':
      return listsCopy.values.upToDate;
    case 'updated':
      return listsCopy.values.updated;
    case 'failed':
      return st.why === 'blocked' ? listsCopy.hints.blocked : st.why === 'invalid' ? listsCopy.hints.rejected : listsCopy.values.failed;
    default:
      return null;
  }
}

/** The Check row after a failed check: when GitHub said to wait, the time to try again; else the plain failure. */
function checkFailedText(): string {
  const f = getFailure();
  return f && f.code === 'RATE_LIMITED' ? updateCopy.check.busy(f.retryAt ? clockTime(f.retryAt) : null) : updateCopy.check.failed;
}

/** What went wrong, in plain English, from the engine code. */
function failureText(code: string): string {
  const n = updateCopy.notices;
  // Name the setting that holds the download, so people know what to change.
  if (code === 'BLOCKED') {
    const by = getBlockedBy();
    return by === 'wifiOnly' ? updateCopy.blockedBy.wifi : by === 'vpnOnly' ? updateCopy.blockedBy.vpn : n.blocked;
  }
  if (code === 'UPDATE_INVALID') return n.invalid;
  if (code === 'STORAGE_FULL') return n.storageFull;
  if (code === 'CANT_INSTALL_HERE') return n.cantInstallHere;
  if (code === 'UPDATE_PULLED' || code === 'UPDATE_SUPERSEDED') return n.notOffered;
  if (code === 'INSTALL_BLOCKED') return n.androidBlocked;
  if (code === 'CHECK_FIRST') {
    const at = getFailure()?.retryAt;
    return at ? n.checkFirstAt(clockTime(at)) : n.checkFirst;
  }
  return code === 'INSTALL_FAILED' || code === 'INSTALL_CANCELLED' ? n.installFailed : n.downloadFailed;
}

/** The library's version name already reads "yt-dlp 2026.11.23"; keep only the number so the copy says yt-dlp once. */
const bareVersion = (v: string | null | undefined): string | null => (v ? v.replace(/^yt-dlp\s+/i, '') : null);

/** Notice text for the video site reader's Check now button. A failure says which kind, from the updater's record. */
function readerNotice(status: string, rawVersion: string | null, report: VideoSitesReport | null): string {
  const version = bareVersion(rawVersion);
  const n = videoSitesCopy.notices;
  if (status === 'updated') return n.updated(version);
  if (status === 'current') return n.current(version);
  if (report?.result === 'rolledBack') return n.rolledBack;
  if (report?.result === 'blocked') return n.blocked;
  return n.failed;
}

/** The line under the reader row: why the last check didn't update, or that the built-in copy still runs. */
function readerResult(report: VideoSitesReport | null): string | null {
  if (!report) return null;
  const r = videoSitesCopy.results;
  if (report.result === 'rolledBack') return r.rolledBack;
  if (report.result === 'blocked') return r.blocked;
  if (report.result === 'failed') return r.failed(report.error);
  return report.builtIn ? videoSitesCopy.builtIn : null;
}

/** The updater's own report; where it isn't there (an older native build), the version and check time alone. */
async function readReport(): Promise<VideoSitesReport> {
  const full = await getVideoSitesReport();
  if (full) return full;
  const r = await maglevEngine.videoSitesStatus();
  return { version: r.version, lastCheckAt: r.lastCheckAt, result: null, error: null, builtIn: false };
}

const VIDEO_SITES_CAPTION = "The part that reads video links from YouTube, X, Instagram and more. Experimental: some sites may fail. It downloads yt-dlp's newest release from GitHub in the background.";

/** "Video sites": the reader behind video page links changes often, so the app keeps it current. */
function VideoSitesSection() {
  const { showNotice } = useMaglevEngine();
  const [prefs, setPrefs] = useUpdatePrefs();
  const [status, setStatus] = useState<VideoSitesReport | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let alive = true;
    void readReport().then((r) => {
      if (alive) setStatus(r);
    });
    return () => {
      alive = false;
    };
  }, []);
  const check = useCallback(async () => {
    setChecking(true);
    const res = await maglevEngine.videoSitesUpdate();
    const next = await readReport();
    setChecking(false);
    setStatus(next);
    showNotice({ message: readerNotice(res.ok ? res.status : 'failed', res.ok ? res.version : null, next) }, 3000);
  }, [showNotice]);
  const subtitle = status
    ? [videoSitesCopy.readerLine(bareVersion(status.version), status.lastCheckAt ? relativeTime(status.lastCheckAt) : null), readerResult(status)]
        .filter(Boolean)
        .join('\n')
    : ' ';
  return (
    <>
      <SectionHeader title="Video sites" trailing={<ExperimentalTag />} />
      <Caption>{VIDEO_SITES_CAPTION}</Caption>
      <Card>
        <ListRow
          title="Keep video sites working"
          subtitle="Update the reader once a day, in the background, on Wi-Fi."
          accessory={
            <Toggle
              value={prefs.videoSitesAuto}
              onValueChange={(videoSitesAuto) => setPrefs({ videoSitesAuto })}
              accessibilityLabel="Keep video sites working"
            />
          }
        />
        <ListRow
          title="Update on mobile data"
          subtitle="Also update when you are not on Wi-Fi."
          accessory={
            <Toggle
              value={prefs.videoSitesMobile}
              onValueChange={(videoSitesMobile) => setPrefs({ videoSitesMobile })}
              accessibilityLabel="Update on mobile data"
            />
          }
        />
        <ListRow
          title="Video site reader"
          subtitle={subtitle}
          accessory={
            <Button
              label={listsCopy.checkNow}
              variant="secondary"
              loading={checking}
              onPress={() => void check()}
              accessibilityLabel="Check now: Video site reader"
            />
          }
        />
      </Card>
    </>
  );
}

export default function UpdatesSettings() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [cardOpen, setCardOpen] = useState(false);
  // Back from Settings > Network with Wi-Fi only turned off: a download that waited on it starts.
  useFocusEffect(
    useCallback(() => {
      void recheckWifiWait();
    }, []),
  );
  const [unsignedAsk, setUnsignedAsk] = useState(false);
  const note = useCheckNote();
  const appVersion = Constants.expoConfig?.version ?? '—';
  const { update, managedCheck, info, newerManaged, hasUpdate } = useHasUpdate();
  const [prefs, setPrefs] = useUpdatePrefs();
  const managedBy = getManagedBy();
  // Signed with another key: no check, no modes, only the way to the release build. A debug build just says so.
  const foreign = !managedBy && (update.kind === 'foreignBuild' || isForeignBuild());
  const lists = useListsState();
  const [listPrefs] = useListPrefs();
  const [adInfo, setAdInfo] = useState<BlocklistInfo | null>(null);
  const listsChecking = sourcesBusy(lists) || adBusy(lists);

  // The ad list facts come from native; read them again after each check.
  useEffect(() => {
    let alive = true;
    void getBlocklistInfo().then((r) => {
      if (alive && r.ok) setAdInfo(r);
    });
    return () => {
      alive = false;
    };
  }, [lists.ad]);

  const adLine = adInfo
    ? adInfo.updatedAt != null
      ? listsCopy.adList.info(adInfo.domains.toLocaleString(), relativeTime(adInfo.updatedAt))
      : adInfo.source === 'downloaded'
        ? adListTimeCopy.unknown(adInfo.domains.toLocaleString())
        : listsCopy.adList.builtIn(adInfo.domains.toLocaleString())
    : null;
  const sourcesStamp = listPrefs.sourcesFile ? Date.parse(listPrefs.sourcesFile.generatedAt) || listPrefs.lastListCheckAt : null;
  const sourcesLine =
    listPrefs.appliedSerial > 0 && sourcesStamp ? listsCopy.sources.updated(relativeTime(sourcesStamp)) : listsCopy.sources.builtIn;
  const lines = (...parts: (string | null)[]) => parts.filter(Boolean).join('\n');

  const checking = update.kind === 'checking' || managedCheck.status === 'checking';

  const checkValue = checking
    ? updateCopy.check.checking
    : update.kind === 'upToDate' && note.reason === 'unverified'
      ? updateCopy.check.unverified
      : update.kind === 'upToDate' && note.reason === 'noKey'
        ? updateCopy.check.noKey
        : update.kind === 'upToDate' || managedCheck.status === 'upToDate'
          ? updateCopy.check.upToDate
          : update.kind === 'checkFailed' || managedCheck.status === 'failed'
            ? checkFailedText()
            : undefined;
  // The newest release needs a newer Android: say which version this phone stays on.
  const phoneApi = Platform.OS === 'android' && typeof Platform.Version === 'number' ? Platform.Version : null;
  const androidLine =
    note.newerAndroid && phoneApi !== null
      ? updateCopy.newerAndroid(note.newerAndroid.version, androidName(note.newerAndroid.minSdk), info?.version ?? appVersion, androidName(phoneApi))
      : undefined;

  const runUnsignedCheck = () => {
    setUnsignedAsk(false);
    void checkUnsignedNow().then((started) => {
      if (!started) return;
      const st = getUpdateState();
      if (updateInfoOf(st) && st.kind !== 'done') setCardOpen(true);
    });
  };

  // Only a check this tap started opens the card (a check that was already running, or an automatic one, doesn't).
  const runCheck = () => {
    void checkNow({ manual: true }).then((started) => {
      if (!started) return;
      const st = getUpdateState();
      if ((updateInfoOf(st) && st.kind !== 'done') || getManagedCheck().status === 'newer') setCardOpen(true);
    });
  };

  return (
    <SettingsPage title="Updates">
      <Stack.Screen options={{ headerShown: false }} />
      <SectionHeader title="App" />
      <Card>
        <ListRow
          title="App version"
          value={hasUpdate ? undefined : appVersion}
          accessory={
            hasUpdate ? (
              <View style={s.versionEnd}>
                <Text style={s.versionText}>{appVersion}</Text>
                <View style={s.badge} accessible accessibilityLabel={updateCopy.versionBadge}>
                  <Text style={s.badgeText}>{updateCopy.versionBadge}</Text>
                </View>
              </View>
            ) : undefined
          }
        />
        {foreign ? null : hasUpdate ? (
          <ListRow
            title={updateCopy.available((info?.version ?? newerManaged?.version) as string)}
            subtitle={managedBy ? updateCopy.managedBy(managedBy) : undefined}
            icon="download"
            onPress={() => (newerManaged ? void Linking.openURL(newerManaged.pageUrl) : setCardOpen(true))}
          />
        ) : (
          <ListRow
            title={updateCopy.check.title}
            subtitle={androidLine}
            icon="retry"
            value={checkValue}
            disabled={checking}
            onPress={runCheck}
          />
        )}
        {foreign || managedBy || hasUpdate ? null : (
          <ListRow
            title={updateCopy.unsigned.title}
            subtitle={updateCopy.unsigned.subtitle}
            disabled={checking}
            onPress={() => setUnsignedAsk(true)}
          />
        )}
        {managedBy ? (
          <ListRow title={updateCopy.updatesRow.title} subtitle={updateCopy.managedBy(managedBy)} />
        ) : foreign ? (
          <>
            <ListRow title={updateCopy.updatesRow.title} subtitle={__DEV__ ? updateCopy.foreign.devBuild : updateCopy.foreign.body} />
            {__DEV__ ? null : (
              <View style={s.block}>
                <Button label={updateCopy.foreign.button} variant="secondary" onPress={() => void Linking.openURL(RELEASES_PAGE_URL)} />
              </View>
            )}
          </>
        ) : (
          <>
            <View style={s.block} accessibilityRole="radiogroup" accessibilityLabel={updateCopy.updatesRow.title}>
              <Text style={s.label}>{WHEN_FOUND}</Text>
              {updateCopy.modes.map((m) => (
                <RadioCard
                  key={m.value}
                  title={m.title}
                  icon={MODE_ICONS[m.value]}
                  description={m.description}
                  selected={prefs.updateMode === m.value}
                  onPress={() => {
                    if (prefs.updateMode === m.value) return;
                    setPrefs({ updateMode: m.value });
                    void syncUpdateSchedule();
                  }}
                  accessibilityLabel={`${m.title}. ${m.description}`}
                />
              ))}
            </View>
            <ListRow
              title={updateCopy.updatesRow.autoCheck}
              subtitle={updateCopy.updatesRow.autoCheckHint}
              accessory={
                <Toggle
                  value={prefs.updateAutoCheck}
                  onValueChange={(updateAutoCheck) => {
                    setPrefs({ updateAutoCheck });
                    void syncUpdateSchedule();
                  }}
                  accessibilityLabel={updateCopy.updatesRow.autoCheck}
                />
              }
            />
          </>
        )}
        <ListRow
          title={highlightCopy.settingTitle}
          subtitle={highlightCopy.settingSubtitle}
          accessory={
            <Toggle
              value={prefs.showHighlights}
              onValueChange={(showHighlights) => setPrefs({ showHighlights })}
              accessibilityLabel={highlightCopy.settingTitle}
            />
          }
        />
      </Card>
      <SectionHeader title="Lists" />
      <Caption>{LISTS_CAPTION}</Caption>
      <Card>
        <ListRow
          title={listsCopy.autoUpdate}
          subtitle={listsCopy.hints.autoUpdateSubtitle}
          accessory={
            <Toggle
              value={listPrefs.listsAutoCheck}
              onValueChange={setListsAutoCheck}
              accessibilityLabel={listsCopy.autoUpdate}
            />
          }
        />
        <ListRow
          title={listsCopy.adList.title}
          subtitle={lines(adLine, adResult(lists.ad))}
          accessory={
            <Button
              label={listsCopy.checkNow}
              variant="secondary"
              loading={listsChecking}
              onPress={() => void checkListsNow()}
              accessibilityLabel={`${listsCopy.checkNow}: ${listsCopy.adList.title}`}
            />
          }
        />
        <ListRow
          title={listsCopy.sources.title}
          subtitle={lines(sourcesLine, sourcesResult(lists.sources))}
          accessory={
            <Button
              label={listsCopy.checkNow}
              variant="secondary"
              loading={listsChecking}
              onPress={() => void checkListsNow()}
              accessibilityLabel={`${listsCopy.checkNow}: ${listsCopy.sources.title}`}
            />
          }
        />
      </Card>
      <VideoSitesSection />
      <Sheet
        visible={cardOpen && info !== null}
        onClose={() => setCardOpen(false)}
        title={info ? updateCopy.card.title(info.version) : ''}
      >
        {info ? <UpdateCard state={update} notes={info.notes} onClose={() => setCardOpen(false)} /> : null}
      </Sheet>
      <Dialog
        visible={unsignedAsk}
        onClose={() => setUnsignedAsk(false)}
        title={updateCopy.unsigned.dialogTitle}
        actions={
          <>
            <Button label={updateCopy.unsigned.confirm} fullWidth onPress={runUnsignedCheck} />
            <Button label={updateCopy.unsigned.cancel} variant="secondary" fullWidth onPress={() => setUnsignedAsk(false)} />
          </>
        }
      >
        <Text style={s.dialogBody}>{updateCopy.unsigned.dialogBody}</Text>
      </Dialog>
    </SettingsPage>
  );
}

function UpdateCard({ state, notes, onClose }: { state: UpdateState; notes: string; onClose: () => void }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const text = plainNotes(notes);
  const c = updateCopy.card;
  const rechecking = useRechecking();
  const [recheckNote, setRecheckNote] = useState<string | null>(null);
  const router = useRouter();
  // The rule holding a download: a failure for VPN only, or the wait for Wi-Fi that Wi-Fi only put it in.
  const blockedBy =
    (state.kind === 'downloadFailed' && state.code === 'BLOCKED') || state.kind === 'waitingForWifi' ? getBlockedBy() : null;
  // From the setting as it is now: turned off, the wait is no longer about the rule.
  const waitingOnRule = state.kind === 'waitingForWifi' && blockedBy === 'wifiOnly' && wifiOnlyIsOn();
  // Reuses the settings-search focus param so the row that holds the download is scrolled to and highlighted.
  const openNetwork = () => {
    onClose();
    router.push({
      pathname: '/settings/network' as never,
      params: { focus: blockedBy === 'vpnOnly' ? 'network-vpn-only' : 'network-wifi-only' },
    });
  };

  const status = (() => {
    switch (state.kind) {
      case 'downloading': {
        const pct = state.total > 0 ? Math.min(100, Math.floor((state.bytes / state.total) * 100)) : null;
        return pct === null ? c.downloading : `${c.downloading} ${pct}%`;
      }
      case 'waitingForWifi':
        return waitingOnRule ? c.waitingForWifiRule : c.waitingForWifi;
      case 'installing':
        return c.installing;
      case 'needsUser':
        return c.confirm;
      case 'downloadFailed':
      case 'installFailed':
        return failureText(state.code);
      case 'needsPermission':
        return updateCopy.notices.needsPermission;
      case 'readyAsk':
        return getInstallStalled() ? updateCopy.notices.installDidntFinish : null;
      default:
        return null;
    }
  })();
  const failed = state.kind === 'downloadFailed' || state.kind === 'installFailed';
  const canInstall =
    state.kind === 'ready' || state.kind === 'readyAsk' || (state.kind === 'installFailed' && !dropsFind(state.code)) || state.kind === 'needsUser' || state.kind === 'needsPermission';
  // While Wi-Fi only holds the wait, Download would only wait again: the way out is the setting.
  const canDownload = (state.kind === 'available' || state.kind === 'waiting' || state.kind === 'waitingForWifi') && !waitingOnRule;
  const info = 'info' in state ? state.info : null;
  const signed = info ? isSigned(info) : false;
  // Something found without a signed manifest wrote nothing that sticks, so it has no Skip.
  const canSkip = (canDownload || canInstall) && signed;
  // A find nothing is happening to yet can be checked again: the same check the app runs once a day while it waits.
  const canRecheck = state.kind === 'available' || state.kind === 'waiting' || state.kind === 'waitingForWifi' || state.kind === 'readyAsk';
  const recheck = () => {
    setRecheckNote(null);
    void recheckNow().then((r) => {
      if (r === 'same') setRecheckNote(c.stillNewest);
      else if (r === 'failed') setRecheckNote(c.checkAgainFailed);
    });
  };
  // The size is on the button, so a download on mobile data starts only after a tap that showed it.
  const downloadLabel = info && info.size > 0 ? c.downloadSize(formatBytes(info.size)) : c.download;

  return (
    <View style={s.cardBody}>
      <Text style={s.label}>{c.whatsNew}</Text>
      <ScrollView style={s.notes} nestedScrollEnabled>
        <Text style={s.notesText}>{text || c.noNotes}</Text>
      </ScrollView>
      {status ? <Text style={[s.status, failed && { color: colors.danger }]}>{status}</Text> : null}
      {canInstall || state.kind === 'installing' ? <Caption>{updateCopy.notices.restartWarning}</Caption> : null}
      {canInstall && firstUpdateAsks() ? <Caption>{updateCopy.hints.firstUpdate}</Caption> : null}
      {info && !signed ? <Caption>{c.unsigned}</Caption> : null}
      {recheckNote && canRecheck ? <Caption>{recheckNote}</Caption> : null}
      <View style={s.actions}>
        {state.kind === 'needsPermission' ? (
          <Button label={c.allowInstalls} onPress={() => void openInstallPermission()} />
        ) : null}
        {canInstall ? <Button label={state.kind === 'installFailed' ? c.retry : c.install} onPress={() => void installNow()} /> : null}
        {canDownload ? <Button label={downloadLabel} onPress={() => void downloadNow()} /> : null}
        {blockedBy ? <Button label={c.openNetwork} variant="secondary" onPress={openNetwork} /> : null}
        {state.kind === 'downloadFailed' && !dropsFind(state.code) ? (
          <Button
            label={c.retry}
            onPress={() => {
              void downloadNow();
            }}
          />
        ) : null}
        <Button
          label={c.later}
          variant="ghost"
          onPress={() => {
            if (failed) dismissFailure();
            onClose();
          }}
        />
        {failed && dropsFind(state.code) ? (
          <Button
            label={c.checkAgain}
            variant="ghost"
            onPress={() => {
              dismissFailure();
              onClose();
              void checkNow({ manual: true });
            }}
          />
        ) : null}
        {canRecheck ? (
          <Button label={c.checkAgain} variant="ghost" loading={rechecking} disabled={rechecking} onPress={recheck} />
        ) : null}
        {canSkip ? (
          <Button
            label={c.skip}
            variant="ghost"
            onPress={() => {
              skipThisVersion();
              onClose();
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    block: { padding: spacing.lg, gap: spacing.sm },
    label: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    versionEnd: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    versionText: { ...type.body, fontSize: type.size.base, color: c.textMuted },
    badge: { backgroundColor: c.accent, borderRadius: radius.sm, paddingHorizontal: spacing.sm, paddingVertical: 2 },
    badgeText: { ...type.bodyStrong, fontSize: type.size.sm, color: c.onAccent },
    cardBody: { gap: spacing.md },
    notes: { maxHeight: 200 },
    notesText: { ...type.body, fontSize: type.size.base, color: c.textMuted },
    status: { ...type.body, fontSize: type.size.base, color: c.text },
    actions: { gap: spacing.sm },
    dialogBody: { ...type.body, color: c.textMuted },
  });
