/**
 * The app side of the pull request build's debug actions (the native side is DebugActions.kt). An action arrives as an
 * event from MaglevDebug, runs here, and is answered through debugActionDone, which writes
 * files/debug/action-<id>.json. Nothing here is a second way of doing a thing: each action calls what the screen calls,
 * or presses the screen's own button (see debugControls.ts), so a passing action means the real path works.
 *
 * Never here: signing in, cookies, tokens, history. Answers carry counts and states, not addresses or names, and the
 * native side cleans them again the way the state dump is cleaned.
 */
import { Linking } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import type { useRouter } from 'expo-router';
import { DEFAULT_SETTINGS, migrateSettings, settingsStore } from 'maglev-engine';
import type { EngineActions } from '../../context/EngineContext';
import { PART_CHOICES, type DownloadParts } from '../prefs/linkDownloads';
import { PLAYLIST_QUALITIES, type PlaylistQuality } from '../videoPlaylist';
import { extractLinks, MAX_LINKS } from '../linkBatch';
import { putLinkBatch } from '../linkBatchHandoff';
import { debugControls, findDebugButton, overlayButtonLabels, pressableButtonLabels } from './debugControls';
import { debugActionsOn, safeLabel, uiTrace, uiTraceOn } from './uiTrace';

export interface DebugDeps {
  router: ReturnType<typeof useRouter>;
  engine: EngineActions;
}

type Args = Record<string, unknown>;
type Outcome = { ok: true; result?: Record<string, unknown> } | { ok: false; error: string };
type Handler = (args: Args, deps: () => DebugDeps) => Promise<Outcome>;

/** Must equal the "app" entries of the catalog in DebugActions.kt (scripts/test-debug-log.js checks). */
export const APP_ACTIONS = ['open', 'add_link', 'add_links', 'add_torrent', 'set_setting', 'transfer', 'undo', 'sheet', 'press', 'back'] as const;

/** How long one action may take before it answers with a timeout. Longer than any wait inside an action. */
const ACTION_TIMEOUT_MS = 100_000;

const ok = (result?: Record<string, unknown>): Outcome => ({ ok: true, result });
const fail = (code: string, why: string): Outcome => ({ ok: false, error: code + ': ' + why });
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
const listLabels = (labels: string[]) => labels.map(safeLabel).filter((l): l is string => !!l && l !== '[hidden]').slice(0, 10).join(' | ') || 'none';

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

const open: Handler = async (args, deps) => {
  const link = str(args.link);
  if (link) {
    if (!/^maglev:\/\//i.test(link)) return fail('bad_args', 'link must start with maglev://');
    // Android hands it to the app as a launch link does, so the same rewrites and refusals apply.
    await Linking.openURL(link);
    return ok({ opened: 'link' });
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
  await sleep(500);
  return ok({ route: uiTraceOn() ? uiTrace().snapshot().route : undefined });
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

const addTorrent: Handler = async (args, deps) => {
  let source = str(args.source);
  if (source.startsWith('/')) source = 'file://' + source;
  if (!/^(magnet:|https?:\/\/|file:\/\/|content:\/\/)/i.test(source)) return fail('bad_args', 'source must be a magnet, an http(s) .torrent link or a file path');
  deps().router.navigate({ pathname: '/add-torrent', params: { source } } as never);
  if (args.start === false) {
    await sleep(500);
    return ok({ state: 'opened' });
  }
  // A button of an earlier Add torrent screen may still be on its way out.
  await sleep(600);
  const button = await waitFor(() => findDebugButton(START_BUTTON, false), 60_000);
  if (!button) return fail('no_start_button', 'no Start button after 60 s; buttons now: ' + listLabels(pressableButtonLabels()));
  button.onPress?.();
  const gone = await waitFor(() => (findDebugButton(START_BUTTON, false) ? null : true), 20_000);
  if (!gone) return fail('add_timeout', 'the Start button is still there after 20 s');
  return ok({ state: 'started' });
};

/** Words in a settings key that mark a secret: its value is not echoed back. */
const SECRET_KEY = /pass|secret|token|cookie|api_?key|auth|credential/i;

const setSetting: Handler = async (args) => {
  const key = str(args.key);
  const path = key.split('.');
  if (!key || !path.every((p) => /^[A-Za-z][A-Za-z0-9]*$/.test(p))) return fail('bad_args', 'key must be a dotted path such as appearance.theme');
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

const undo: Handler = async () => {
  const button = findDebugButton('Undo', false);
  if (!button) return fail('no_undo', 'no notice or bar offers Undo now (buttons: ' + listLabels(pressableButtonLabels()) + ')');
  button.onPress?.();
  await sleep(300);
  return ok({ pressed: 'Undo' });
};

const sheet: Handler = async (args) => {
  const label = str(args.button);
  if (!label) return fail('bad_args', 'button is required');
  const open = overlayButtonLabels();
  if (!open.length) return fail('no_sheet', 'no sheet or dialog with a button is open');
  const button = findDebugButton(label, true);
  if (!button) return fail('no_such_button', 'buttons on the sheet: ' + listLabels(open));
  button.onPress?.();
  await sleep(300);
  return ok({ pressed: button.label });
};

/** A button or a pressable settings row on the screen, by its label: what a tap would do. */
const press: Handler = async (args) => {
  const label = str(args.button);
  if (!label) return fail('bad_args', 'button is required');
  const button = findDebugButton(label, false);
  if (!button) return fail('no_such_button', 'pressable now: ' + listLabels(pressableButtonLabels()));
  button.onPress?.();
  await sleep(300);
  return ok({ pressed: button.label });
};

const back: Handler = async (_args, deps) => {
  const r = deps().router;
  if (!r.canGoBack()) return fail('cannot_go_back', 'there is no screen to go back to');
  r.back();
  await sleep(400);
  return ok({ route: uiTraceOn() ? uiTrace().snapshot().route : undefined });
};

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
        native?.debugActionDone?.(id, out.ok, out.ok ? null : out.error, out.ok && out.result ? JSON.stringify(out.result) : null);
      } catch {
        // The answer could not be sent; native times the action out and says so.
      }
    });
  });
  native?.debugActionsReady?.(true);
  return () => {
    sub?.remove();
    native?.debugActionsReady?.(false);
  };
}
