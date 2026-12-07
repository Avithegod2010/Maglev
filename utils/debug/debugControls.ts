/**
 * What the debug actions press. A pull request build (debug level 1 or more) lets a phone agent act with adb instead of
 * tapping, and the actions must go through the same code the screens run, so the screens show it their own handles here:
 *
 *  - every Button reports its label and press handler while it is on screen, so the "sheet" and "undo" actions press the
 *    real button (a disabled or loading one has no handler and is not pressable);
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
  /** Undefined while the button is disabled or loading. */
  onPress: (() => void) | undefined;
  overlay: boolean;
}

// Mount order: the later a button mounted, the more likely it belongs to what is on top.
const buttons: DebugButton[] = [];
let reportQueued = false;

function reportToTrace(): void {
  if (!uiTraceOn() || reportQueued) return;
  reportQueued = true;
  setTimeout(() => {
    reportQueued = false;
    uiTrace().setButtons(buttons.filter((b) => b.overlay && b.onPress).map((b) => b.label));
  }, 0);
}

function useRealDebugButton(label: string, onPress: (() => void) | undefined): void {
  const overlay = useContext(OverlayScope);
  const entry = useRef<DebugButton>({ label, onPress, overlay });
  entry.current.label = label;
  entry.current.onPress = onPress;
  entry.current.overlay = overlay;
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

/** Called by Button on every render. */
export const useDebugButton: (label: string, onPress: (() => void) | undefined) => void = debugActionsOn() ? useRealDebugButton : () => {};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The pressable button with this label (or matching it), the most recently mounted first. `overlayOnly` limits it to sheets and dialogs. */
export function findDebugButton(label: string | RegExp, overlayOnly: boolean): DebugButton | null {
  for (let i = buttons.length - 1; i >= 0; i--) {
    const b = buttons[i];
    if (b.onPress && (!overlayOnly || b.overlay) && (typeof label === 'string' ? same(b.label, label) : label.test(b.label))) return b;
  }
  return null;
}

/** Labels of the pressable buttons on sheets and dialogs, newest first. */
export function overlayButtonLabels(): string[] {
  return buttons.filter((b) => b.overlay && b.onPress).map((b) => b.label).reverse();
}

/** Labels of every pressable button on screen, newest first. */
export function pressableButtonLabels(): string[] {
  return buttons.filter((b) => b.onPress).map((b) => b.label).reverse();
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
