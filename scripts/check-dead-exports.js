#!/usr/bin/env node
// Lists exported symbols that nothing references. Plain Node, no dependencies. Run: npm run check:exports
//
// A symbol counts as dead when its name appears nowhere in the searched code except at its own declaration (a use in the
// same file is a use). Searched: app, components, constants, context, utils, modules, assets, plugins, scripts, index.ts,
// app.json and the config files. A script that reads a source file as text and mentions the name counts as a use, as does
// anything that imports it. Comments do not count.
//
// Not checked: default exports of files under app/ (expo-router loads them by path) and the names expo-router reads from
// route files (ErrorBoundary, unstable_settings). Other default exports are dead when no file imports the module.
// Files app.json lists as plugins are skipped. Exports that are used some way a name search cannot see go in ALLOW below.
const fs = require('fs');
const path = require('path');

const ROOT = process.env.MAGLEV_EXPORTS_ROOT || path.join(__dirname, '..');
const DEF_DIRS = ['app', 'components', 'constants', 'context', 'utils', 'modules', 'assets'];
const REF_DIRS = [...DEF_DIRS, 'plugins', 'scripts'];
const SKIP = new Set(['node_modules', '.git', 'android', 'ios', 'native', '.expo', '.cache']);
const ROUTER_NAMES = new Set(['ErrorBoundary', 'unstable_settings', 'generateStaticParams']);

// "path#name": reason. Every entry needs a reason; an entry that is no longer dead is reported so the list stays honest.
const ALLOW = {
  // ==== PENDING REMOVAL ====================================================================================
  // Dead on dev when this check was added. A separate change deletes these exports; remove each entry with its export.
  'utils/lists/store.ts#getAppliedFile': 'pending removal',
  // ==== USED BY THE NEXT STATS PR ==========================================================================
  // The Stats screen (Forget sheet, All range, heat cards) is built on top of these in its own PR; drop each entry then.
  'utils/stats/index.ts#forgetHistory': 'Stats screen Forget sheet, next PR',
  'utils/stats/slice.ts#asSliceRange': 'Stats screen range tabs, next PR',
  'utils/stats/slice.ts#heatShade': 'Stats screen heat card, next PR',
  'utils/videoSites.ts#BEST_HEIGHT': 'pending removal',
  'components/stats/charts.tsx#Heatmap': 'pending removal',
  'components/stats/charts.tsx#Histogram': 'pending removal',
  'components/stats/pictures.tsx#SPEEDO_FULL_SCALE': 'pending removal',
  'components/stats/pictures.tsx#CargoTrain': 'pending removal',
  'components/stats/pictures.tsx#RouteLine': 'pending removal',
  'components/stats/pictures.tsx#Flap': 'pending removal',
  'components/stats/pictures.tsx#MilestoneTickets': 'pending removal',
  'utils/backup/format.ts#SETTINGS_STORE_KEY': 'pending removal',
  'utils/linkBatch.ts#RowState': 'pending removal',
  // ==== END PENDING REMOVAL ================================================================================
  // ---- Kept on purpose: add entries here, one reason each.
};

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out);
    else if (exts.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p);
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;,{(])\/\/.*$/gm, '$1');
const EXPORT_LIST = /^[ \t]*export\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*['"][^'"]+['"])?\s*;?/gm;
const EXPORT_STAR = /^[ \t]*export\s+\*[^;\n]*;?/gm;

const defFiles = DEF_DIRS.flatMap((d) => walk(path.join(ROOT, d), /\.(tsx?|mjs)$/));
if (fs.existsSync(path.join(ROOT, 'index.ts'))) defFiles.push(path.join(ROOT, 'index.ts'));
const refFiles = [
  ...defFiles,
  ...REF_DIRS.flatMap((d) => walk(path.join(ROOT, d), /\.(tsx?|[mc]?js)$/)),
  ...fs.readdirSync(ROOT).filter((f) => /\.(json|[mc]?js|tsx?)$/.test(f)).map((f) => path.join(ROOT, f)),
];
const appJson = fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8');

// Count every identifier in every searched file, with export lists and re-exports taken out (they name, not use).
const counts = new Map();
const importPaths = []; // every quoted string, to find which modules something imports
for (const f of new Set(refFiles)) {
  if (path.basename(f) === path.basename(__filename)) continue; // its own allow list names every entry
  let t = stripComments(fs.readFileSync(f, 'utf8'));
  for (const m of t.matchAll(/['"]([^'"\n]+)['"]/g)) importPaths.push(m[1].replace(/\.[jt]sx?$/, '').replace(/\/index$/, '')); // './X.tsx' and './X/index.ts' name module X
  t = t.replace(EXPORT_LIST, ' ').replace(EXPORT_STAR, ' ');
  for (const m of t.matchAll(/[A-Za-z_$][\w$]*/g)) counts.set(m[0], (counts.get(m[0]) || 0) + 1);
}

const dead = [];
const seen = new Set();
for (const f of defFiles) {
  const file = rel(f);
  if (appJson.includes('./' + file.replace(/\.[jt]sx?$/, ''))) continue;
  const text = stripComments(fs.readFileSync(f, 'utf8'));
  const found = []; // [name, uses allowed at the declaration]
  for (const m of text.matchAll(/^[ \t]*export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) found.push([m[1], 1]);
  for (const m of text.matchAll(EXPORT_LIST)) {
    if (/\bfrom\b/.test(m[0])) continue; // a re-export: the name is declared in another file
    for (const part of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const [local, exported] = part.replace(/^type\s+/, '').split(/\s+as\s+/);
      found.push([exported || local, exported ? 0 : 1]);
    }
  }
  const isRoute = file.startsWith('app' + path.sep);
  for (const [name, own] of found) {
    if (isRoute && ROUTER_NAMES.has(name)) continue;
    const id = file + '#' + name;
    seen.add(id);
    if ((counts.get(name) || 0) <= own && !(id in ALLOW)) dead.push(id);
    else if ((counts.get(name) || 0) > own && id in ALLOW) dead.push(id + ' (on the allow list but used now: remove the entry)');
  }
  if (/^[ \t]*export\s+default\b/m.test(text) && !isRoute) {
    const base = path.basename(file).replace(/\.[jt]sx?$/, '');
    const mod = base === 'index' ? path.basename(path.dirname(file)) : base;
    const id = file + '#default';
    seen.add(id);
    const imported = importPaths.some((p) => p === mod || p.endsWith('/' + mod));
    if (!imported && !(id in ALLOW)) dead.push(id);
    else if (imported && id in ALLOW) dead.push(id + ' (on the allow list but used now: remove the entry)');
  }
}
for (const id of Object.keys(ALLOW)) if (!seen.has(id)) dead.push(id + ' (on the allow list but no longer exported: remove the entry)');

if (dead.length) {
  console.log(dead.join('\n'));
  console.log('check-exports: ' + dead.length + ' problem(s). Delete the dead export, or add it to ALLOW in scripts/check-dead-exports.js with the reason.');
  process.exit(1);
}
console.log('check-exports: ok (' + seen.size + ' exports in ' + defFiles.length + ' files, ' + Object.keys(ALLOW).length + ' allowed)');
