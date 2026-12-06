/**
 * How long "Removed X · Undo" stays. Android can ask for longer through its accessibility timeout setting
 * (`AccessibilityInfo.getRecommendedTimeoutMillis`, Android only, async). Never shorter than the base. Pure.
 */
export const UNDO_BASE_MS = 5000;

/** The window for a recommended timeout: the larger of it and the base; a missing or unreadable value gives the base. */
export function undoWindowMs(recommended: number | null | undefined, base: number = UNDO_BASE_MS): number {
  return typeof recommended === 'number' && Number.isFinite(recommended) ? Math.max(base, Math.round(recommended)) : base;
}

/** How long a batch's Undo stays: longer than Remove's, because the person has just watched a whole list go in. */
export const BATCH_UNDO_BASE_MS = 8000;

// Android's accessibility timeout, read ahead because the platform call is async and the notice is shown at once.
let recommendedMs: number | null = null;

/** Remembers the platform's recommended timeout (null forgets it). */
export function setRecommendedUndoTimeout(ms: number | null | undefined): void {
  recommendedMs = typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
}

/** The window for a batch's Undo, on the notice and on the Transfers line. Never shorter than `BATCH_UNDO_BASE_MS`. */
export function batchUndoWindowMs(): number {
  return undoWindowMs(recommendedMs, BATCH_UNDO_BASE_MS);
}
