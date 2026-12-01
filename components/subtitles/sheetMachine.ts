/**
 * The subtitle sheet as a pure state machine. The sheet component only
 * dispatches events and runs the effects for the phase it is in; every rule (default selection, tabs, name taken,
 * errors) lives here so Node tests cover it without rendering.
 *
 *   closed -> notice (first time only) -> searching -> results -> downloading -> saved
 *                                                         |            |-> name-taken -> downloading
 *                                                         |            '-> back to the list (with an error line)
 *                                                         '-> failed (search could not run at all)
 *
 * "The list" is searching or results: the rows are on screen and any of them can be picked, whether or not
 * other sources are still being asked. A pick (downloading, name-taken) runs while the search goes on, and the
 * answers that land meanwhile are kept, so the list is complete when the pick comes back to it.
 */
import { defaultSelection, forLanguage, squash, type RankedSubtitle } from '../../utils/subtitles/rank.ts';
import type { SubtitleCandidate } from '../../utils/subtitles/types.ts';
import type { SubtitleSourceStatus } from '../../utils/subtitles/search.ts';
import type { SaveChoice } from '../../utils/subtitles/naming.ts';
import { parseName, parsedText, parseTyped } from '../../utils/subtitles/parseName.ts';
import { NOTE_MATCHED_BY_NAME, NOTE_MATCHED_BY_TYPED } from '../../utils/subtitles/copy.ts';
import { toFlowError, type FlowError } from './flow.ts';
import { outcomeFromRanked, type HandBack } from '../../utils/subtitles/requests.ts';

export type SheetPhase = 'closed' | 'notice' | 'searching' | 'results' | 'downloading' | 'name-taken' | 'saved' | 'failed';

export interface SheetState {
  phase: SheetPhase;
  /** Language tabs in preference order. */
  languages: string[];
  /** The active tab. */
  language: string;
  /** A language picked from "Other…"; shown as one more tab. */
  extra: string | null;
  ranked: RankedSubtitle[];
  sources: SubtitleSourceStatus[];
  searchDone: boolean;
  /** `providerId:id` of the chosen row, or null. */
  selectedKey: string | null;
  /** True once the user picked a row, so streaming results never move the choice. */
  picked: boolean;
  /** A problem with the search or the last download or save. One sentence, one action. */
  error: FlowError | null;
  /** The choice that found the name taken, so Replace / Keep both knows what to retry. */
  pendingChoice: SaveChoice | null;
  /** Shown to the user after Keep both. */
  keepBothNote: boolean;
  /** The file name that already exists. */
  takenName: string | null;
  /** Set on saved. */
  savedName: string | null;
  savedLang: string | null;
  /** Rows whose download failed in this sheet; Pick another and the default selection skip them. */
  failedKeys: string[];
  /** Every row of the active tab already failed, so Pick another has nothing left. */
  noneLeft: boolean;
  /** Copies .2 to .9 all exist: only Replace or Cancel are offered. */
  copiesFull: boolean;
  /** The typed text the search uses instead of the file name, or null for the file name. Lives only while the sheet is open. */
  searchName: string | null;
  /** The sheet is in its edit mode: the name field, the chips and Search. The list and the Download bar are hidden. */
  editing: boolean;
  /** What is in that field. */
  draft: string;
}

export type SheetEvent =
  /** `editName`: open with the 42 name field already open, holding this text. */
  | { type: 'OPEN'; languages: string[]; needsNotice: boolean; editName?: string }
  | { type: 'NOTICE_CONTINUE' }
  | { type: 'NOTICE_NOT_NOW' }
  | { type: 'SEARCH_UPDATE'; ranked: RankedSubtitle[]; sources: SubtitleSourceStatus[]; done: boolean }
  | { type: 'SEARCH_FAILED'; error: FlowError }
  | { type: 'RETRY_SEARCH' }
  | { type: 'PICK_TAB'; language: string }
  | { type: 'PICK_OTHER'; language: string }
  | { type: 'SELECT'; key: string }
  | { type: 'DOWNLOAD' }
  | { type: 'DOWNLOAD_FAILED'; error: FlowError }
  | { type: 'NAME_TAKEN'; fileName: string }
  | { type: 'COPIES_FULL'; fileName: string }
  | { type: 'PICK_ANOTHER' }
  | { type: 'CHOOSE'; choice: 'replace' | 'keep-both' | 'cancel' }
  | { type: 'SAVED'; fileName: string; language: string }
  | { type: 'EDIT_NAME'; draft: string }
  | { type: 'DRAFT_CHANGE'; draft: string }
  | { type: 'SEARCH_NAME'; detected: string }
  | { type: 'USE_FILE_NAME' }
  /** Back, the backdrop or a drag leaves the name field first. The search and the phase are untouched. */
  | { type: 'CANCEL_EDIT' }
  | { type: 'CLOSE' };

/** One source's copy of a release: `providerId:id`. */
export const candidateKey = (c: Pick<SubtitleCandidate, 'providerId' | 'id'>): string => `${c.providerId}:${c.id}`;
export const rowKey = (r: RankedSubtitle): string => candidateKey(r.candidate);

/**
 * One row of the list: a release, and every source that has it, best first. The first source is the one a
 * download uses; the others are tried in order if it fails.
 */
export interface SheetRow extends RankedSubtitle {
  sources: SubtitleCandidate[];
}

// Copies of one release from different sources share a row. A hearing-impaired copy stays its own row, because the
// preference setting chooses between them.
const releaseKey = (c: SubtitleCandidate): string => [c.language, c.hearingImpaired ? 'hi' : '', squash(c.releaseName)].join('|');

/**
 * Folds rows with the same release name into one, keeping the ranked order: a merged row sits where its best copy
 * ranks, and lists the other copies' sources after it. Nothing a source found is dropped.
 */
export function mergeRows(ranked: readonly RankedSubtitle[]): SheetRow[] {
  const out: SheetRow[] = [];
  const at = new Map<string, SheetRow>();
  for (const r of ranked) {
    const k = releaseKey(r.candidate);
    const had = at.get(k);
    if (had) had.sources.push(r.candidate);
    else {
      const row: SheetRow = { ...r, sources: [r.candidate] };
      at.set(k, row);
      out.push(row);
    }
  }
  return out;
}

/** True when this row holds the copy with this key. A row keeps a choice even when a better copy joins it later. */
export const rowHas = (r: SheetRow, key: string): boolean => r.sources.some((c) => candidateKey(c) === key);

/** The rows are on screen and answer to taps: still searching or done. */
export const showsList = (phase: SheetPhase): boolean => phase === 'searching' || phase === 'results';

/** A pick is running: its download, its save, or the question about a taken name. */
const picking = (phase: SheetPhase): boolean => phase === 'downloading' || phase === 'name-taken';

/** The list phase that matches the search: still searching until every source has answered. */
const listPhase = (s: Pick<SheetState, 'searchDone'>): SheetPhase => (s.searchDone ? 'results' : 'searching');

export const CLOSED: SheetState = {
  phase: 'closed',
  languages: [],
  language: '',
  extra: null,
  ranked: [],
  sources: [],
  searchDone: false,
  selectedKey: null,
  picked: false,
  error: null,
  pendingChoice: null,
  keepBothNote: false,
  takenName: null,
  savedName: null,
  savedLang: null,
  failedKeys: [],
  noneLeft: false,
  copiesFull: false,
  searchName: null,
  editing: false,
  draft: '',
};

/** Tabs: the chosen languages, then the one picked from "Other…" when it isn't among them. */
export function tabsOf(s: Pick<SheetState, 'languages' | 'extra'>): string[] {
  return s.extra && !s.languages.includes(s.extra) ? [...s.languages, s.extra] : s.languages;
}

/** The rows of the active tab, already grouped and ordered, one per release. */
export function rowsOf(s: Pick<SheetState, 'ranked' | 'language'>): SheetRow[] {
  return mergeRows(forLanguage(s.ranked, s.language));
}

/** What the active tab shows: still looking, rows, or nothing found for it. */
export function tabStatus(s: Pick<SheetState, 'ranked' | 'language' | 'searchDone'>): 'searching' | 'rows' | 'nothing' {
  if (rowsOf(s).length > 0) return 'rows';
  return s.searchDone ? 'nothing' : 'searching';
}

/** True when the tab has rows but none is a fingerprint match ("Fits this file"). */
export function nothingFits(s: Pick<SheetState, 'ranked' | 'language'>): boolean {
  const rows = rowsOf(s);
  return rows.length > 0 && !rows.some((r) => r.group === 'fits');
}

/**
 * True when the tab has rows but none is a fingerprint match or a release-name match ("Probably fits"): one line
 * above the list says the timing may be off. With a "Probably fits" row on screen the line stays away.
 */
export function nothingLooksRight(s: Pick<SheetState, 'ranked' | 'language'>): boolean {
  const rows = rowsOf(s);
  return rows.length > 0 && !rows.some((r) => r.group === 'fits' || r.group === 'probably');
}

/** The chosen row, if it is on the active tab. */
export function selectedRow(s: Pick<SheetState, 'ranked' | 'language' | 'selectedKey'>): SheetRow | null {
  const key = s.selectedKey;
  if (!key) return null;
  return rowsOf(s).find((r) => rowHas(r, key)) ?? null;
}

/**
 * True while the Download bar is on screen: on the list (off until a row is chosen), or while a download runs. The
 * edit mode puts Search in its place, and with nothing found there is nothing to download, so no bar.
 */
export function showsDownload(s: SheetState): boolean {
  if (s.phase === 'downloading') return true;
  return showsList(s.phase) && !s.editing && tabStatus(s) !== 'nothing';
}

/** Download is enabled only on the list, outside the edit mode, with a row chosen (and shows a spinner while a download runs). */
export function canDownload(s: SheetState): boolean {
  return showsList(s.phase) && !s.editing && selectedRow(s) !== null;
}

/** The rows of the active tab that did not fail in this sheet. */
function untriedRows(s: Pick<SheetState, 'ranked' | 'language' | 'failedKeys'>): SheetRow[] {
  return rowsOf(s).filter((r) => !s.failedKeys.some((k) => rowHas(r, k)));
}

// The default selection never lands on a row that already failed.
function withDefault(s: SheetState): SheetState {
  if (s.picked) return s;
  const rows = untriedRows(s);
  const at = defaultSelection(rows);
  return { ...s, selectedKey: at === null ? null : rowKey(rows[at]) };
}

/** Errors that come from the save, not from the chosen row: the same row may still be fine. */
const SAVE_STAGE_ERRORS = new Set(['CANT_WRITE', 'NO_SPACE', 'VERIFY_FAILED', 'REPLACE_DENIED', 'missing']);

/** A save-stage error: another source of the same row would fail the same way, so it is not tried. */
export const isSaveStageError = (code: string): boolean => SAVE_STAGE_ERRORS.has(code);

function startSearch(s: SheetState): SheetState {
  return { ...s, phase: 'searching', ranked: [], sources: [], searchDone: false, selectedKey: null, picked: false, error: null, failedKeys: [], noneLeft: false, copiesFull: false };
}

/**
 * Search is allowed only when the typed text has a title. `detected` is the file name's own
 * words in typing form; typing that back is the same as "Use file name" (no typed name, so the fingerprint is used).
 */
export function draftTitleOk(draft: string): boolean {
  return parseTyped(draft).title !== '';
}

/**
 * The words of the name a search runs on, plain form ("Casino Royale (2006)") or typing form ("Casino Royale 2006").
 * The field opens on the plain form, the same text the row shows; `parseTyped` reads it back the same way.
 */
export function searchText(fileName: string, searchName: string | null, typing = false): string {
  return parsedText(searchName ? parseTyped(searchName) : parseName(fileName), typing);
}

/** The one muted line under the results, or null. */
export function searchNote(s: Pick<SheetState, 'searchName'>, fileComplete: boolean): string | null {
  if (!fileComplete) return NOTE_MATCHED_BY_NAME;
  return s.searchName ? NOTE_MATCHED_BY_TYPED : null;
}

export function sheetReducer(s: SheetState, e: SheetEvent): SheetState {
  switch (e.type) {
    case 'OPEN': {
      const languages = e.languages.length > 0 ? e.languages.slice() : ['en'];
      const base: SheetState = { ...CLOSED, languages, language: languages[0], ...(e.editName !== undefined ? { editing: true, draft: e.editName } : {}) };
      return e.needsNotice ? { ...base, phase: 'notice' } : startSearch(base);
    }
    case 'NOTICE_CONTINUE':
      return s.phase === 'notice' ? startSearch(s) : s;
    case 'NOTICE_NOT_NOW':
    case 'CLOSE':
      return CLOSED;
    // The edit mode. Only while there is a search to edit: the list, or nothing found.
    case 'EDIT_NAME':
      return s.phase === 'results' || s.phase === 'searching' ? { ...s, editing: true, draft: e.draft } : s;
    case 'CANCEL_EDIT':
      return s.editing ? { ...s, editing: false, draft: '' } : s;
    case 'DRAFT_CHANGE':
      return s.editing ? { ...s, draft: e.draft } : s;
    case 'SEARCH_NAME': {
      if ((s.phase !== 'results' && s.phase !== 'searching') || !draftTitleOk(s.draft)) return s;
      const typed = parseTyped(s.draft);
      const same = parsedText(typed, true) === e.detected;
      return startSearch({ ...s, searchName: same ? null : s.draft.trim(), editing: false, draft: '' });
    }
    case 'USE_FILE_NAME':
      return s.phase === 'results' || s.phase === 'searching' ? startSearch({ ...s, searchName: null, editing: false, draft: '' }) : s;
    case 'RETRY_SEARCH':
      // Never while a pick runs: its result belongs to the search it was picked from.
      return showsList(s.phase) || s.phase === 'failed' ? startSearch(s) : s;
    case 'SEARCH_UPDATE': {
      // The search goes on during a pick. Its answers are kept, but the pick and the selection stay as they are.
      if (picking(s.phase)) return { ...s, ranked: e.ranked, sources: e.sources, searchDone: e.done };
      if (!showsList(s.phase)) return s;
      return withDefault({ ...s, ranked: e.ranked, sources: e.sources, searchDone: e.done, phase: e.done ? 'results' : 'searching' });
    }
    case 'SEARCH_FAILED':
      return s.phase === 'searching' || s.phase === 'results' ? { ...s, phase: 'failed', error: e.error, searchDone: true } : s;
    case 'PICK_TAB':
    case 'PICK_OTHER': {
      // A tab change clears the selection, so it waits until a running pick is back on the list.
      if (!showsList(s.phase)) return s;
      const next: SheetState = { ...s, language: e.language, extra: e.type === 'PICK_OTHER' ? e.language : s.extra, picked: false, selectedKey: null, error: null, noneLeft: false };
      return withDefault(next);
    }
    case 'SELECT':
      // One pick at a time: a tap while a pick runs is not a second pick. The edit mode hides the rows.
      return showsList(s.phase) && !s.editing ? { ...s, selectedKey: e.key, picked: true, error: null, noneLeft: false } : s;
    case 'PICK_ANOTHER': {
      // The next row that has not failed; none left says so.
      if (!showsList(s.phase)) return s;
      const open = untriedRows(s);
      return open.length > 0
        ? { ...s, selectedKey: rowKey(open[0]), picked: true, error: null, noneLeft: false }
        : { ...s, selectedKey: null, picked: true, error: null, noneLeft: true };
    }
    case 'DOWNLOAD':
      return canDownload(s) ? { ...s, phase: 'downloading', error: null, pendingChoice: null, noneLeft: false } : s;
    case 'DOWNLOAD_FAILED': {
      if (s.phase !== 'downloading') return s;
      const failedKeys = s.selectedKey && !SAVE_STAGE_ERRORS.has(e.error.code) && !s.failedKeys.includes(s.selectedKey) ? [...s.failedKeys, s.selectedKey] : s.failedKeys;
      return { ...s, phase: listPhase(s), error: e.error, keepBothNote: false, failedKeys };
    }
    case 'NAME_TAKEN':
      return s.phase === 'downloading' ? { ...s, phase: 'name-taken', takenName: e.fileName, copiesFull: false } : s;
    case 'COPIES_FULL':
      // After copy 9 there is no free name left, so only Replace or Cancel are offered.
      return s.phase === 'downloading' ? { ...s, phase: 'name-taken', takenName: e.fileName, copiesFull: true, keepBothNote: false } : s;
    case 'CHOOSE':
      // After "belongs to another app", Keep both saves the second copy from the results.
      if (showsList(s.phase) && s.error?.code === 'REPLACE_DENIED' && e.choice === 'keep-both') {
        return { ...s, phase: 'downloading', pendingChoice: 'keep-both', keepBothNote: true, takenName: null, error: null };
      }
      if (s.phase !== 'name-taken') return s;
      if (e.choice === 'cancel') return { ...s, phase: listPhase(s), takenName: null, error: null, copiesFull: false };
      // Nothing left to keep beside: Keep both is not an answer then.
      if (e.choice === 'keep-both' && s.copiesFull) return s;
      return { ...s, phase: 'downloading', pendingChoice: e.choice, keepBothNote: e.choice === 'keep-both', takenName: null, error: null, copiesFull: false };
    case 'SAVED':
      return s.phase === 'downloading' ? { ...s, phase: 'saved', savedName: e.fileName, savedLang: e.language, takenName: null } : s;
    default:
      return s;
  }
}

/**
 * What the sheet hands back to an automatic run it took over, when it closes without a save. Rows found: they wait
 * for a pick, even one that fits, because you saw them and chose none. Every source answered with nothing: none.
 * Nothing yet, or a search that couldn't run: queued, so the runner tries again by its own rules. Null after a save.
 */
export function handBackOf(s: Pick<SheetState, 'phase' | 'ranked' | 'searchDone' | 'languages' | 'searchName'>, fileComplete: boolean): HandBack | null {
  if (s.phase === 'saved' || s.phase === 'closed') return null;
  // A finished file searched by its own name used the fingerprint, so the runner has nothing more to try.
  const fingerprinted = fileComplete && !s.searchName;
  if (s.ranked.length > 0) return { phase: 'needs-pick', otherLang: outcomeFromRanked(s.ranked, s.languages).otherLang, fingerprinted };
  if (s.searchDone && s.phase !== 'failed') return { phase: 'none', fingerprinted };
  return { phase: 'queued', fingerprinted: false };
}

export interface CardWrite {
  state: 'getting' | 'saved' | 'needs-look';
  lang: string;
  file: string;
  savedAt: number;
}

/**
 * What to do with the stored card state when the phase changes: a state to write, 'clear' to forget it (the user
 * cancelled or closed while it was getting), or null for no change.
 */
export function cardStateFor(prev: SheetPhase, next: SheetState, now: number): CardWrite | 'clear' | null {
  if (prev === next.phase) return null;
  if (next.phase === 'downloading' && prev !== 'name-taken') return { state: 'getting', lang: next.language, file: '', savedAt: now };
  if (next.phase === 'saved') return { state: 'saved', lang: next.savedLang ?? next.language, file: next.savedName ?? '', savedAt: now };
  if (showsList(next.phase) && prev === 'downloading' && next.error) return { state: 'needs-look', lang: next.language, file: '', savedAt: now };
  if (picking(prev) && (next.phase === 'closed' || (showsList(next.phase) && !next.error))) return 'clear';
  return null;
}

export { toFlowError };
