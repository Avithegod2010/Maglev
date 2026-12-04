// Error → action mapping for the torrent detail error banner, and for a debrid job's stop.
// Pure TS: no React import. Unknown codes fall back to the INTERNAL row (a debrid code, to DEBRID_UNKNOWN).

import type { DebridService } from 'maglev-engine';
import { ERROR_ACTION_KIND, debridErrorCopy, type DebridRowActionKind } from '../../utils/debridCopy.ts';

export type ErrorAction = 'freeSpace' | 'move' | 'pickFolder' | 'filesMissing' | 'retry' | 'recheck' | 'none';

export interface ErrorActions {
  message: string;
  primary: ErrorAction;
  secondary?: ErrorAction;
}

const DISK_FULL: ErrorActions = { message: 'Storage full.', primary: 'freeSpace', secondary: 'move' };
const PERMISSION: ErrorActions = { message: "Maglev can't write to this folder.", primary: 'pickFolder' };
const FILES_MISSING: ErrorActions = { message: 'Some files are missing.', primary: 'filesMissing' };
const STORAGE_UNAVAILABLE: ErrorActions = { message: "The SD card isn't there.", primary: 'none', secondary: 'move' };
const NETWORK: ErrorActions = { message: "Can't reach anyone right now.", primary: 'retry' };
const INTERNAL: ErrorActions = { message: 'Something went wrong.', primary: 'retry', secondary: 'recheck' };

/**
 * Maps an engine error code (plus the torrent's pausedBy reason) to a banner message and buttons.
 * `storage_unavailable` is a pause reason, so it wins over the error code. Any code containing
 * TRACKER maps to the NETWORK row. Unknown codes map to INTERNAL.
 */
export function actionsFor(code: string, ctx: { pausedBy?: string | null }): ErrorActions {
  if (ctx.pausedBy === 'storage_unavailable') return { ...STORAGE_UNAVAILABLE };
  if (ctx.pausedBy === 'storage_full') return { ...DISK_FULL };
  if (code === 'DISK_FULL') return { ...DISK_FULL };
  if (code === 'PERMISSION') return { ...PERMISSION };
  if (code === 'FILES_MISSING') return { ...FILES_MISSING };
  if (code === 'NETWORK' || code.includes('TRACKER')) return { ...NETWORK };
  return { ...INTERNAL };
}

// ---- Debrid jobs ----

/** What a stopped debrid job shows: the message and up to two buttons, from the error table (`utils/debridCopy.ts`). */
export interface DebridErrorActions {
  message: string;
  primary: DebridRowActionKind;
  secondary?: DebridRowActionKind;
}

/**
 * Maps a debrid error code to its banner message and buttons. An unknown code reads as `DEBRID_UNKNOWN`. Every code has
 * a way out; the rest of the table's actions (a third button) are on the job's page.
 */
export function debridActionsFor(code: string, service: DebridService, opts: { vpnOnly?: boolean } = {}): DebridErrorActions {
  const copy = debridErrorCopy(code, service, opts);
  const [primary, secondary] = copy.actions.map((a) => ERROR_ACTION_KIND[a]);
  return secondary ? { message: copy.title, primary, secondary } : { message: copy.title, primary };
}
