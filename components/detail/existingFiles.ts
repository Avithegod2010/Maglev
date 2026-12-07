// What the "files already here" sheets say, and the rows of the checking page. Pure: no React, no IO, so
// scripts/test-file-health-ui.js can run it. The screens (ExistingFilesSheet, CheckingFiles) only draw what is built here.
//
// One idea per sheet: a short title, at most one line, short buttons that say what happens, anything more behind
// Details. The same builders serve torrents, file links and videos.

import type { DownloadSnapshot } from 'maglev-engine';
import { existingFile as C, existingFilesCopy as copy } from '../../constants/copy.ts';
import { formatBytes } from '../../constants/format.ts';

/**
 * True once Continue can take over another app's files: it opens Android's folder picker and then reads each file
 * through the folder the person allowed. While false the sheet offers a new folder only and says why, so no button
 * leads nowhere.
 */
export const TAKE_OVER_READY = true;

export type SheetButtonId = 'continue' | 'newFolder' | 'notNow' | 'skip' | 'replace' | 'keep' | 'again' | 'startOver';

export interface SheetButton {
  id: SheetButtonId;
  label: string;
  variant: 'primary' | 'secondary' | 'danger' | 'ghost';
}

/** The one line under the title: an icon and a few words. */
export interface SheetLine {
  icon: 'folder' | 'check' | 'info' | 'close';
  text: string;
}

/** A row in a sheet: a file name with a state, or a part with a bar. */
export interface SheetRow {
  label: string;
  /** `different` shows a cross, `done` a tick, `bar` a bar with `percent`. */
  state: 'different' | 'done' | 'bar';
  percent?: number;
}

export interface ExistingSheet {
  title: string;
  line?: SheetLine;
  rows?: SheetRow[];
  /** A bar under the title, with the words beside it. */
  bar?: { percent: number; text: string };
  /** Closed by default. */
  details?: string;
  buttons: SheetButton[];
}

const b = (id: SheetButtonId, variant: SheetButton['variant']): SheetButton => ({ id, label: copy.buttons[id], variant });

/** The torrent's first sheet: how many of its files are already in the folder. Counts come from names and sizes. */
export function filesHereSheet(
  existing: { files: number; bytes: number; ofBytes: number },
  canContinue: boolean = TAKE_OVER_READY,
): ExistingSheet {
  return {
    title: copy.filesHere.title(existing.files),
    line: { icon: 'folder', text: `${formatBytes(existing.bytes)} of ${formatBytes(existing.ofBytes)}` },
    details: canContinue ? copy.filesHere.detailsContinue : copy.filesHere.detailsNoAccess,
    buttons: canContinue
      ? [b('continue', 'primary'), b('newFolder', 'secondary'), b('notNow', 'ghost')]
      : [b('newFolder', 'primary'), b('notNow', 'ghost')],
  };
}

/** Files that were there and match nothing: Skip them keeps them as they are, Replace downloads them again over them. */
export function differSheet(names: readonly string[], listed = 4, keptAside: readonly string[] = []): ExistingSheet {
  const shown = names.slice(0, listed);
  const rows: SheetRow[] = shown.map((label) => ({ label, state: 'different' }));
  const left = names.length - shown.length;
  if (left > 0) rows.push({ label: copy.differ.more(left), state: 'different' });
  return {
    title: copy.differ.title(names.length),
    // Another app made a file again where Maglev had just taken one over: Maglev's copy went beside it, and this says where.
    line: keptAside.length > 0 ? { icon: 'info', text: copy.differ.keptAside(keptAside.join(', ')) } : undefined,
    rows,
    buttons: [b('skip', 'primary'), b('replace', 'danger'), b('newFolder', 'secondary')],
  };
}

export type CantUseReason = { kind: 'space'; moreBytes: number } | { kind: 'access' } | { kind: 'removed' };

/** Maglev can't use the files: one reason, then a new folder. */
export function cantUseSheet(reason: CantUseReason): ExistingSheet {
  const text =
    reason.kind === 'space' ? copy.cantUse.space(formatBytes(reason.moreBytes)) : reason.kind === 'access' ? copy.cantUse.access : copy.cantUse.removed;
  return { title: copy.cantUse.title, line: { icon: 'info', text }, buttons: [b('newFolder', 'primary'), b('notNow', 'ghost')] };
}

/** A part's rows for a link or video: one per track (picture, sound) or one for the whole file. */
export function partRows(d: DownloadSnapshot): SheetRow[] {
  return (d.existing?.tracks ?? []).map((t) => {
    const percent = t.total > 0 ? Math.min(100, Math.floor((t.done / t.total) * 100)) : 0;
    const label = t.role === 'video' ? C.part.picture : t.role === 'audio' ? C.part.sound : C.part.whole;
    return { label, state: percent >= 100 ? 'done' : 'bar', percent };
  });
}

/** Which button leads on a finished file: a checked one keeps by default; one Maglev can't check asks to download again first. */
export function finishedOrder(d: DownloadSnapshot): ('keep' | 'again')[] {
  return d.existing?.checked ? ['keep', 'again'] : ['again', 'keep'];
}

function finishedLine(d: DownloadSnapshot): string {
  const e = d.existing!;
  const bits = [d.name];
  if (e.checked && e.height) bits.push(C.height(e.height));
  if (e.size) bits.push(formatBytes(e.size));
  return bits.join(' · ');
}

function finishedDetails(d: DownloadSnapshot): string {
  const e = d.existing!;
  if (e.checked) return e.height || e.durationSecs ? C.finished.detailsVideo : C.finished.detailsLink;
  return e.own ? C.finished.detailsOwn : C.finished.detailsOther;
}

/**
 * The sheet for a file link or a video whose wanted name already has a file in the folder: a finished file (Keep file or
 * Download again) or a part of it (Continue or Start over). Null when the download has nothing there.
 */
export function downloadSheet(d: DownloadSnapshot): ExistingSheet | null {
  const e = d.existing;
  if (!e) return null;
  if (e.kind === 'part') {
    return {
      title: C.part.title,
      rows: partRows(d),
      details: e.own ? C.part.details : C.part.detailsOther,
      buttons: [b('continue', 'primary'), b('startOver', 'secondary'), b('notNow', 'ghost')],
    };
  }
  return {
    title: e.checked ? C.finished.titleChecked : C.finished.titleUnchecked,
    line: { icon: e.checked ? 'check' : 'info', text: finishedLine(d) },
    details: finishedDetails(d),
    buttons: [...finishedOrder(d).map((id, i) => b(id, i === 0 ? 'primary' : 'secondary')), b('notNow', 'ghost')],
  };
}

// ---- the checking page, variant A: one row per file ----------------------------------------------------------------

export type CheckRowState = 'ready' | 'different' | 'checking' | 'waiting';

export interface CheckRow {
  index: number;
  name: string;
  bytes: number;
  state: CheckRowState;
  /** 0 to 1, only while `checking`: the file's own bar. */
  fraction?: number;
}

export interface CheckPage {
  /** "2.6 GB of 4.2 GB checked" and the bar's fraction. */
  bar: { fraction: number; text: string };
  rows: CheckRow[];
  /** Files the torrent downloads that weren't there: one folded row, "7 files". */
  notHere: number;
}

/** The last part of a path. */
export function fileLeaf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * The checking page from the files in torrent order and how many bytes the check has read. `here` holds the
 * indices of the files that were already there. librqbit reads the torrent front to back, so a file is done once the
 * read has passed its end, being checked while the read is inside it, and waiting before that. A file in `different`
 * (the verdict is in) shows a cross. Files not in `here` fold into one count.
 */
export function checkingPage(
  files: readonly { index: number; path: string; length: number }[],
  here: readonly number[],
  checkedBytes: number,
  totalBytes: number,
  different: readonly number[] = [],
): CheckPage {
  const inHere = new Set(here);
  const inDifferent = new Set(different);
  const rows: CheckRow[] = [];
  let notHere = 0;
  let offset = 0;
  for (const f of files) {
    const start = offset;
    const end = offset + f.length;
    offset = end;
    if (!inHere.has(f.index)) {
      notHere++;
      continue;
    }
    let state: CheckRowState = checkedBytes >= end ? 'ready' : checkedBytes > start ? 'checking' : 'waiting';
    if (inDifferent.has(f.index)) state = 'different';
    const row: CheckRow = { index: f.index, name: fileLeaf(f.path), bytes: f.length, state };
    if (state === 'checking') row.fraction = f.length > 0 ? Math.min(1, (checkedBytes - start) / f.length) : 0;
    rows.push(row);
  }
  const fraction = totalBytes > 0 ? Math.min(1, Math.max(0, checkedBytes / totalBytes)) : 0;
  return {
    bar: { fraction, text: copy.checking.bar(formatBytes(Math.min(checkedBytes, totalBytes)), formatBytes(totalBytes)) },
    rows,
    notHere,
  };
}
