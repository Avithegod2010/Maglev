/**
 * Where the app is, for a phone agent that reads the debug dump instead of taking screenshots. Only a pull request build
 * labelled apk-debug-trace (debug level 2) reports anything: below that every function here returns at once, nothing is
 * listened to and nothing reaches native, so the released app pays only one native call at start (`debugLevel`, which answers 0).
 *
 * What is kept is deliberately thin. The route is the route pattern (/torrent/[id]), never the address with its ids.
 * Route parameters are dropped unless the key is a known short choice (tab, section, range) and the value looks like
 * one. A screen title is kept only on a screen with no dynamic part. Sheet names are their testID or just "sheet" or
 * "dialog", and the focused field is its accessibility label, cut short and dropped when it looks like an address or a
 * file name. Nothing that could hold a URL, file name, cookie or search text goes to native.
 */
import { Keyboard, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export interface UiTraceState {
  route: string;
  params: Record<string, string>;
  screenTitle: string | null;
  /** Open sheets, dialogs and cards by name, the top one last. */
  sheets: string[];
  keyboard: 'open' | 'closed';
  /** Accessibility label of the focused input, if any. */
  focused: string | null;
  /** Labels of the buttons on the open sheets and dialogs, which the debug "sheet" action can press. Short copy only. */
  buttons: string[];
  /** Labels of the pressable controls on open sheets and dialogs only (a dump fills it; `buttons` then lists every pressable control on screen). */
  sheetButtons?: string[];
  /** When anything last changed, in ms since 1970. */
  at: number;
}

const ENUM_KEYS = new Set(['tab', 'section', 'range']);
const ENUM_VALUE = /^[a-z0-9_-]{1,20}$/i;
const MAX_LABEL = 40;
const HIDDEN = '[hidden]';
const MAX_BUTTONS = 12;

/** A route's params: only the short choices stay; any other value, which could be a link or a name, is replaced. */
export function redactParams(params: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    const s = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
    out[k] = ENUM_KEYS.has(k) && ENUM_VALUE.test(s) ? s : '[redacted]';
  }
  return out;
}

/** Static interface text (a title, a field label) passes; anything that looks like an address or file name does not. */
export function safeLabel(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const s = text.replace(/[\x00-\x1f]/g, ' ').trim();
  if (!s) return null;
  if (s.length > MAX_LABEL || /[\\/:@]|\.[a-z0-9]{2,5}\b/i.test(s)) return HIDDEN;
  return s;
}

/** A sheet's name: its testID without any long id inside it, else the kind of overlay. */
export function sheetName(kind: string, testID?: string): string {
  if (!testID || !/^[\w.:-]{1,48}$/.test(testID)) return kind;
  return testID.replace(/[0-9a-f]{8,}/gi, '#');
}

export interface UiTrace {
  setRoute(route: string, params?: Record<string, unknown>): void;
  /** The title a screen shows, with the route it was reported under, so a title left over from another screen is never shown. */
  setTitle(title: string | null | undefined, route: string): void;
  setKeyboard(open: boolean): void;
  setFocus(label: string | null | undefined): void;
  setButtons(labels: string[]): void;
  /** Adds a sheet to the stack and returns what takes it off again. */
  openSheet(name: string): () => void;
  snapshot(): UiTraceState;
}

interface Deps {
  level: number;
  /** Hands the JSON text to native. */
  send: (json: string) => void;
  now: () => number;
  /** Runs `f` soon, so changes made together (a route change and a sheet closing) go out as one. Tests run it at once. */
  defer?: (f: () => void) => void;
}

const NOOP_CLOSE = () => {};

/** One registry. Below level 2 it is inert: no state, no sending. */
export function createUiTrace({ level, send, now, defer = (f) => void setTimeout(f, 0) }: Deps): UiTrace {
  const state: UiTraceState = { route: '', params: {}, screenTitle: null, sheets: [], keyboard: 'closed', focused: null, buttons: [], at: 0 };
  const stack: { id: number; name: string }[] = [];
  let nextId = 1;
  let queued = false;
  const on = level >= 2;
  // A static screen's title is copy; a dynamic one (a torrent page) can be a file name.
  const dynamicRoute = () => state.route.includes('[');
  let rawTitle: { text: string | null; route: string } = { text: null, route: '' };
  const refreshTitle = () => {
    state.screenTitle = dynamicRoute() || rawTitle.route !== state.route ? null : safeLabel(rawTitle.text);
  };

  const changed = () => {
    state.at = now();
    if (queued) return;
    queued = true;
    defer(() => {
      queued = false;
      state.sheets = stack.map((s) => s.name);
      try {
        send(JSON.stringify(state));
      } catch {
        // A tracing problem must never reach the app.
      }
    });
  };

  if (!on) {
    return { setRoute() {}, setTitle() {}, setKeyboard() {}, setFocus() {}, setButtons() {}, openSheet: () => NOOP_CLOSE, snapshot: () => state };
  }
  return {
    setRoute(route, params) {
      state.route = route || '/';
      state.params = redactParams(params);
      refreshTitle();
      changed();
    },
    setTitle(title, route) {
      rawTitle = { text: title ?? null, route };
      refreshTitle();
      changed();
    },
    setKeyboard(open) {
      state.keyboard = open ? 'open' : 'closed';
      changed();
    },
    setFocus(label) {
      state.focused = safeLabel(label);
      changed();
    },
    setButtons(labels) {
      const next = labels.map(safeLabel).filter((l): l is string => !!l && l !== HIDDEN).slice(0, MAX_BUTTONS);
      if (next.join('\n') === state.buttons.join('\n')) return;
      state.buttons = next;
      changed();
    },
    openSheet(name) {
      const id = nextId++;
      stack.push({ id, name });
      changed();
      return () => {
        const i = stack.findIndex((s) => s.id === id);
        if (i >= 0) stack.splice(i, 1);
        changed();
      };
    },
    snapshot: () => ({ ...state, sheets: stack.map((s) => s.name) }),
  };
}

type Native = { debugLevel?: () => number; setUiTrace?: (json: string) => void };
let native: Native | null = null;
try {
  native = Platform.OS === 'android' ? requireOptionalNativeModule<Native>('MaglevDebug') : null;
} catch {
  native = null;
}

/** Read once: the manifest cannot change while the app runs. A native failure means no tracing. */
let levelCache: number | null = null;
function nativeLevel(): number {
  if (levelCache === null) {
    try {
      const v = native?.debugLevel?.();
      levelCache = typeof v === 'number' ? v : 0;
    } catch {
      levelCache = 0;
    }
  }
  return levelCache;
}

let shared: UiTrace | null = null;
let keyboardWatched = false;

/** The app's registry, built on first use with the level the build was made with. */
export function uiTrace(): UiTrace {
  if (!shared) {
    shared = createUiTrace({ level: nativeLevel(), send: (json) => native?.setUiTrace?.(json), now: Date.now });
  }
  return shared;
}

/** True in any pull request build that has debug hooks (level 1 or 2). The debug actions run there. */
export function debugActionsOn(): boolean {
  return nativeLevel() >= 1;
}

/** True in a level 2 build. False everywhere else, which is the cue to skip all tracing work. */
export function uiTraceOn(): boolean {
  return nativeLevel() >= 2;
}

/** Starts watching the keyboard. Called once by the route host, only when tracing is on. */
export function startKeyboardTrace(): void {
  if (!uiTraceOn() || keyboardWatched) return;
  keyboardWatched = true;
  const t = uiTrace();
  Keyboard.addListener('keyboardDidShow', () => t.setKeyboard(true));
  Keyboard.addListener('keyboardDidHide', () => t.setKeyboard(false));
}
