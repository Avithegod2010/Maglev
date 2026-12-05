// Everything the screens take from the app itself: words, colours, fonts, icons, formatters and the tab bar.
// Node 22.18+ strips TypeScript types, so the app's .ts modules import as they are. Words that live inline
// in a .tsx file are read with `inline()`, which fails the render when the app no longer says them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';

// The app imports its own .ts files without an extension (Metro resolves them); Node needs it spelled out.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith('.') && !path.extname(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});

export const RENDER = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const ROOT = path.resolve(RENDER, '..', '..');

const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const [copy, theme, icons, format, rates, tabPrefs, tabGlyphs, subs, hardening, transfers, debrid, mark] = await Promise.all([
  load('constants/copy.ts'),
  load('constants/theme.ts'),
  load('components/icons.generated.ts'),
  load('constants/format.ts'),
  load('utils/rates.ts'),
  load('components/tabs/tabPrefs.ts'),
  load('components/tabs/tabGlyphs.ts'),
  load('utils/subtitles/copy.ts'),
  load('utils/browser/hardening.ts'),
  load('components/transfers/model.ts'),
  load('constants/debridAddCopy.ts'),
  load('components/brand/markPaths.ts'),
]);

export { copy, format, rates, subs, hardening, transfers, debrid };

/** The Maglev mark as the header draws it (components/brand/markPaths.ts). */
export const markSvg = (cls = 'mark') =>
  `<svg class=${cls} viewBox="${mark.MARK_VIEWBOX}" xmlns="http://www.w3.org/2000/svg"><path d="${mark.MARK_LINES}" fill="${mark.MARK_CYAN}"/><path d="${mark.MARK_BODY}" fill="${mark.MARK_LIME}" fill-rule="evenodd"/><path d="${mark.MARK_RAILS}" fill="${mark.MARK_CYAN}"/></svg>`;

/** The default look of a new install: OLED dark with the lime accent. */
export const colors = theme.buildColors(theme.DEFAULT_MODE, theme.DEFAULT_ACCENT);
export const { radius, spacing } = theme;

/**
 * A string that sits inline in a component. Returns it unchanged when `file` still contains it
 * (as a quoted literal, JSX text or template text), and throws otherwise, so a renamed button
 * cannot linger in the store set.
 */
const cache = new Map();
export function inline(file, text) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const src = cache.get(file);
  const forms = [`'${text}'`, `"${text}"`, `>${text}<`, `\`${text}`, `${text}\``, `>${text}\n`, ` ${text}<`];
  if (!forms.some((f) => src.includes(f)) && !src.includes(text)) {
    throw new Error(`${file} no longer contains "${text}". Update the screen template.`);
  }
  return text;
}

/** Same as `inline`, for the value of a `key: 'value'` entry, so the template names the key, not the words. */
export function inlineKey(file, key, pattern = `${key}:\\s*'([^']+)'`) {
  if (!cache.has(file)) cache.set(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const m = new RegExp(pattern).exec(cache.get(file));
  if (!m) throw new Error(`${file} has no ${key}. Update the screen template.`);
  return m[1];
}

/** Icons of features still on a branch (data.json `pending.icons`); the app's own path wins once it lands. */
export const PENDING_ICONS = JSON.parse(fs.readFileSync(path.join(RENDER, 'data.json'), 'utf8')).pending.icons;

/** Pixelarticons path data, as the app draws it (components/icons.generated.ts, plus the tab glyphs at rest). */
export function iconPath(name) {
  const d = icons.ICON_PATHS[name];
  if (d) return d;
  const g = tabGlyphs.TAB_GLYPHS?.[name];
  if (g) return g.parts.map((p) => p.d).join('');
  if (PENDING_ICONS[name]) return PENDING_ICONS[name];
  throw new Error(`no icon "${name}" in components/icons.generated.ts`);
}

/** An inline SVG icon, `size` dp square, in the current text colour. */
export const icon = (name, size = 24, extra = '') =>
  `<i class="px" style="width:${size}px;height:${size}px"${extra}><svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="${iconPath(name)}" fill="currentColor"/></svg></i>`;

/** The tab bar a new install shows (components/tabs/tabPrefs.ts), with labels and icons from app/(tabs)/_layout.tsx. */
const layout = fs.readFileSync(path.join(ROOT, 'app/(tabs)/_layout.tsx'), 'utf8');
const TABS = Object.fromEntries([...layout.matchAll(/(\w+): tab\('(\w+)', '([^']+)', '([^']+)'/g)].map((m) => [m[2], { title: m[3], icon: m[4] }]));
export function tabBar(active, { show = [] } = {}) {
  const prefs = tabPrefs.defaultTabPrefs();
  prefs.hidden = prefs.hidden.filter((id) => !show.includes(id));
  const ids = tabPrefs.visibleTabs(prefs, { assistantEnabled: false });
  return ids.map((id) => {
    const t = TABS[id];
    if (!t) throw new Error(`no tab ${id} in app/(tabs)/_layout.tsx`);
    return { id, ...t, on: id === active };
  });
}

/** App font files (the Clean font style: Inter for text, Silkscreen for the wordmark). */
const FONT_DIR = path.join(ROOT, 'node_modules', '@expo-google-fonts');
export const fontFaces = () =>
  [
    ['Inter', 400, 'inter/400Regular/Inter_400Regular.ttf'],
    ['Inter', 500, 'inter/500Medium/Inter_500Medium.ttf'],
    ['Inter', 600, 'inter/600SemiBold/Inter_600SemiBold.ttf'],
    ['Inter', 700, 'inter/700Bold/Inter_700Bold.ttf'],
    ['Silkscreen', 400, 'silkscreen/400Regular/Silkscreen_400Regular.ttf'],
  ]
    .map(([f, w, p]) => {
      const file = path.join(FONT_DIR, p);
      if (!fs.existsSync(file)) throw new Error(`missing font ${file}: run npm install in the repo first`);
      return `@font-face{font-family:${f};font-weight:${w};src:url(${pathToFileURL(file).href})}`;
    })
    .join('\n');

export const asset = (name) => pathToFileURL(path.join(RENDER, 'assets', name)).href;
