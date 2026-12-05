/** One catalog: dotted key to text, plural forms as `key_one`, `key_other`. */
export type FlatCatalog = Record<string, string>;

/**
 * The translated catalog for a locale, or null for English (the copy files are the English catalog, so English needs no
 * lookup and costs nothing at start-up). A language adds its import here when it ships.
 */
export function catalogFor(locale: string): FlatCatalog | null {
  switch (locale) {
    default:
      return null;
  }
}
