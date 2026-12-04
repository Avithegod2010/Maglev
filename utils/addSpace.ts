/**
 * Space maths for the Add torrent selection card. Pure: no React, no react-native.
 * Everything is in torrent bytes (what the files weigh), so one bar can hold the whole torrent, the picked part and
 * the room. `admit()` stays the one judge of fits / tight / doesn't fit; this only turns its budget into a length.
 */

import type { AdmissionOutcome } from './admission.ts';

const MB = 1024 * 1024;

/** The most torrent bytes the budget lets in: staging writes every byte twice, so the room is half the budget. */
export function roomBytes(out: Pick<AdmissionOutcome, 'budget'>, stagingFactor: number): number {
  return Math.max(0, Math.floor(out.budget / Math.max(1, stagingFactor)));
}

/** The bar shows only when the whole torrent would not fit, so a torrent that fits never gets a meter. */
export function showLimitBar(totalBytes: number, out: Pick<AdmissionOutcome, 'budget'>, stagingFactor: number): boolean {
  return totalBytes * Math.max(1, stagingFactor) > out.budget;
}

/** How far over the room the selection is, rounded up to a whole MB so unticking that much is always enough. */
export function overBytes(selectedBytes: number, room: number): number {
  return Math.ceil(Math.max(1, selectedBytes - room) / MB) * MB;
}

export interface SizedFile {
  index: number;
  length: number;
}

/**
 * "Biggest first": untick the largest ticked files, one at a time, until the selection fits the room. It stops at one
 * file left, so the button never empties the selection; a single file that is too big on its own stays ticked and
 * the screen still offers Add paused. A tie goes to the lower index so the result is the same every time.
 */
export function untickBiggestUntilFits(files: readonly SizedFile[], selected: ReadonlySet<number>, room: number): Set<number> {
  const next = new Set(selected);
  let bytes = 0;
  const ticked = files.filter((f) => selected.has(f.index));
  for (const f of ticked) bytes += f.length;
  ticked.sort((a, b) => b.length - a.length || a.index - b.index);
  for (const f of ticked) {
    if (bytes <= room || next.size <= 1) break;
    next.delete(f.index);
    bytes -= f.length;
  }
  return next;
}

/** Would unticking this one file alone let the selection fit? Only asked while it does not fit. */
export function fitsWithoutFile(selectedBytes: number, fileBytes: number, room: number, tickedCount: number): boolean {
  return tickedCount > 1 && selectedBytes - fileBytes <= room;
}
