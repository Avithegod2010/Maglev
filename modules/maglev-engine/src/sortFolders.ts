/**
 * Pure helpers and defaults for "Sort by type" folder names (#225).
 * No React or native module imports so Node tests can import directly.
 */

export const SORT_CATEGORY_IDS = [
  'videos',
  'music',
  'documents',
  'archives',
  'apps',
  'images',
  'other',
] as const;

export type SortCategoryId = (typeof SORT_CATEGORY_IDS)[number];

export type SortByTypeFolders = Record<SortCategoryId, string>;

export interface SortByTypeSettings {
  enabled: boolean;
  folders: SortByTypeFolders;
}

export const DEFAULT_SORT_FOLDERS: SortByTypeFolders = {
  videos: 'Videos',
  music: 'Music',
  documents: 'Documents',
  archives: 'Archives',
  apps: 'Apps',
  images: 'Images',
  other: 'Other',
};

export const DEFAULT_SORT_BY_TYPE: SortByTypeSettings = {
  enabled: false,
  folders: { ...DEFAULT_SORT_FOLDERS },
};

/**
 * Cleans one folder name segment using the same rules as `subfolderName` and Rust's `clean_folder_name`:
 * strips control chars and reserved characters, removes `..`, drops leading dots, caps at 64 chars
 * and 200 UTF-8 bytes so multi-byte emoji stay below filename byte limits.
 */
export function cleanSortFolderName(input: string): string {
  let n = (input ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/:*?"<>|]/g, '');
  while (n.includes('..')) n = n.replace(/\.\./g, '');
  n = n.replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  let out = '';
  let chars = 0;
  let bytes = 0;
  for (const ch of n) {
    const chBytes = encoder ? encoder.encode(ch).length : (ch.codePointAt(0)! > 0xffff ? 4 : ch.codePointAt(0)! > 0x7ff ? 3 : ch.codePointAt(0)! > 0x7f ? 2 : 1);
    if (chars >= 64 || bytes + chBytes > 200) break;
    out += ch;
    chars += 1;
    bytes += chBytes;
  }
  return out.replace(/[. ]+$/, '');
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Sanitizes a raw `sortByType` payload, keeping every valid unique name and resetting any
 * empty or case-insensitively colliding folder back to its default. Guarantees all seven
 * resulting folder names are distinct ignoring case.
 */
export function sanitizeSortByType(raw: unknown): {
  value: SortByTypeSettings;
  resetCategories: SortCategoryId[];
} {
  const src = isPlain(raw) ? raw : {};
  const enabled = src.enabled === true;
  const rawFolders = isPlain(src.folders) ? src.folders : {};
  const vals = {} as SortByTypeFolders;
  const reset = new Set<SortCategoryId>();

  const seenLower: Map<string, SortCategoryId> = new Map();
  for (const id of SORT_CATEGORY_IDS) {
    const rawVal = rawFolders[id];
    const hasField = typeof rawVal === 'string';
    const cleaned = hasField ? cleanSortFolderName(rawVal) : DEFAULT_SORT_FOLDERS[id];
    const lower = cleaned.toLowerCase();
    if (!cleaned || seenLower.has(lower)) {
      reset.add(id);
      vals[id] = DEFAULT_SORT_FOLDERS[id];
    } else {
      seenLower.set(lower, id);
      vals[id] = cleaned;
    }
  }

  // Fixed-point check: if a kept custom name equals the default of any reset category,
  // reset that entry too so no two categories ever share a folder name ignoring case.
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of SORT_CATEGORY_IDS) {
      if (reset.has(id)) continue;
      const lower = vals[id].toLowerCase();
      for (const rId of reset) {
        if (vals[rId].toLowerCase() === lower) {
          reset.add(id);
          vals[id] = DEFAULT_SORT_FOLDERS[id];
          changed = true;
          break;
        }
      }
    }
  }

  return {
    value: { enabled, folders: vals },
    resetCategories: SORT_CATEGORY_IDS.filter((id) => reset.has(id)),
  };
}

export type SortFolderValidation =
  | { ok: true; name: string }
  | { ok: false; reason: 'empty' }
  | { ok: false; reason: 'taken'; takenBy: SortCategoryId; takenName: string };

/**
 * Validates a rename candidate for one type folder against the remaining six folders,
 * ignoring case.
 */
export function validateSortFolderRename(
  id: SortCategoryId,
  raw: string,
  current: SortByTypeFolders,
): SortFolderValidation {
  const cleaned = cleanSortFolderName(raw);
  if (!cleaned) return { ok: false, reason: 'empty' };
  const lower = cleaned.toLowerCase();
  for (const other of SORT_CATEGORY_IDS) {
    if (other === id) continue;
    if (current[other].trim().toLowerCase() === lower) {
      return { ok: false, reason: 'taken', takenBy: other, takenName: current[other] };
    }
  }
  return { ok: true, name: cleaned };
}
