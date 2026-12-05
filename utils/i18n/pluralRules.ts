export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

export const PLURAL_CATEGORIES: readonly PluralCategory[] = ['zero', 'one', 'two', 'few', 'many', 'other'];

/**
 * Plural category per language, from CLDR's rules, written out here. Never `Intl.PluralRules`: Hermes has it on some
 * builds and not others, and a plural must read the same on every phone. A language is not shippable until its rule is
 * in this table.
 */
const RULES: Record<string, (n: number) => PluralCategory> = {
  // CLDR "en": one when the number is the integer 1.
  en: (n) => (n === 1 ? 'one' : 'other'),
};

/** The category for `n` in `locale` ("en", "en-US"). A language with no rule yet reads every number as "other". */
export function pluralCategory(locale: string, n: number): PluralCategory {
  const lang = String(locale).split(/[-_]/)[0].toLowerCase();
  const rule = RULES[lang];
  return rule ? rule(n) : 'other';
}
