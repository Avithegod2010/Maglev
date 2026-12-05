import { PLURAL_CATEGORIES, pluralCategory } from './pluralRules.ts';
import type { PluralCategory } from './pluralRules.ts';

export type Params = Record<string, string | number>;

/** Fills `{{name}}` placeholders. A name with no value stays as written, so a missing value shows up instead of vanishing. */
export function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** The form for a category, `other` when the language gave no form for it. */
export function pickPlural(forms: Partial<Record<PluralCategory, string>>, category: PluralCategory): string {
  return forms[category] ?? forms.other ?? '';
}

/** One plural message: picks the form for `count` in `locale`, then fills `{{count}}` and any other placeholders. */
export function formatPlural(forms: Partial<Record<PluralCategory, string>>, locale: string, count: number, params?: Params): string {
  return interpolate(pickPlural(forms, pluralCategory(locale, count)), { ...params, count });
}

/** Catalog key of one plural form: `playlist.download` becomes `playlist.download_one`. */
export const pluralKey = (key: string, category: PluralCategory): string => `${key}_${category}`;

export { PLURAL_CATEGORIES };
