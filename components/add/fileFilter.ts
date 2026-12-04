export interface FilterableFile {
  index: number;
  path: string;
  length: number;
}

/** Case-insensitive substring filter across torrent file paths. Returns the original array when blank. */
export function filterTorrentFiles<T extends Pick<FilterableFile, 'path'>>(files: readonly T[], query: string): readonly T[] {
  const q = query.trim().toLowerCase();
  if (!q) return files;
  return files.filter((f) => f.path.toLowerCase().includes(q));
}

/** Adds every file in `visible` to `selected` without disturbing selections outside the current filter. */
export function selectVisibleFiles(
  selected: ReadonlySet<number>,
  visible: readonly Pick<FilterableFile, 'index'>[],
): Set<number> {
  const next = new Set(selected);
  for (const f of visible) next.add(f.index);
  return next;
}

/** Removes every file in `visible` from `selected` without disturbing selections outside the current filter. */
export function deselectVisibleFiles(
  selected: ReadonlySet<number>,
  visible: readonly Pick<FilterableFile, 'index'>[],
): Set<number> {
  const next = new Set(selected);
  for (const f of visible) next.delete(f.index);
  return next;
}

/** Selection state scoped to `visible`, for disabling the All and None buttons accurately. */
export function visibleSelectionFlags(
  selected: ReadonlySet<number>,
  visible: readonly Pick<FilterableFile, 'index'>[],
): { allVisibleSelected: boolean; anyVisibleSelected: boolean } {
  if (visible.length === 0) {
    return { allVisibleSelected: true, anyVisibleSelected: false };
  }
  let allVisibleSelected = true;
  let anyVisibleSelected = false;
  for (const f of visible) {
    if (selected.has(f.index)) {
      anyVisibleSelected = true;
    } else {
      allVisibleSelected = false;
    }
    if (!allVisibleSelected && anyVisibleSelected) break;
  }
  return { allVisibleSelected, anyVisibleSelected };
}
