/**
 * What the debug actions press. A pull request build (debug level 1 or more) lets a phone agent act with adb instead of
 * tapping, and the actions must go through the same code the screens run, so the screens show it their own handles here:
 *
 *  - every Button, pressable (so icon buttons, chips, rows), switch and tab reports its label and press handler while it
 *    is on screen, so the "press", "sheet" and "undo" actions press the real control (a disabled or loading one has no
 *    handler and is not pressable);
 *  - a screen with a multi-step flow (Add a link, Add multiple links) hands over its own state setters and start function.
 *
 * In the released app and in a build with hooks off, the hooks below are chosen once at load as functions that do
 * nothing, so no screen pays for them and no hook is added or dropped between renders.
 */
import { createContext, useContext, useEffect, useRef } from 'react';
import { debugActionsOn, uiTrace, uiTraceOn } from './uiTrace';

/** True inside a Sheet, Dialog or floating card, so buttons there can be told from the screen's own. */
export const OverlayScope = createContext(false);

export interface DebugButton {
  label: string;
  /** Other names the same control answers to: a row's title for its switch, an accessibility label. */
  alts: string[];
  /** Undefined while the button is disabled or loading. */
  onPress: (() => void) | undefined;
  overlay: boolean;
  /** A switch says what it is now, so the "press" answer can tell what was toggled. */
  checked?: boolean;
}

/** What a debug action can press: one control, whatever number of components reported it. */
export interface PressTarget {
  /** The shortest of its names, which is the one shown in lists. */
  label: string;
  names: string[];
  onPress: () => void;
  overlay: boolean;
  /** Set for a switch: whether it is on now. */
  checked?: boolean;
}

/** Title of the row a switch sits in, so a switch row can be pressed by the text the row shows. */
export const RowTitleScope = createContext<string | null>(null);

// Mount order: the later a button mounted, the more likely it belongs to what is on top.
const buttons: DebugButton[] = [];
let reportQueued = false;

/**
 * The pressable controls, newest first. One control is often reported twice (Button reports its label, and the
 * pressable under it reports its accessibility label, with the same handler), so entries that share a handler are one.
 */
function pressTargets(overlayOnly: boolean): PressTarget[] {
  const out: PressTarget[] = [];
  const byHandler = new Map<() => void, PressTarget>();
  for (let i = buttons.length - 1; i >= 0; i--) {
    const b = buttons[i];
    if (!b.onPress || (overlayOnly && !b.overlay)) continue;
    const names = [b.label, ...b.alts].map((s) => s.trim()).filter(Boolean);
    if (!names.length) continue;
    const seen = byHandler.get(b.onPress);
    if (seen) {
      for (const n of names) if (!seen.names.includes(n)) seen.names.push(n);
      seen.overlay = seen.overlay || b.overlay;
      if (b.checked !== undefined) seen.checked = b.checked;
      continue;
    }
    const t: PressTarget = { label: '', names, onPress: b.onPress, overlay: b.overlay, checked: b.checked };
    byHandler.set(b.onPress, t);
    out.push(t);
  }
  for (const t of out) t.label = t.names.reduce((a, n) => (n.length < a.length ? n : a));
  return out;
}

function reportToTrace(): void {
  if (!uiTraceOn() || reportQueued) return;
  reportQueued = true;
  setTimeout(() => {
    reportQueued = false;
    uiTrace().setButtons(pressTargets(true).map((t) => t.label));
  }, 0);
}

interface DebugButtonExtra {
  alts?: string[];
  checked?: boolean;
}

function useRealDebugButton(label: string, onPress: (() => void) | undefined, extra?: DebugButtonExtra): void {
  const overlay = useContext(OverlayScope);
  const entry = useRef<DebugButton>({ label, alts: extra?.alts ?? [], onPress, overlay, checked: extra?.checked });
  entry.current.label = label;
  entry.current.alts = extra?.alts ?? [];
  entry.current.onPress = onPress;
  entry.current.overlay = overlay;
  entry.current.checked = extra?.checked;
  useEffect(() => {
    const e = entry.current;
    buttons.push(e);
    reportToTrace();
    return () => {
      const i = buttons.indexOf(e);
      if (i >= 0) buttons.splice(i, 1);
      reportToTrace();
    };
  }, []);
  // A label or handler that changes without a mount still changes what the trace lists.
  useEffect(() => reportToTrace(), [label, !!onPress, overlay]);
}

/** Called by Button, the pressable under it, switches and tabs on every render. */
export const useDebugButton: (label: string, onPress: (() => void) | undefined, extra?: DebugButtonExtra) => void = debugActionsOn() ? useRealDebugButton : () => {};

function useRealDebugSwitch(label: string, value: boolean, onChange: (next: boolean) => void, disabled: boolean): void {
  const rowTitle = useContext(RowTitleScope);
  useRealDebugButton(label, disabled ? undefined : () => onChange(!value), { alts: rowTitle ? [rowTitle] : [], checked: value });
}

/** Called by Toggle: the switch can be pressed by its own label or by the title of the row it sits in. */
export const useDebugSwitch: (label: string, value: boolean, onChange: (next: boolean) => void, disabled: boolean) => void = debugActionsOn() ? useRealDebugSwitch : () => {};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The pressable control with exactly this label (any case) or matching it, the most recently mounted first. `overlayOnly` limits it to sheets and dialogs. */
export function findDebugButton(label: string | RegExp, overlayOnly: boolean): PressTarget | null {
  return pressTargets(overlayOnly).find((t) => t.names.some((n) => (typeof label === 'string' ? same(n, label) : label.test(n)))) ?? null;
}

export type PressMatch = { hit: PressTarget } | { hit: null; fits: string[] };

/**
 * The control a name points at: its whole label in any case (newest first), else the one control whose label starts
 * with the text. A prefix that fits several controls gives none and lists them, so a press never lands on a guess.
 */
export function matchPressable(label: string, overlayOnly: boolean): PressMatch {
  const all = pressTargets(overlayOnly);
  const exact = all.find((t) => t.names.some((n) => same(n, label)));
  if (exact) return { hit: exact };
  const q = label.trim().toLowerCase();
  // A row with a handler and a switch shows up as two entries with the same names: that is one control, the newest.
  const prefixed = (q ? all.filter((t) => t.names.some((n) => n.toLowerCase().startsWith(q))) : []).filter((t, i, a) => a.findIndex((u) => u.names.join('\n') === t.names.join('\n')) === i);
  if (prefixed.length === 1) return { hit: prefixed[0] };
  return { hit: null, fits: prefixed.map((t) => t.label) };
}

/** Labels of the pressable controls on sheets and dialogs, newest first. */
export function overlayButtonLabels(): string[] {
  return pressTargets(true).map((t) => t.label);
}

/** Labels of every pressable control on screen, newest first. */
export function pressableButtonLabels(): string[] {
  return pressTargets(false).map((t) => t.label);
}

const controls = new Map<string, () => unknown>();

function useRealDebugControls(name: string, value: unknown): void {
  const ref = useRef(value);
  ref.current = value;
  useEffect(() => {
    const get = () => ref.current;
    controls.set(name, get);
    return () => {
      if (controls.get(name) === get) controls.delete(name);
    };
  }, [name]);
}

/** A screen calls this each render with its current handles; the debug actions read them through [debugControls]. */
export const useDebugControls: (name: string, value: unknown) => void = debugActionsOn() ? useRealDebugControls : () => {};

/** The newest handles a screen gave, or null when that screen is not on screen. */
export function debugControls<T>(name: string): T | null {
  const get = controls.get(name);
  return get ? (get() as T) : null;
}
