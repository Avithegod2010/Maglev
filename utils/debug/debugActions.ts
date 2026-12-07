/**
 * The app side of the pull request build's debug actions (the native side is DebugActions.kt). An action arrives as an
 * event from MaglevDebug, runs here, and is answered through debugActionDone, which writes
 * files/debug/action-<id>.json. Nothing here is a second way of doing a thing: each action calls what the screen calls,
 * or presses the screen's own button (see debugControls.ts), so a passing action means the real path works.
 *
 * Never here: signing in, cookies, tokens, history. Answers carry counts and states, not addresses or names, and the
 * native side cleans them again the way the state dump is cleaned.
 */
import { Keyboard, Linking } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import type { useRouter } from 'expo-router';
import { DEFAULT_SETTINGS, migrateSettings, settingsStore } from 'maglev-engine';
import type { EngineActions } from '../../context/EngineContext';
import { PART_CHOICES, type DownloadParts } from '../prefs/linkDownloads';
import { PLAYLIST_QUALITIES, type PlaylistQuality } from '../videoPlaylist';
import { extractLinks, MAX_LINKS } from '../linkBatch';
import { putLinkBatch } from '../linkBatchHandoff';
import { getBrowserPrefs, updateBrowserPrefs } from '../prefs/browser';
import { getTabPrefs, setTabPrefs } from '../../components/tabs/tabPrefsStore';
import { LOCKED_TABS, type TabId } from '../../components/tabs/tabPrefs';
import { debugControls, findDebugButton, matchPressable, overlayButtonLabels, pressableButtonLabels } from './debugControls';
import { debugActionsOn, redactParams, safeLabel, uiTrace, uiTraceOn, type UiTraceState } from './uiTrace';

/** Where the router is now, read from the root layout on every render. */
export interface RouteNow {
  /** The address with its ids, like /torrent/abc. */
  pathname: string;
  /** The route pattern's parts, like ['(tabs)', 'settings'] or ['torrent', '[id]']. */
  segments: string[];
  params: Record<string, unknown>;
}

export interface DebugDeps {
  router: ReturnType<typeof useRouter>;
  engine: EngineActions;
  where: () => RouteNow;
}

type Args = Record<string, unknown>;
type Outcome = { ok: true; result?: Record<string, unknown> } | { ok: false; error: string; result?: Record<string, unknown> };
type Handler = (args: Args, deps: () => DebugDeps) => Promise<Outcome>;

/** Must equal the "app" entries of the catalog in DebugActions.kt (scripts/test-debug-log.js checks). */
export const APP_ACTIONS = ['open', 'add_link', 'add_links', 'add_torrent', 'set_setting', 'transfer', 'undo', 'sheet', 'press', 'back'] as const;

/** How long one action may take before it answers with a timeout. Longer than any wait inside an action. */
const ACTION_TIMEOUT_MS = 100_000;

const ok = (result?: Record<string, unknown>): Outcome => ({ ok: true, result });
const fail = (code: string, why: string, result?: Record<string, unknown>): Outcome => ({ ok: false, error: code + ': ' + why, result });
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Checks `get` every 100 ms until it returns something, or null when `ms` ran out. */
async function waitFor<T>(get: () => T | null | undefined | false, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(100);
  }
}

/** Button labels worth showing in an error: interface copy only, never a name or an address. */
const listLabels = (labels: string[]) => labels.map(safeLabel).filter((l): l is string => !!l && l !== '[hidden]').slice(0, 40).join(' | ') || 'none';

/** The route pattern as the dump shows it (/(tabs)/settings), and the one the screen is on. */
const patternOf = (w: RouteNow) => '/' + w.segments.join('/');
const UNMATCHED = new Set(['+not-found', '[...unmatched]']);

interface AddDownloadControls {
  phase: string;
  failure: string | null;
  isSite: boolean;
  options: { id: string; height: number | null; audioOnly: boolean }[];
  submit(link: string): void;
  setParts(n: DownloadParts): void;
  pickOption(id: string): void;
  setFolder(path: string): void;
  start(): void;
}

interface AddLinksControls {
  ready: boolean;
  count: number;
  pickedCount: number;
  adding: boolean;
  failure: string | null;
  setQuality(q: PlaylistQuality): void;
  setPaused(p: boolean): void;
  add(): void;
}

/** A path with groups, a query and a trailing slash removed, and [id] parts filled from params: what the address bar of the app would show. */
function plainPath(route: string, params: Record<string, string>): string {
  const parts = route.split(/[?#]/)[0].split('/').filter((s) => s && !/^\(.*\)$/.test(s)).map((s) => s.replace(/^\[(\w+)\]$/, (m, k: string) => params[k] ?? m));
  return '/' + parts.join('/');
}

/**
 * Waits for the router to settle after a navigate: the wanted address held for 300 ms, or some other address held for
 * 1 s (a redirect), or 2.5 s. Returns where the app is then.
 */
async function settleRoute(deps: () => DebugDeps, want: string | null): Promise<RouteNow> {
  const start = deps().where().pathname;
  let last = start;
  let since = Date.now();
  const end = Date.now() + 2500;
  for (;;) {
    await sleep(100);
    const w = deps().where();
    if (w.pathname !== last) {
      last = w.pathname;
      since = Date.now();
    }
    const held = Date.now() - since;
    if (want !== null && w.pathname === want && held >= 300) return w;
    if (w.pathname !== start && held >= 1000) return w;
    if (Date.now() >= end) return w;
  }
}

const open: Handler = async (args, deps) => {
  const link = str(args.link);
  if (link) {
    if (!/^maglev:\/\//i.test(link)) return fail('bad_args', 'link must start with maglev://');
    // Android hands it to the app as a launch link does, so the same rewrites and refusals apply.
    await Linking.openURL(link);
    const w = await settleRoute(deps, null);
    return ok({ opened: 'link', route: patternOf(w) });
  }
  const route = str(args.route);
  if (!route.startsWith('/') || route.startsWith('//')) return fail('bad_args', 'route must be a path such as /settings/network, or give link');
  const params: Record<string, string> = {};
  if (args.params && typeof args.params === 'object') {
    for (const [k, v] of Object.entries(args.params as Args)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') params[k] = String(v);
      else return fail('bad_args', 'params.' + k + ' must be a string, number or boolean');
    }
  }
  const href = Object.keys(params).length ? { pathname: route, params } : route;
  deps().router.navigate(href as never);
  const want = plainPath(route, params);
  const w = await settleRoute(deps, want);
  const landed = { route: patternOf(w), path: w.pathname };
  if (w.segments.some((s) => UNMATCHED.has(s))) return fail('unknown_route', route + ' is not a screen of the app', landed);
  // The router can accept an address and the app then send you elsewhere (the first run goes to onboarding).
  if (w.pathname !== want) return fail('redirected', 'asked for ' + want + ' but the app is on ' + w.pathname + ' (' + patternOf(w) + ')', landed);
  return ok(landed);
};

const addLink: Handler = async (args, deps) => {
  const url = str(args.url);
  if (!/^https?:\/\//i.test(url)) return fail('bad_args', 'url must be an http or https link (use add_torrent for a magnet)');
  const parts = args.parts === undefined ? null : Number(args.parts);
  if (parts !== null && !(PART_CHOICES as readonly number[]).includes(parts)) return fail('bad_args', 'parts must be one of ' + PART_CHOICES.join(', '));
  const folder = args.folder === undefined ? null : str(args.folder);
  if (folder !== null && !folder) return fail('bad_args', 'folder must be a path');
  deps().router.navigate('/add-download' as never);
  const ctl = () => debugControls<AddDownloadControls>('add-download');
  if (!(await waitFor(ctl, 10_000))) return fail('screen_not_shown', 'the Add a link screen did not open');
  ctl()?.submit(url);
  // The screen leaves its input phase on the next render; read it only after that.
  await sleep(400);
  const read = await waitFor(() => {
    const c = ctl();
    return c && (c.phase === 'ready' || c.phase === 'error') ? c : null;
  }, 60_000);
  if (!read) return fail('read_timeout', 'the link was not read in 60 s (screen phase: ' + (ctl()?.phase ?? 'closed') + ')');
  if (read.phase === 'error') return fail('link_not_readable', read.failure ?? 'the screen shows an error');
  if (args.quality !== undefined) {
    if (!read.isSite || read.options.length === 0) return fail('quality_not_offered', 'this link has no list of qualities (it is a plain file)');
    const q = String(args.quality).trim().toLowerCase();
    const height = parseInt(q, 10);
    const pick = q === 'audio' ? read.options.find((o) => o.audioOnly) : Number.isFinite(height) ? read.options.find((o) => !o.audioOnly && o.height === height) : undefined;
    if (!pick) {
      const offered = read.options.map((o) => (o.audioOnly ? 'audio' : o.height)).filter((x, i, a) => x !== null && a.indexOf(x) === i);
      return fail('quality_not_offered', 'offered: ' + offered.join(', '));
    }
    read.pickOption(pick.id);
  }
  if (parts !== null) read.setParts(parts as DownloadParts);
  if (folder !== null) read.setFolder(folder);
  // Start reads the state of the render that follows these changes.
  await sleep(400);
  if (args.start === false) return ok({ state: 'ready', offered: ctl()?.options.length ?? 0 });
  ctl()?.start();
  const end = await waitFor(() => {
    const c = ctl();
    if (!c) return 'left';
    return c.failure && c.phase === 'ready' ? 'failed' : null;
  }, 30_000);
  if (end === 'failed') return fail('add_failed', ctl()?.failure ?? 'the screen shows an error');
  if (!end) return fail('add_timeout', 'still on the Add a link screen after 30 s (phase: ' + (ctl()?.phase ?? 'closed') + ')');
  return ok({ state: 'added' });
};

const addLinks: Handler = async (args, deps) => {
  const urls = Array.isArray(args.urls) ? args.urls.filter((u): u is string => typeof u === 'string') : [];
  if (!urls.length || urls.length > MAX_LINKS) return fail('bad_args', 'urls must be a list of 1 to ' + MAX_LINKS + ' links');
  const quality = args.quality === undefined ? null : String(args.quality);
  if (quality !== null && !(PLAYLIST_QUALITIES as readonly string[]).includes(quality)) return fail('bad_args', 'quality must be one of ' + PLAYLIST_QUALITIES.join(', '));
  const links = extractLinks(urls.join('\n'));
  if (!links.length) return fail('no_links', 'no link was found in urls');
  // The paste screen's own hand-over: the list waits under a one-time id, never in the route.
  deps().router.navigate({ pathname: '/add-links', params: { batch: putLinkBatch(links) } } as never);
  await sleep(500);
  const ctl = () => debugControls<AddLinksControls>('add-links');
  const shown = await waitFor(() => {
    const c = ctl();
    return c && c.ready ? c : null;
  }, 15_000);
  if (!shown) return fail('screen_not_shown', 'the review list did not open');
  if (args.review === true) return ok({ state: 'review', found: shown.count, ticked: shown.pickedCount });
  if (shown.pickedCount === 0) return fail('nothing_ticked', 'the review list has no ticked link');
  if (quality !== null) shown.setQuality(quality as PlaylistQuality);
  if (typeof args.paused === 'boolean') shown.setPaused(args.paused);
  await sleep(400);
  const ticked = ctl()?.pickedCount ?? shown.pickedCount;
  ctl()?.add();
  const end = await waitFor(() => {
    const c = ctl();
    if (!c) return 'left';
    return c.failure && !c.adding ? 'failed' : null;
  }, 30_000);
  if (end === 'failed') return fail('add_failed', ctl()?.failure ?? 'the screen shows an error');
  if (!end) return fail('add_timeout', 'still on the review list after 30 s');
  return ok({ state: 'added', links: ticked });
};

const START_BUTTON = /^(Start download|Add paused)/;
const ADD_ANYWAY = /^Add anyway/i;
const ADD_TORRENT_ROUTE = '/add-torrent';

const addTorrent: Handler = async (args, deps) => {
  let source = str(args.source);
  if (source.startsWith('/')) source = 'file://' + source;
  if (!/^(magnet:|https?:\/\/|file:\/\/|content:\/\/)/i.test(source)) return fail('bad_args', 'source must be a magnet, an http(s) .torrent link or a file path');
  deps().router.navigate({ pathname: '/add-torrent', params: { source } } as never);
  if (args.start === false) {
    await sleep(500);
    return ok({ state: 'opened' });
  }
  const anyway = args.anyway === true;
  // A button of an earlier Add torrent screen may still be on its way out.
  await sleep(600);
  const began = Date.now();
  let pressedAnyway = false;
  let awaySince = 0;
  let seen = false;
  // Three ways to be done: the Start button shows (press it), the app added the torrent by itself and left the screen
  // (Add without asking, or a .torrent that needs no choice of files), or an Add anyway the caller asked for was pressed.
  const reached = await waitFor(() => {
    const start = findDebugButton(START_BUTTON, false);
    if (start) return { by: 'button' as const, start };
    if (anyway && !pressedAnyway) {
      const a = findDebugButton(ADD_ANYWAY, false);
      if (a) {
        pressedAnyway = true;
        a.onPress();
      }
    }
    const here = deps().where().pathname === ADD_TORRENT_ROUTE;
    if (here) {
      seen = true;
      awaySince = 0;
      return null;
    }
    if (!awaySince) awaySince = Date.now();
    // Left after being on the screen: a short hold is enough. Never seen on it: the screen may have closed within one poll.
    // Left after being seen on it: a short hold is enough. Never seen on it (it closed within one poll, or the router is
    // slow): accept only when the app is on the torrent's own page, so a slow navigation is not taken for a success.
    const w = deps().where();
    const heldAway = Date.now() - awaySince;
    if (seen ? heldAway >= 400 : w.pathname.startsWith('/torrent/') && heldAway >= 300 && Date.now() - began > 1000) return { by: 'app' as const, start: null };
    return null;
  }, 60_000);
  if (!reached) {
    const offered = findDebugButton(ADD_ANYWAY, false) ? ' Add anyway is offered: send anyway:true.' : '';
    return fail('no_start_button', 'no Start button after 60 s; buttons now: ' + listLabels(pressableButtonLabels()) + '.' + offered);
  }
  if (reached.by === 'app') {
    const w = deps().where();
    const landed = { route: patternOf(w), path: w.pathname };
    // The torrent's page, or the Transfers list the debrid path returns to, means it was added; anything else is not a result.
    if (!w.segments.includes('torrent') && w.pathname !== '/') return fail('left_screen', 'the app left Add torrent for ' + patternOf(w) + ' without adding', landed);
    return ok({ state: 'started', by: 'app', ...landed });
  }
  reached.start?.onPress();
  const gone = await waitFor(() => (findDebugButton(START_BUTTON, false) ? null : true), 20_000);
  if (!gone) return fail('add_timeout', 'the Start button is still there after 20 s');
  return ok({ state: 'started', by: 'button' });
};

/** Keys that hold a place or a network identity (paths, folders, the Wi-Fi name, proxy details): not put in the dump. */
const LOCATION_KEY = /path|ssid|host|addr|user|proxy|dir|folder|url|^ip|[a-z]Ip[A-Z]/i;

/** Words in a settings key that mark a secret: its value is not echoed back. */
const SECRET_KEY = /pass|secret|token|cookie|api_?key|auth|credential/i;

const TAB_NAMES: Record<string, TabId> = { index: 'index', transfers: 'index', search: 'search', feeds: 'feeds', settings: 'settings', assistant: 'assistant', browse: 'browse', browser: 'browse' };

/** tabs.<tab> = true shows the tab in the bar, false hides it. Transfers and Settings cannot be hidden. */
function setTab(key: string, path: string[], value: unknown): Outcome {
  const id = path.length === 2 ? TAB_NAMES[path[1]] : undefined;
  if (!id) return fail('unknown_key', key + ' is not a tab; use tabs.<' + Object.keys(TAB_NAMES).join('|') + '>');
  if (typeof value !== 'boolean') return fail('bad_value', key + ' takes a boolean (true shows the tab)');
  if (LOCKED_TABS.includes(id)) return fail('unsupported', 'the ' + path[1] + ' tab cannot be hidden');
  setTabPrefs((prev) => ({ ...prev, hidden: value ? prev.hidden.filter((t) => t !== id) : prev.hidden.includes(id) ? prev.hidden : [...prev.hidden, id] }));
  if (getTabPrefs().hidden.includes(id) === value) return fail('value_not_accepted', 'the tab prefs kept ' + id + ' as it was');
  return ok({ key, value });
}

/** browser.<pref> for one plain browser pref (a switch, a number, a choice). Lists of sites are not reachable. */
function setBrowserPref(key: string, path: string[], value: unknown): Outcome {
  const prefs = getBrowserPrefs() as unknown as Args;
  if (path.length !== 2 || !Object.prototype.hasOwnProperty.call(prefs, path[1])) return fail('unknown_key', key + ' is not a browser pref');
  const cur = prefs[path[1]];
  if (cur !== null && typeof cur === 'object') return fail('not_a_value', key + ' holds a list');
  if (typeof value !== typeof cur || (typeof value === 'number' && !Number.isFinite(value))) return fail('bad_value', key + ' takes a ' + typeof cur);
  updateBrowserPrefs({ [path[1]]: value } as never);
  const back = (getBrowserPrefs() as unknown as Args)[path[1]];
  if (back !== value) return fail('value_not_accepted', 'the browser prefs would keep ' + (SECRET_KEY.test(key) ? '[hidden]' : JSON.stringify(back)) + ' instead');
  return ok({ key, value: SECRET_KEY.test(key) ? '[hidden]' : value });
}

const setSetting: Handler = async (args) => {
  const key = str(args.key);
  const path = key.split('.');
  if (!key || !path.every((p) => /^[A-Za-z][A-Za-z0-9]*$/.test(p))) return fail('bad_args', 'key must be a dotted path such as appearance.theme');
  // The browser prefs and the tab prefs have their own stores; the app's other settings are in the settings store.
  if (path[0] === 'tabs') return setTab(key, path, args.value);
  if (path[0] === 'browser') return setBrowserPref(key, path, args.value);
  if (path[0] === 'downloadFolder') return fail('unsupported', 'the download folder is chosen with the folder picker');
  // Only a key the store itself defines, down to a single value.
  let def: unknown = DEFAULT_SETTINGS;
  for (const p of path) {
    if (!def || typeof def !== 'object' || Array.isArray(def) || !Object.prototype.hasOwnProperty.call(def, p)) return fail('unknown_key', key + ' is not in the settings store');
    def = (def as Args)[p];
  }
  if (def !== null && typeof def === 'object') return fail('not_a_value', key + ' holds more settings: ' + (Array.isArray(def) ? 'a list' : Object.keys(def).join(', ')));
  const want = def === null ? 'boolean' : typeof def;
  const value = args.value;
  if (typeof value !== want || (typeof value === 'number' && !Number.isFinite(value))) return fail('bad_value', key + ' takes a ' + want);
  const next = JSON.parse(JSON.stringify(settingsStore.getSettings())) as Args;
  let at = next;
  for (const p of path.slice(0, -1)) at = at[p] as Args;
  at[path[path.length - 1]] = value;
  // The store's own reader turns a value it does not know back into the default; refuse instead of saving that.
  let back: unknown = migrateSettings(next);
  for (const p of path) back = (back as Args)[p];
  if (back !== value) return fail('value_not_accepted', 'the store would keep ' + (SECRET_KEY.test(key) ? '[hidden]' : JSON.stringify(back)) + ' instead');
  settingsStore.updateSettings({ [path[0]]: next[path[0]] } as never);
  return ok({ key, value: SECRET_KEY.test(key) ? '[hidden]' : value });
};

const TRANSFER_OPS = ['pause', 'resume', 'remove', 'remove_keep_files', 'retry'];

const transfer: Handler = async (args, deps) => {
  const id = str(args.id);
  const op = str(args.op);
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) return fail('bad_args', 'id must be a transfer id from the dump');
  if (!TRANSFER_OPS.includes(op)) return fail('bad_args', 'op must be one of ' + TRANSFER_OPS.join(', '));
  const e = deps().engine;
  // A link download's id starts dl_; a torrent's does not.
  const link = id.startsWith('dl_');
  let done: boolean;
  if (op === 'pause') done = await (link ? e.pauseDownload(id) : e.pauseTorrent(id));
  else if (op === 'resume') done = await (link ? e.resumeDownload(id) : e.resumeTorrent(id));
  else if (op === 'retry') done = await (link ? e.retryDownload(id) : e.resumeTorrent(id));
  else if (op === 'remove') done = await (link ? e.removeDownload(id, true) : e.deleteTorrent(id, true));
  else {
    // The row's own Remove: out of the list at once, files kept, Undo offered, the delete runs when the window ends.
    e.removeTransfers(link ? [] : [id], link ? [id] : []);
    done = true;
  }
  return done ? ok({ id, op, kind: link ? 'download' : 'torrent' }) : fail('engine_refused', 'the engine did not do ' + op + ' (is the id in the dump?)');
};

const UNDO_WAIT_MS = 4000;

const undo: Handler = async () => {
  // The notice or bar mounts a moment after the action that offers it (add_links, remove), so wait for it.
  const button = await waitFor(() => findDebugButton('Undo', false), UNDO_WAIT_MS);
  if (!button) return fail('no_undo', 'no notice or bar offered Undo in ' + UNDO_WAIT_MS / 1000 + ' s (buttons: ' + listLabels(pressableButtonLabels()) + ')');
  button.onPress();
  await sleep(300);
  return ok({ pressed: 'Undo' });
};

const sheet: Handler = async (args) => {
  const label = str(args.button);
  if (!label) return fail('bad_args', 'button is required');
  const open = overlayButtonLabels();
  if (!open.length) return fail('no_sheet', 'no sheet or dialog with a button is open');
  const m = matchPressable(label, true);
  if (!m.hit) return fail(m.fits.length ? 'ambiguous_button' : 'no_such_button', (m.fits.length ? 'that fits several: ' + listLabels(m.fits) + '; buttons on the sheet: ' : 'buttons on the sheet: ') + listLabels(open));
  m.hit.onPress();
  await sleep(300);
  return ok({ pressed: safeLabel(m.hit.label) ?? undefined });
};

/**
 * Any control on the screen by its label: a button, an icon button (its accessibility label, like "More options"), a
 * switch row (the row's title or the switch's label; it is toggled), a tab, a settings row. The whole label in any
 * case, or a prefix only one control has ("Start download" for "Start download · 1.0 MB").
 */
const press: Handler = async (args) => {
  const label = str(args.button);
  if (!label) return fail('bad_args', 'button is required');
  const m = matchPressable(label, false);
  if (!m.hit) return fail(m.fits.length ? 'ambiguous_button' : 'no_such_button', (m.fits.length ? 'that fits several: ' + listLabels(m.fits) + '; pressable now: ' : 'pressable now: ') + listLabels(pressableButtonLabels()));
  const was = m.hit.checked === undefined ? undefined : m.hit.checked ? 'on' : 'off';
  m.hit.onPress();
  await sleep(300);
  return ok({ pressed: safeLabel(m.hit.label) ?? undefined, ...(was ? { switch: true, was } : {}) });
};

const back: Handler = async (_args, deps) => {
  const r = deps().router;
  if (!r.canGoBack()) return fail('cannot_go_back', 'there is no screen to go back to');
  r.back();
  const w = await settleRoute(deps, null);
  return ok({ route: patternOf(w), path: w.pathname });
};

const MAX_SNAPSHOT_BUTTONS = 40;
const MAX_SNAPSHOT_SHEET_BUTTONS = 15;
const snapshotLabels = (labels: string[], max: number) => labels.map(safeLabel).filter((l): l is string => !!l && l !== '[hidden]').slice(0, max);

/**
 * The screen state a dump shows: the route, the keyboard and every pressable control (newest first), made fresh at the
 * moment of the dump. At level 2 the trace supplies the rest (title, sheets, focused field); at level 1 the route comes
 * from the router and nothing is kept up to date between dumps.
 */
export function buildUiSnapshot(w: RouteNow, now: number): UiTraceState {
  const sheetLabels = snapshotLabels(overlayButtonLabels(), MAX_SNAPSHOT_SHEET_BUTTONS);
  let keyboard: 'open' | 'closed' = 'closed';
  try {
    if (Keyboard.isVisible()) keyboard = 'open';
  } catch {
    // Older React Native: the keyboard reads as closed.
  }
  const base: UiTraceState = uiTraceOn()
    ? uiTrace().snapshot()
    : { route: patternOf(w), params: redactParams(w.params), screenTitle: null, sheets: sheetLabels.length ? ['sheet'] : [], keyboard, focused: null, buttons: [], at: now };
  return { ...base, buttons: snapshotLabels(pressableButtonLabels(), MAX_SNAPSHOT_BUTTONS), sheetButtons: sheetLabels, at: now };
}

/** Plain values only: no lists (they hold sites and names), no keys that look like secrets, no addresses. */
function plainValues(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === 'boolean' || typeof v === 'number') return v;
  // Only short choice-like strings: a path, a network name, an address or a user name never matches this.
  if (typeof v === 'string') return /^[A-Za-z0-9_-]{1,24}$/.test(v) ? v : undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v) || depth > 3) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Args)) {
    if (SECRET_KEY.test(k) || LOCATION_KEY.test(k)) continue;
    const y = plainValues(x, depth + 1);
    if (y !== undefined) out[k] = y;
  }
  return out;
}

/** What the dump's appSettings section holds: the settings store, the browser prefs, and which tabs show. */
export function collectAppSettings(): Record<string, unknown> {
  const { downloadFolder: _folder, debrid: _debrid, ...app } = settingsStore.getSettings() as unknown as Args;
  const tabs = getTabPrefs();
  return {
    app: plainValues(app),
    browser: plainValues(getBrowserPrefs()),
    tabs: Object.fromEntries(tabs.order.map((id) => [id, !tabs.hidden.includes(id)])),
  };
}

const HANDLERS: Record<(typeof APP_ACTIONS)[number], Handler> = {
  open,
  add_link: addLink,
  add_links: addLinks,
  add_torrent: addTorrent,
  set_setting: setSetting,
  transfer,
  undo,
  sheet,
  press,
  back,
};

/** Runs one action. Never throws: a failure is the answer. */
export async function runDebugAction(action: string, args: Args, deps: () => DebugDeps): Promise<Outcome> {
  const handler = (HANDLERS as Record<string, Handler | undefined>)[action];
  if (!handler) return fail('unknown_action', action);
  try {
    return await Promise.race([handler(args, deps), sleep(ACTION_TIMEOUT_MS).then(() => fail('timeout', 'no answer in ' + ACTION_TIMEOUT_MS / 1000 + ' s'))]);
  } catch (e) {
    return fail('threw', e instanceof Error ? e.name : 'error');
  }
}

interface Native {
  addListener?: (name: string, cb: (e: { id?: string; action?: string; args?: string }) => void) => { remove(): void };
  setUiTrace?: (json: string) => void;
  setAppSettings?: (json: string) => void;
  debugActionsReady?: (ready: boolean) => void;
  debugActionDone?: (id: string, ok: boolean, error: string | null, resultJson: string | null) => void;
}

/**
 * Listens for actions and answers each one. Actions run one at a time, so two flows never fight over a screen.
 * Returns what stops listening. Does nothing outside a pull request build with hooks.
 */
export function startDebugActions(deps: () => DebugDeps): () => void {
  if (!debugActionsOn()) return () => {};
  let native: Native | null = null;
  try {
    native = requireOptionalNativeModule<Native>('MaglevDebug');
  } catch {
    native = null;
  }
  let queue: Promise<void> = Promise.resolve();
  const sub = native?.addListener?.('debugAction', (e) => {
    const id = e.id ?? '';
    queue = queue.then(async () => {
      let args: Args = {};
      try {
        args = JSON.parse(e.args || '{}') as Args;
      } catch {
        native?.debugActionDone?.(id, false, 'bad_args: not JSON', null);
        return;
      }
      const out = await runDebugAction(e.action ?? '', args, deps);
      try {
        native?.debugActionDone?.(id, out.ok, out.ok ? null : out.error, out.result ? JSON.stringify(out.result) : null);
      } catch {
        // The answer could not be sent; native times the action out and says so.
      }
    });
  });
  // A dump asks for the screen state as it is now. The settings go last: native waits for them.
  const refreshSub = native?.addListener?.('debugUiRefresh', () => {
    try {
      native?.setUiTrace?.(JSON.stringify(buildUiSnapshot(deps().where(), Date.now())));
    } catch {
      // The dump then carries the state it had.
    }
    let settings = '{}';
    try {
      settings = JSON.stringify(collectAppSettings());
    } catch {
      // Sent empty so the dump does not wait.
    }
    try {
      native?.setAppSettings?.(settings);
    } catch {
      // The dump times out its wait and goes on.
    }
  });
  native?.debugActionsReady?.(true);
  return () => {
    sub?.remove();
    refreshSub?.remove();
    native?.debugActionsReady?.(false);
  };
}
