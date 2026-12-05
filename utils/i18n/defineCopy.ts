import { catalogFor } from './catalogs.ts';
import type { FlatCatalog } from './catalogs.ts';
import { PLURAL_CATEGORIES } from './pluralRules.ts';
import { uiLocale } from './locale.ts';
import { info, msg, plural } from './messages.ts';
import type { PluralForms } from './messages.ts';

const registry = new Map<string, unknown>();

/** Every tree given to defineCopy, by namespace, as written in English. The catalog export reads this. */
export function registeredTrees(): ReadonlyMap<string, unknown> {
  return registry;
}

/**
 * Returns a copy of `tree` with its text taken from the active catalog, English where the catalog has no entry for a key.
 * The key of a leaf is the namespace plus its path; an array item is keyed by its `value` field, never its index.
 * English is the source, so for English the tree comes back as it is: no walk, no cost.
 */
export function defineCopy<T>(ns: string, tree: T): T {
  registry.set(ns, tree);
  const catalog = catalogFor(uiLocale());
  return catalog ? localise(ns, tree, catalog) : tree;
}

/** Walks a tree and swaps in catalog text. Exported so the export script can prove its keys match this walk. */
export function localise<T>(ns: string, tree: T, catalog: FlatCatalog): T {
  const walk = (node: unknown, key: string): unknown => {
    if (typeof node === 'string') return catalog[key] ?? node;
    const made = info(node);
    if (made?.kind === 'msg') return msg(catalog[key] ?? made.template);
    if (made?.kind === 'plural') {
      const forms: Record<string, string> = { ...made.forms };
      for (const c of PLURAL_CATEGORIES) {
        const text = catalog[`${key}_${c}`];
        if (text !== undefined) forms[c] = text;
      }
      return plural(forms as PluralForms);
    }
    if (typeof node === 'function' || node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      return node.map((item, i) => {
        if (!item || typeof item !== 'object' || typeof item.value !== 'string') return item;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(item)) out[k] = k === 'value' ? v : walk(v, `${key}.${item.value}.${k}`);
        return out;
      });
    }
    if (node instanceof RegExp) return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) out[k] = walk(v, `${key}.${k}`);
    return out;
  };
  return walk(tree, ns) as T;
}
