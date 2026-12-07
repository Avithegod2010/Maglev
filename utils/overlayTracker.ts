/**
 * Counts the sheets and cards that are open, so something that wants to appear on its own (the star card)
 * can wait until none is. Sheet, Dialog and FloatingSheet report through `useOverlayTracking(visible, kind, testID)`,
 * which also tells the debug trace (level 2 builds only) which sheet is open, so no screen has to.
 */
import { useEffect } from 'react';
import { sheetName, uiTrace, uiTraceOn } from './debug/uiTrace';

let open = 0;

export function anyOverlayOpen(): boolean {
  return open > 0;
}

export function useOverlayTracking(visible: boolean, kind: 'sheet' | 'dialog' | 'card' = 'sheet', testID?: string): void {
  useEffect(() => {
    if (!visible) return;
    open += 1;
    const untrace = uiTraceOn() ? uiTrace().openSheet(sheetName(kind, testID)) : undefined;
    return () => {
      open = Math.max(0, open - 1);
      untrace?.();
    };
  }, [visible, kind, testID]);
}
