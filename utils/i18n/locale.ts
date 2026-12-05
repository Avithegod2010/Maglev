// Imports nothing from constants/: copy files read the locale while they load.

/** Catalogs that exist. Phase 1 ships English only. */
export const CATALOG_LOCALES: readonly string[] = ['en'];

/**
 * A BCP 47 tag as the phone gives it, cleaned up: "_" becomes "-", a "-u-" extension is dropped, anything empty or
 * unreadable reads as "en".
 */
export function normaliseLocaleTag(tag: unknown): string {
  if (typeof tag !== 'string') return 'en';
  const clean = tag.trim().replace(/_/g, '-').split(/-u-/i)[0];
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(clean) ? clean : 'en';
}

/** The first catalog whose language matches the tag's language part, else English. */
export function pickCatalogLocale(tag: unknown, available: readonly string[] = CATALOG_LOCALES): string {
  const lang = normaliseLocaleTag(tag).split('-')[0].toLowerCase();
  return available.find((l) => l.toLowerCase() === lang) ?? 'en';
}

function deviceTag(): unknown {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

let resolved: string | null = null;

/** The catalog in use. Resolved once, synchronously, so every copy file sees the same answer while it loads. */
export function uiLocale(): string {
  if (resolved === null) resolved = pickCatalogLocale(deviceTag());
  return resolved;
}

/** The locale for numbers and dates. Phase 1 returns what the app has always used, so English output does not move. */
export function formatLocale(): string {
  return 'en-US';
}
