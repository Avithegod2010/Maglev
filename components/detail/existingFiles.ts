// What the "files already here" sheets say, and the rows of the checking page. Pure: no React, no IO, so
// scripts/test-file-health-ui.js can run it. The screens (ExistingFilesSheet, CheckingFiles) only draw what is built here.
//
// One idea per sheet: a short title, at most one line, short buttons that say what happens, anything more behind
// Details. The builders for file links and videos are here too, so the units that wire those downloads only call them.

import { existingFilesCopy as copy } from '../../constants/copy.ts';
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

/** A file link whose finished file is already here. `sampled` is true when 3 slices of it matched the link. */
export function fileDoneSheet(file: { name: string; bytes: number; newName: string; sampled: boolean }): ExistingSheet {
  return {
    title: copy.file.doneTitle,
    line: { icon: file.sampled ? 'check' : 'info', text: `${file.name} · ${formatBytes(file.bytes)}` },
    details: file.sampled ? copy.file.sampled(file.newName) : copy.file.notChecked(file.newName),
    buttons: [b('keep', 'primary'), b('again', 'secondary')],
  };
}

/** A file link with part of its file here, when the server can continue. */
export function filePartSheet(part: { haveBytes: number; totalBytes: number }): ExistingSheet {
  const percent = part.totalBytes > 0 ? Math.min(100, Math.floor((part.haveBytes / part.totalBytes) * 100)) : 0;
  return {
    title: copy.file.partTitle,
    bar: { percent, text: `${formatBytes(part.haveBytes)} of ${formatBytes(part.totalBytes)}` },
    buttons: [b('continue', 'primary'), b('startOver', 'secondary')],
  };
}

/** A video with its own parts here: picture and sound each done or part way, or one bar for a stream. */
export function videoPartsSheet(
  parts: { kind: 'tracks'; picture: number; sound: number } | { kind: 'stream'; done: number; total: number },
): ExistingSheet {
  if (parts.kind === 'stream') {
    const percent = parts.total > 0 ? Math.min(100, Math.floor((parts.done / parts.total) * 100)) : 0;
    return {
      title: copy.file.partTitle,
      bar: { percent, text: copy.video.parts(parts.done, parts.total) },
      buttons: [b('continue', 'primary'), b('startOver', 'secondary')],
    };
  }
  const row = (label: string, percent: number): SheetRow => ({ label, state: percent >= 100 ? 'done' : 'bar', percent });
  return {
    title: copy.file.partTitle,
    rows: [row(copy.video.picture, parts.picture), row(copy.video.sound, parts.sound)],
    buttons: [b('continue', 'primary'), b('startOver', 'secondary')],
  };
}

/** Another app's video with the same name: Maglev can't check it, so Download again leads. */
export function videoOtherAppSheet(file: { name: string; bytes: number; newName: string }): ExistingSheet {
  return {
    title: copy.video.otherAppTitle,
    line: { icon: 'info', text: `${file.name} · ${formatBytes(file.bytes)}` },
    details: copy.video.otherAppDetails(file.newName),
    buttons: [b('again', 'primary'), b('keep', 'secondary')],
  };
}

/** Maglev's own finished video of the same length and quality: "1080p · 9:56". */
export function videoOwnDoneSheet(video: { height: number; seconds: number }): ExistingSheet {
  const m = Math.floor(video.seconds / 60);
  const s = String(Math.floor(video.seconds % 60)).padStart(2, '0');
  return {
    title: copy.file.doneTitle,
    line: { icon: 'check', text: `${video.height}p · ${m}:${s}` },
    buttons: [b('keep', 'primary'), b('again', 'secondary')],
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
