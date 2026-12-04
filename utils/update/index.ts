/**
 * In-app updates, wiring. The pure parts live in check.ts, machine.ts and
 * rules.ts. This file owns the one store the About screen reads, and the triggers: the app becoming active,
 * telemetry (safe-to-install), network changes, and the native download and install events.
 *
 * A background job (UpdateCheckWorker.kt) checks once a day while Maglev is closed. This file tells it the settings
 * (`configureUpdates`) and picks up what it found when Maglev opens (`takeBackgroundUpdate`). Both download through
 * the same native call, which lets only one of them write the file.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import Constants from 'expo-constants';
import { maglevEngine, settingsStore } from 'maglev-engine';
import type { ManagedBy, UpdateResultEvent } from 'maglev-engine';
import { baseCodeOf, checkForUpdate, isNewerFind, isSigned, skipKey, type UpdateInfo } from './check.ts';
import { autoCheckDue, initialState, reduce, type UpdateEvent, type UpdateState } from './machine.ts';
import {
  autoDownloadAllowed,
  blockedDownloadOutcome,
  blockReason,
  dropsFind,
  addRefused,
  INSTALL_WAIT_MS,
  installStalled,
  isRefused,
  isUploading,
  networkAllows,
  RECHECK_ON,
  safeToInstall,
  type UpdateNet,
} from './rules.ts';
import { auditArgs, type UpdateTrigger } from './audit.ts';
import { getUpdatePrefs, updateUpdatePrefs } from '../prefs/update.ts';
import { startListUpdates } from '../lists/index.ts';

let state: UpdateState = initialState;
const listeners = new Set<() => void>();
let managedBy: ManagedBy | null = null;
let installedVersionCode: number | null = null;
let installer: string | null = null;
let started = false;
let lastUploadAt: number | null = null;
let telemetry: { torrents: { state: string; upBps?: number }[]; downloads: { state: string }[] } = { torrents: [], downloads: [] };
let signer: 'release' | 'foreign' | 'unknown' = 'unknown';
let wifiSub: (() => void) | null = null;
let playerOpen = false;

/** The in-app player screen is open: an automatic install waits. */
export function setPlayerOpen(open: boolean): void {
  playerOpen = open;
}

/** Where a copy that can't update itself gets the release build. */
export const RELEASES_PAGE_URL = 'https://github.com/Kaos599/Maglev/releases/latest';

/**
 * What the last check said besides its find: why it offered nothing (`unverified`: the newest release's signed
 * information didn't check out; `noKey`: this build pins no update key), and the newest release this phone's Android
 * is too old for. Shown on the Updates screen.
 */
export type CheckNote = {
  reason: 'found' | 'none' | 'unverified' | 'noKey' | null;
  newerAndroid: { version: string; minSdk: number } | null;
};
let checkNote: CheckNote = { reason: null, newerAndroid: null };
export function getCheckNote(): CheckNote {
  return checkNote;
}
export function useCheckNote(): CheckNote {
  return useSyncExternalStore(subscribe, getCheckNote, getCheckNote);
}

/** A manual check while another app owns updates can still say a newer version exists. */
export type ManagedCheck = { status: 'idle' | 'checking' | 'upToDate' | 'failed' } | { status: 'newer'; info: UpdateInfo };
let managedCheck: ManagedCheck = { status: 'idle' };

function emit() {
  listeners.forEach((l) => l());
}
/**
 * Which network rule refused the last download, kept beside the state because the machine's failure carries only a code.
 * The card reads it while the failure, or a wait for Wi-Fi, shows; the next download attempt overwrites it.
 */
let blockedBy: 'wifiOnly' | 'vpnOnly' | null = null;
export const getBlockedBy = () => blockedBy;
/** The Wi-Fi only setting right now, so the card never shows a rule the user has since turned off. */
export const wifiOnlyIsOn = (): boolean => rules().wifiOnly;
/** The card's way to re-read the network when its screen comes back into view. */
export const recheckWifiWait = (): Promise<void> => pollWifi();
/** Why the last check or install couldn't finish, with GitHub's retry time when it gave one. */
let failure: { code: string; retryAt: number | null } | null = null;
export const getFailure = () => failure;
/** Which check turned the last downloaded or installed file away, as the engine named it; null when none did. */
let refusalReason: string | null = null;
export const getRefusalReason = () => refusalReason;
/** The release whose install never finished: its card says so, and an automatic install doesn't loop on it. */
let stalledSha: string | null = null;
export const getInstallStalled = (): boolean => stalledSha !== null;
let installingSince: number | null = null;
/** An install call is on its way to Android; its session doesn't exist yet, so resume must not call it stalled. */
let installCalling = false;
/** Android's session id for the install this app started; events about any other session are old news. */
let installSession: number | null = null;
/**
 * While Installing, the same reconcile as a resume runs every couple of minutes. An answer Android sends for a session
 * Maglev no longer has a record of (a background check dropped a pulled release, say) is ignored natively, and with
 * Maglev in front no resume comes, so without this the card could wait for ever.
 */
let installWatch: ReturnType<typeof setTimeout> | null = null;
function armInstallWatch(): void {
  if (installWatch) clearTimeout(installWatch);
  installWatch = setTimeout(() => {
    installWatch = null;
    if (state.kind !== 'installing') return;
    void reconcileInstall().finally(() => {
      if (state.kind === 'installing') armInstallWatch();
    });
  }, INSTALL_WAIT_MS);
}
function stopInstallWatch(): void {
  if (installWatch) clearTimeout(installWatch);
  installWatch = null;
}

/** One line of the audit trail (the last 40 updater events, in the exported debug log). Never throws. */
function audit(trigger: UpdateTrigger, event: string, from: string, to: string, code: string | null = null): void {
  try {
    void maglevEngine.recordUpdateEvent(...auditArgs(trigger, event, from, to, code)).catch(() => {});
  } catch {
    // The trail is for reports; it never gets in the way.
  }
}

function codeOf(e: UpdateEvent): string | null {
  if ('code' in e) return e.code;
  if (e.type === 'installStatus') return e.status;
  if (e.type === 'checked') return e.info ? 'found' : 'none';
  return null;
}

function dispatch(e: UpdateEvent, trigger: UpdateTrigger = 'auto'): UpdateState {
  const before = state;
  const next = reduce(state, e);
  if (next !== state) {
    state = next;
    if (next.kind !== 'waitingForWifi' && next.kind !== 'downloadFailed') blockedBy = null;
    if (next.kind !== 'readyAsk' && next.kind !== 'ready' && next.kind !== 'installing') stalledSha = null;
    if (next.kind === 'installing' && before.kind !== 'installing') {
      installingSince = Date.now();
      armInstallWatch();
    } else if (next.kind !== 'installing') {
      installingSince = null;
      stopInstallWatch();
    }
    if (next.kind !== 'installing' && next.kind !== 'needsUser' && next.kind !== 'needsPermission') installSession = null;
    // Progress ticks four times a second; the rest is what a report needs.
    if (e.type !== 'progress') audit(trigger, e.type, before.kind, next.kind, codeOf(e));
    emit();
  }
  return state;
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function getUpdateState(): UpdateState {
  return state;
}
export function getManagedCheck(): ManagedCheck {
  return managedCheck;
}
/** True when something other than Maglev installed it, so the first update needs a tap. */
export function firstUpdateAsks(): boolean {
  return installer !== 'com.maglev';
}
export function getManagedBy(): ManagedBy | null {
  return managedBy;
}
/** This copy is signed with another key than the releases, so it can't update itself. */
export function isForeignBuild(): boolean {
  return signer === 'foreign';
}
export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribe, getUpdateState, getUpdateState);
}
export function useManagedCheck(): ManagedCheck {
  return useSyncExternalStore(subscribe, getManagedCheck, getManagedCheck);
}

const installedVersion = () => Constants.expoConfig?.version ?? '0.0';
const rules = () => {
  const n = settingsStore.getSettings().network;
  return { wifiOnly: n.wifiOnly, vpnOnly: n.vpnOnly };
};

async function readNet(): Promise<UpdateNet | null> {
  try {
    const r = await maglevEngine.getUpdateNetwork();
    return r.ok ? { connected: r.connected, metered: r.metered, vpn: r.vpn } : null;
  } catch {
    return null;
  }
}

/** Posts a notice once per kind and version (`notifiedVersion`), so a restored update doesn't post again. */
function notify(kind: 'available' | 'ready', version: string, file?: { path: string; sha256: string }) {
  const key = `${kind}:${version}`;
  if (getUpdatePrefs().notifiedVersion === key) return;
  updateUpdatePrefs({ notifiedVersion: key });
  void maglevEngine.postUpdateNotice(kind, version, file?.path ?? null, file?.sha256 ?? null).catch(() => {});
}

/** Reads who installed Maglev. Called once at start. */
async function loadSource(): Promise<void> {
  try {
    const src = await maglevEngine.getInstallSource();
    installer = src.installer;
    installedVersionCode = typeof src.versionCode === 'number' ? src.versionCode : null;
    managedBy = src.managedBy;
    signer = src.signer ?? 'unknown';
    if (managedBy) dispatch({ type: 'managed', by: managedBy });
    else if (signer === 'foreign') dispatch({ type: 'foreign' });
  } catch {
    // Unknown: treated as self-updatable, and the native calls refuse with MANAGED if not.
  }
}

/**
 * Check for an update. `manual` is the About button: it ignores the 24 h gate, the skipped version and the
 * network rules, and always lands on a result the About screen can show.
 */
export function checkNow(opts: { manual: boolean }): Promise<boolean> {
  return singleFlight(opts.manual ? 'manual' : 'auto', () => runCheckNow(opts));
}

type FlightKey = 'auto' | 'manual' | 'unsigned' | 'recheck:auto' | 'recheck:manual';
let inFlight: { key: FlightKey; p: Promise<unknown> } | null = null;
/**
 * One check at a time. A call of the same kind joins the one running, and so does an automatic check that finds a
 * manual one running. Any other kind waits for it to end and then runs its own: a manual tap must not be answered by
 * an automatic check's rules, nor an unsigned request by a signed one.
 */
async function singleFlight<T>(key: FlightKey, run: () => Promise<T>): Promise<T> {
  for (;;) {
    const cur = inFlight;
    if (!cur) break;
    if (cur.key === key || (key === 'auto' && cur.key === 'manual')) return cur.p as Promise<T>;
    await cur.p.catch(() => {});
  }
  const p = run().finally(() => {
    if (inFlight?.p === p) inFlight = null;
  });
  inFlight = { key, p };
  return p;
}

/** Which source answered the last check: `github` can't see a patch release published without the latest mark. */
let checkSource: 'api' | 'github' = 'api';

/**
 * A check got an answer. Only an answer the API gave, or a find, spends the day: github.com's manifest saying "nothing
 * new" may simply not see a patch release, so that one is tried again in an hour like a failure.
 */
function noteCheckDone(found: boolean): void {
  if (checkSource === 'github' && !found) noteCheckFailed();
  else updateUpdatePrefs({ lastCheckAt: Date.now() });
}

/** A failed check keeps the day's gate open and notes the time: the next automatic try is an hour away. */
function noteCheckFailed(): void {
  updateUpdatePrefs({ lastCheckFailedAt: Date.now() });
}

async function runCheckNow(opts: { manual: boolean }): Promise<boolean> {
  const t: UpdateTrigger = opts.manual ? 'tap' : 'auto';
  if (managedBy) {
    if (!opts.manual) return false;
    managedCheck = { status: 'checking' };
    emit();
    try {
      const info = await runCheck(t);
      managedCheck = info ? { status: 'newer', info } : { status: 'upToDate' };
      noteCheckDone(!!info);
    } catch {
      managedCheck = { status: 'failed' };
      noteCheckFailed();
    }
    emit();
    return true;
  }
  if (dispatch({ type: 'check' }, t).kind !== 'checking') return false;
  try {
    const info = await runCheck(t);
    // Only a check that got an answer counts for the 24 h gate.
    noteCheckDone(!!info);
    const before = state;
    const after = dispatch({ type: 'checked', info, skippedVersion: getUpdatePrefs().skippedVersion, manual: opts.manual }, t);
    if (after !== before) {
      // Keep what was found, so a restart re-routes it.
      updateUpdatePrefs({ available: after.kind === 'available' ? after.info : null });
      // Route only what this run found: another flow may have moved the state meanwhile.
      if (!opts.manual && after.kind === 'available') await routeFound(t);
    }
  } catch {
    noteCheckFailed();
    dispatch({ type: 'checkFailed' }, t);
  }
  return true;
}

/**
 * Settings > Updates > "Check for updates another way", after its warning. Reads tags and GitHub's own
 * digests; every APK check still runs before an install. What it finds is shown, never kept for a restart, never
 * installed on its own and can't be skipped: nothing it reads sticks.
 */
export function checkUnsignedNow(): Promise<boolean> {
  if (managedBy || signer === 'foreign') return Promise.resolve(false);
  return singleFlight('unsigned', async () => {
    if (dispatch({ type: 'check' }, 'tap').kind !== 'checking') return false;
    const res = await maglevEngine.checkUpdateUnsigned(installedVersion()).catch(() => null);
    if (!res || !res.ok) {
      failure = res && !res.ok ? { code: res.code, retryAt: res.retryAt ?? null } : { code: 'NETWORK', retryAt: null };
      dispatch({ type: 'checkFailed' }, 'tap');
      return true;
    }
    failure = null;
    checkNote = { reason: res.reason, newerAndroid: null };
    dispatch({ type: 'checked', info: res.info, skippedVersion: null, manual: true }, 'tap');
    return true;
  });
}

type FetchImpl = Parameters<typeof checkForUpdate>[0];

/**
 * GitHub's list through the native call, which keeps the ETag and GitHub's rate-limit wait for the app and the
 * background job alike. Without the native module (dev, web), a plain fetch.
 */
const releasesFetch: FetchImpl = async (url, init) => {
  const res = await maglevEngine.fetchReleases(installedVersion()).catch(() => null);
  if (res && res.ok) {
    return { ok: true, status: 200, json: async () => JSON.parse(res.body) as unknown };
  }
  if (res && res.code !== 'UNSUPPORTED' && res.code !== 'ENGINE_UNAVAILABLE') {
    return { ok: false, status: res.code === 'RATE_LIMITED' ? 429 : 0, json: async () => null };
  }
  return fetch(url, init) as unknown as ReturnType<FetchImpl>;
};

/**
 * The native picker (signed manifests; 1.1.2's list reader only if it crashes). Only where there is no native module
 * at all (dev, web) does the app read the list itself. A failed native check throws: it never falls back to an
 * unsigned read on its own.
 */
async function runCheck(t: UpdateTrigger = 'auto'): Promise<UpdateInfo | null> {
  if (installedVersionCode === null) await loadSource();
  const res = await maglevEngine.checkUpdate(installedVersion());
  if (res.ok) {
    failure = null;
    checkSource = res.source === 'github' ? 'github' : 'api';
    audit(t, 'checkResult', state.kind, state.kind, res.source === 'github' ? `${res.reason}+github` : res.reason);
    checkNote = { reason: res.reason, newerAndroid: res.newerAndroid };
    dropPulled(res.pulled);
    emit();
    return res.info;
  }
  if (res.code !== 'UNSUPPORTED' && res.code !== 'ENGINE_UNAVAILABLE') {
    failure = { code: res.code, retryAt: res.retryAt ?? null };
    audit(t, 'checkResult', state.kind, state.kind, res.code);
    throw new Error(res.code);
  }
  checkSource = 'api';
  return checkForUpdate(releasesFetch, { version: installedVersion(), versionCode: installedVersionCode ?? -1 });
}

/** A saved find or file whose release is now known to be pulled is forgotten and its file deleted. */
function dropPulled(pulled: readonly number[]): void {
  if (pulled.length === 0) return;
  const gone = (info: UpdateInfo | null | undefined) => {
    const base = info ? baseCodeOf(info) : null;
    return base !== null && pulled.includes(base);
  };
  const p = getUpdatePrefs();
  if (gone(p.pending?.info) || gone(p.available)) {
    updateUpdatePrefs({ pending: gone(p.pending?.info) ? null : p.pending, available: gone(p.available) ? null : p.available });
    // Their Install or Download would only be refused now.
    void maglevEngine.clearUpdateNotice('available').catch(() => {});
    void maglevEngine.clearUpdateNotice('ready').catch(() => {});
    const keep = getUpdatePrefs();
    void maglevEngine.cleanupUpdates(keep.pending?.path ?? null, (keep.pending?.info ?? keep.available)?.sha256 ?? null).catch(() => {});
  }
}

/** After an automatic check found a version: route it by mode and network. */
async function routeFound(t: UpdateTrigger = 'auto'): Promise<void> {
  if (state.kind !== 'available') return;
  const prefs = getUpdatePrefs();
  // A file that just failed its checks isn't fetched again by itself; the card still offers it on a tap.
  if (isRefused(getUpdatePrefs().refused, state.info.sha256, Date.now())) return;
  const net = await readNet();
  const unmetered = autoDownloadAllowed(net, rules());
  const next = dispatch({ type: 'route', mode: prefs.updateMode, unmetered }, t);
  if (next.kind === 'waiting') notify('available', next.info.version);
  if (next.kind === 'downloading') void runDownload(next.info, t);
  if (next.kind === 'waitingForWifi') startWifiWatch();
}

/**
 * Waits for Wi-Fi on Android's network change event while Maglev runs, and asks the background job for one run on the
 * next unmetered network in case Maglev is closed by then.
 */
function startWifiWatch() {
  void syncUpdateSchedule();
  if (wifiSub) return;
  wifiSub = maglevEngine.onNetworkChanged((e) => {
    if (e.connected && !e.metered) void pollWifi();
  });
}
function stopWifiWatch() {
  if (!wifiSub) return;
  wifiSub();
  wifiSub = null;
  void syncUpdateSchedule();
}
async function pollWifi(): Promise<void> {
  if (state.kind !== 'waitingForWifi') return stopWifiWatch();
  const net = await readNet();
  // Wi-Fi only was the reason for the wait: once it is off (or the link is Wi-Fi), the tapped download goes ahead.
  const ruleCleared = blockedBy === 'wifiOnly' && !rules().wifiOnly && networkAllows(net, rules());
  if (ruleCleared || autoDownloadAllowed(net, rules())) {
    const next = dispatch({ type: 'wifi' });
    if (next.kind === 'downloading') void runDownload(next.info);
    stopWifiWatch();
  }
}

/** The user tapped Download. */
export async function downloadNow(): Promise<void> {
  const next = dispatch({ type: 'download' }, 'tap');
  if (next.kind !== 'downloading') return;
  // The network rules cover a download the user started too.
  const net = await readNet();
  blockedBy = null;
  if (!networkAllows(net, rules())) {
    const why = blockReason(net, rules());
    // Wi-Fi only on mobile data is a wait, not a failure: the download starts by itself when Wi-Fi comes back, the
    // same state the automatic path uses. Anything else (VPN only, offline) stays a failure with its message.
    if (blockedDownloadOutcome(why) === 'waitForWifi') {
      blockedBy = why;
      dispatch({ type: 'holdForWifi' }, 'tap');
      startWifiWatch();
      return;
    }
    blockedBy = why;
    dispatch({ type: 'downloadFailed', code: 'BLOCKED' }, 'tap');
    return;
  }
  await runDownload(next.info, 'tap');
}

/**
 * Tells the background job what to follow: the settings it can't read itself, and whether the app waits for Wi-Fi.
 * Called at start, when the settings change, when Maglev leaves the screen, and on entering or leaving Waiting for Wi-Fi.
 */
export async function syncUpdateSchedule(): Promise<void> {
  if (managedBy || signer === 'foreign') return;
  const p = getUpdatePrefs();
  const r = rules();
  await maglevEngine
    .configureUpdates(
      { autoCheck: p.updateAutoCheck, mode: p.updateMode, skippedVersion: p.skippedVersion, wifiOnly: r.wifiOnly, vpnOnly: r.vpnOnly },
      state.kind === 'waitingForWifi',
    )
    .catch(() => {});
}

/** A file that failed its checks is skipped by the automatic path for a day. */
function refuse(sha256: string): void {
  updateUpdatePrefs({ refused: addRefused(getUpdatePrefs().refused, sha256, Date.now()) });
}

async function runDownload(info: UpdateInfo, t: UpdateTrigger = 'auto'): Promise<void> {
  const res = await maglevEngine.downloadUpdate(info.apkUrl, info.sha256, info.size, rules().vpnOnly).catch(
    () => ({ ok: false as const, code: 'NETWORK', message: '' }),
  );
  if (state.kind !== 'downloading') return;
  if (!res.ok) {
    // Kotlin refuses only for the VPN-only rule, which JS passed it.
    if (res.code === 'BLOCKED') blockedBy = 'vpnOnly';
    const gone = dropsFind(res.code);
    if (gone) updateUpdatePrefs({ pending: null, available: null });
    if (res.code === 'UPDATE_INVALID') refuse(info.sha256);
    refusalReason = (res as { reason?: string }).reason ?? null;
    dispatch({ type: 'downloadFailed', code: res.code }, t);
    // The find is gone (can't install here, pulled, superseded): pick again at once, and the card offers no retry.
    // Not for UPDATE_INVALID: the same file would come back and fail again, so its failure stays on the card.
    if (RECHECK_ON.includes(res.code)) void checkNow({ manual: false });
    return;
  }
  // A manual unsigned find is never kept for a restart: it was shown once, for this session. A signed find and the
  // crash backup's are kept; either way the install checks the release again first, and the backup's never installs
  // without a tap.
  if (isSigned(info) || info.mode === 'backup') updateUpdatePrefs({ pending: { info, path: res.path } });
  dispatch({ type: 'downloaded', path: res.path }, t);
  await routeReady(t);
}

/** Ready -> Installing (auto, safe) or ReadyAsk. */
async function routeReady(t: UpdateTrigger = 'auto'): Promise<void> {
  if (state.kind !== 'ready' && state.kind !== 'readyAsk') return;
  // An install that never finished waits for a tap; trying again by itself would loop.
  if (stalledSha !== null && stalledSha === state.info.sha256) return;
  // Only a release found through a verified manifest installs without a tap.
  const mode = getUpdatePrefs().updateMode === 'auto' && !isSigned(state.info) ? 'download' : getUpdatePrefs().updateMode;
  const safe = safeToInstall({ now: Date.now(), lastUploadAt, playerOpen, ...telemetry });
  const next = dispatch({ type: 'readyRoute', mode, safe }, t);
  if (next.kind === 'installing') {
    await sendInstall(next.path, true, next.info.sha256, t);
  } else if (next.kind === 'readyAsk') {
    // Also after a restore: notify() skips a version that was already posted.
    notify('ready', next.info.version, { path: next.path, sha256: next.info.sha256 });
  }
}

/** The user tapped Install. */
export async function installNow(): Promise<void> {
  stalledSha = null;
  const next = dispatch({ type: 'install' }, 'tap');
  if (next.kind === 'installing') await sendInstall(next.path, false, next.info.sha256, 'tap');
}

/**
 * The release hash is the state's own: it is the find whose file is at `path`. A saved `pending` from an earlier
 * download (a manual unsigned find is never saved) must not pair its hash with another file.
 */
async function sendInstall(path: string, silent: boolean, stateSha: string, t: UpdateTrigger = silent ? 'auto' : 'tap'): Promise<void> {
  const pending = getUpdatePrefs().pending;
  const sha256 = pending && pending.path === path ? pending.info.sha256 : stateSha;
  installCalling = true;
  installSession = null;
  const res = await maglevEngine.installUpdate(path, silent, sha256).catch(
    () => ({ ok: false as const, code: 'INSTALL_FAILED', message: '' }),
  ).finally(() => {
    installCalling = false;
  });
  if (state.kind !== 'installing') return;
  if (!res.ok) {
    failure = { code: res.code, retryAt: (res as { retryAt?: number }).retryAt ?? null };
    refusalReason = (res as { reason?: string }).reason ?? null;
    dispatch({ type: 'installFailed', code: res.code }, t);
    afterInstallFailed(res.code);
    return;
  }
  if (typeof res.sessionId === 'number') installSession = res.sessionId;
  dispatch({ type: 'installStatus', status: res.status }, t);
}

/** What the install session said, live or replayed after the app was away. */
function handleInstallResult(e: UpdateResultEvent): void {
  // The session an earlier try left behind answers ABORTED when it is abandoned: not this install's result.
  if (typeof e.sessionId === 'number' && installSession !== null && e.sessionId !== installSession) return;
  if (!e.ok) {
    if (e.code === 'MANAGED') return;
    failure = { code: e.code, retryAt: e.retryAt ?? null };
    dispatch({ type: 'installFailed', code: e.code });
    afterInstallFailed(e.code);
  } else if (e.status === 'needs_user') {
    dispatch({ type: 'installStatus', status: 'needs_user' });
  } else {
    dispatch({ type: 'installed' });
  }
}

/**
 * On resume while Installing (and every two minutes in front): replay a result that arrived while Maglev wasn't
 * listening; else, if Android holds no session for it, or thirty minutes passed with no answer while the session stays
 * live (two when the session can't be read), the install didn't finish. Back to Ready with Install, never a
 * silent retry and never a dead end.
 */
async function reconcileInstall(): Promise<void> {
  if (state.kind !== 'installing' || installCalling) return;
  const res = await maglevEngine.installStatus(null).catch(() => null);
  if (state.kind !== 'installing' || installCalling) return;
  if (res && res.ok && res.result) {
    handleInstallResult(res.result);
    // Only now, with it applied, is it forgotten natively.
    if (typeof res.result.resultId === 'number') void maglevEngine.installStatus(res.result.resultId).catch(() => {});
    return;
  }
  const live = res && res.ok ? res.live : null;
  if (!installStalled({ live, since: installingSince, now: Date.now() })) return;
  stalledSha = state.info.sha256;
  dispatch({ type: 'installStalled' }, 'auto');
}

/**
 * A refusal that drops the find (pulled, superseded, can't install here, failed checks) forgets it and checks again,
 * so the next release this phone can take is offered without waiting a day.
 */
function afterInstallFailed(code: string): void {
  if (!dropsFind(code)) return;
  const held = 'info' in state ? state.info : null;
  updateUpdatePrefs({ pending: null, available: null });
  if (code === 'UPDATE_INVALID') {
    if (held) refuse(held.sha256);
    return;
  }
  if (RECHECK_ON.includes(code)) void checkNow({ manual: false });
}

/** The card's "allow installs" button: opens the system screen. The install retries once on return. */
export async function openInstallPermission(): Promise<void> {
  await maglevEngine.openInstallPermissionSettings().catch(() => {});
}

/** "Skip this version" on the card. */
export function skipThisVersion(): void {
  const info = 'info' in state ? state.info : null;
  if (!info) return;
  // A find without a signed manifest wrote nothing that sticks, so it can't be skipped either.
  if (!isSigned(info)) return;
  if (dispatch({ type: 'skip' }, 'tap').kind === 'skipped') {
    updateUpdatePrefs({ skippedVersion: skipKey(info), pending: null, available: null });
    stopWifiWatch();
    void syncUpdateSchedule();
    void maglevEngine.cleanupUpdates(null).catch(() => {});
    void maglevEngine.clearUpdateNotice('available').catch(() => {});
    void maglevEngine.clearUpdateNotice('ready').catch(() => {});
  }
}

/**
 * "Later" on a failed card. A failed download goes back to its find; a failure that dropped the find (pulled,
 * superseded, can't install here, failed checks) leaves nothing to show, so the card is done and Check for updates
 * comes back.
 */
export function dismissFailure(): void {
  dispatch({ type: 'dismissFailure' }, 'tap');
}

async function onActive(): Promise<void> {
  if (state.kind === 'needsPermission' && !state.retried) {
    const next = dispatch({ type: 'permissionReturned' });
    if (next.kind === 'installing') await sendInstall(next.path, false, next.info.sha256, 'auto');
    return;
  }
  await reconcileInstall();
  if (state.kind === 'ready' || state.kind === 'readyAsk') await routeReady();
  if (state.kind === 'waitingForWifi') await pollWifi();
  const p = getUpdatePrefs();
  const due = autoCheckDue({ now: Date.now(), lastCheckAt: p.lastCheckAt, lastFailAt: p.lastCheckFailedAt, autoCheck: p.updateAutoCheck, managedBy });
  // A failed download or install waits for the next daily check, not for Maglev to restart.
  const settled = ['idle', 'upToDate', 'checkFailed', 'skipped', 'downloadFailed', 'installFailed'].includes(state.kind);
  // A find nothing is happening to yet is checked again too, so a pull or a newer release reaches the card.
  const holding = HOLDING.includes(state.kind);
  if (due && (settled || holding)) {
    if (!networkAllows(await readNet(), rules())) return;
    if (settled) await checkNow({ manual: false });
    else await recheckFind();
  }
}

/** The states whose card shows a find nothing is happening to yet, so it can be checked again. */
const HOLDING = ['available', 'waiting', 'waitingForWifi', 'readyAsk'];

let rechecking = false;
function getRechecking(): boolean {
  return rechecking;
}
/** A check of the find on the card is running. */
export function useRechecking(): boolean {
  return useSyncExternalStore(subscribe, getRechecking, getRechecking);
}

/**
 * Checks the find on the card again: the daily check while it waits, or "Check again" on the card (`manual`).
 * The same release still the pick: nothing changes, and a file already downloaded stays Ready. Pulled, or something
 * else is the pick now: the find is forgotten and the result is shown like any check (and, for the daily check,
 * routed by mode and network). A failed check keeps the find; the install checks again anyway.
 */
function recheckFind(manual = false): Promise<'same' | 'changed' | 'failed' | null> {
  return singleFlight(manual ? 'recheck:manual' : 'recheck:auto', () => recheckFindNow(manual));
}

async function recheckFindNow(manual: boolean): Promise<'same' | 'changed' | 'failed' | null> {
  const kind = state.kind;
  const held = 'info' in state ? state.info : null;
  if (!held || rechecking || !HOLDING.includes(kind)) return null;
  rechecking = true;
  emit();
  const t: UpdateTrigger = manual ? 'tap' : 'auto';
  let info: UpdateInfo | null;
  try {
    info = await runCheck(t);
    noteCheckDone(!!info);
  } catch {
    noteCheckFailed();
    return 'failed';
  } finally {
    rechecking = false;
    emit();
  }
  if (state.kind !== kind || !('info' in state) || state.info.sha256 !== held.sha256) return null;
  if (info && info.sha256 === held.sha256) {
    // Still the pick: a find that waited (a refused file whose day has passed, say) is routed now, not tomorrow.
    if (!manual && state.kind === 'available') await routeFound(t);
    return 'same';
  }
  updateUpdatePrefs({ pending: null, available: null });
  if (kind === 'waitingForWifi') stopWifiWatch();
  void maglevEngine.clearUpdateNotice('available').catch(() => {});
  void maglevEngine.clearUpdateNotice('ready').catch(() => {});
  dispatch({ type: 'stale' }, t);
  dispatch({ type: 'checked', info, skippedVersion: getUpdatePrefs().skippedVersion, manual }, t);
  updateUpdatePrefs({ available: state.kind === 'available' ? state.info : null });
  if (!manual) await routeFound(t);
  return 'changed';
}

/** "Check again" on the update card. Like the Check row, it ignores the 24 h gate and the network rules. */
export function recheckNow(): Promise<'same' | 'changed' | 'failed' | null> {
  return recheckFind(true);
}

/**
 * What the background job found while Maglev was closed. A downloaded file becomes `pending` (restored as Ready, and
 * checked again before any install); a version alone becomes `available`. Only a version newer than what is already
 * kept, and not skipped, is taken.
 */
async function adoptBackgroundUpdate(): Promise<void> {
  const res = await maglevEngine.takeBackgroundUpdate().catch(() => null);
  if (!res || !res.ok || !res.info) return;
  const info: UpdateInfo = res.info as UpdateInfo;
  const p = getUpdatePrefs();
  if (!isNewerFind(info, installed()) || p.skippedVersion === skipKey(info)) return;
  const kept = p.pending?.info ?? p.available;
  if (kept && kept.sha256 !== info.sha256 && !isNewerFind(info, { version: kept.version, versionCode: kept.versionCode ?? null })) return;
  if (res.path) updateUpdatePrefs({ pending: { info, path: res.path }, available: null });
  else if (!p.pending || p.pending.info.sha256 !== info.sha256) updateUpdatePrefs({ available: info, pending: null });
}

const installed = () => ({ version: installedVersion(), versionCode: installedVersionCode });

/**
 * At start, before anything saved is restored: a find whose release is now pulled, or that Android refused here for
 * good, is dropped. The install rechecks anyway; this keeps the card from offering it in between.
 */
async function forgetRefused(): Promise<void> {
  const mem = await maglevEngine.updateMemory().catch(() => null);
  if (!mem || !mem.ok) return;
  dropPulled(mem.pulled);
  const p = getUpdatePrefs();
  const refused = (i: UpdateInfo | null | undefined) => !!i && typeof i.versionCode === 'number' && mem.cantInstall.includes(i.versionCode);
  if (refused(p.pending?.info)) updateUpdatePrefs({ pending: null });
  if (refused(p.available)) updateUpdatePrefs({ available: null });
}

/**
 * A version an earlier check found but nothing downloaded yet: put it back as Available and route it by mode and
 * network again (Waiting, WaitingForWifi or Downloading), instead of waiting 24 h for the next check.
 */
async function restoreAvailable(): Promise<void> {
  const found = getUpdatePrefs().available;
  if (!found || state.kind !== 'idle') return;
  dispatch({ type: 'check' }, 'restore');
  dispatch({ type: 'checked', info: found, skippedVersion: null, manual: true }, 'restore');
  await routeFound('restore');
}

/** Start once, when the app is up (app/_layout.tsx). Safe to call again. */
export function startUpdates(): () => void {
  if (started) return () => {};
  started = true;
  const subs: (() => void)[] = [];
  // The lists (ad block list, search sources, trackers) share this foreground hook but keep their own gate and prefs.
  // Store installs still get them: the lists are data, not the app.
  subs.push(startListUpdates());
  void (async () => {
    await loadSource();
    if (!managedBy && signer === 'foreign') {
      // It can never install a release, so nothing found or downloaded before is kept.
      updateUpdatePrefs({ pending: null, available: null });
      await maglevEngine.cleanupUpdates(null).catch(() => {});
      return;
    }
    if (!managedBy) {
      await adoptBackgroundUpdate();
      await forgetRefused();
      const pending = getUpdatePrefs().pending;
      if (pending && isNewerFind(pending.info, installed())) {
        dispatch({ type: 'restore', info: pending.info, path: pending.path }, 'restore');
      } else if (pending) {
        updateUpdatePrefs({ pending: null });
      }
      const found = getUpdatePrefs().available;
      if (found && !isNewerFind(found, installed())) updateUpdatePrefs({ available: null });
      const keep = getUpdatePrefs();
      await maglevEngine.cleanupUpdates(keep.pending?.path ?? null, (keep.pending?.info ?? keep.available)?.sha256 ?? null).catch(() => {});
      await restoreAvailable();
      await syncUpdateSchedule();
      if (AppState.currentState === 'active') await onActive();
    }
  })();
  subs.push(
    maglevEngine.onUpdateProgress((e) => dispatch({ type: 'progress', bytes: e.bytes, total: e.total })),
    maglevEngine.onUpdateResult(handleInstallResult),
    maglevEngine.onTelemetry((e) => {
      const wasSafe = safeToInstall({ now: Date.now(), lastUploadAt, playerOpen, ...telemetry });
      if (isUploading(e.torrents)) lastUploadAt = Date.now();
      telemetry = { torrents: e.torrents, downloads: e.downloads ?? [] };
      // An automatic install that was waiting for a quiet moment tries again when transfers stop.
      if (!wasSafe && state.kind === 'readyAsk' && getUpdatePrefs().updateMode === 'auto') void routeReady();
    }),
  );
  const app = AppState.addEventListener('change', (next) => {
    if (next === 'active') void onActive();
    // Settings changed on screen reach the background job when Maglev leaves it.
    else if (next === 'background') void syncUpdateSchedule();
  });
  subs.push(() => app.remove());
  return () => {
    subs.forEach((s) => s());
    stopWifiWatch();
    started = false;
  };
}
