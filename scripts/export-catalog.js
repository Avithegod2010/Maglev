#!/usr/bin/env node
// Builds locales/en.json (i18next JSON v4) from the copy trees wrapped in defineCopy, and checks that English output
// still matches the frozen snapshot in scripts/fixtures/copy-en-before.json.
//
//   node scripts/export-catalog.js                  write locales/en.json
//   node scripts/export-catalog.js --check          fail when locales/en.json is stale, a key rule breaks, or the snapshot differs
//   node scripts/export-catalog.js --write-snapshot write the snapshot from the copy module as it is now (done once, before copy changes)
//
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const CATALOG = path.join(root, 'locales', 'en.json');
const SNAPSHOT = path.join(__dirname, 'fixtures', 'copy-en-before.json');
const COPY_MODULE = path.join(root, 'constants', 'copy.ts');

// ---------------------------------------------------------------------------------------------
// Snapshot: every export of constants/copy.ts, plain values stored as they are, every function
// stored as a list of { args, out } calls.
// ---------------------------------------------------------------------------------------------

const NUMBER_SAMPLES = [0, 1, 2, 5, 1024, 1e12];
const STRING_SAMPLES = ['3'];
const MAX_COMBOS = 200;

// Functions whose parameters the sampler cannot read from their types (an object parameter) need rows here,
// as arrays of argument lists, keyed by path. The first snapshot needed none.
const HAND_ARGS = {
  'backupCopy.sortFoldersReset': [[[]], [['Movies']], [['Movies', 'Music']], [['a', 'b', 'c']]],
};

const enc = (v) => (v === undefined ? { $: 'undefined' } : v);
const dec = (v) => (v && typeof v === 'object' && !Array.isArray(v) && v.$ === 'undefined' ? undefined : v);

function sampleType(ts, checker, type, optional) {
  const out = [];
  const push = (v) => {
    if (!out.some((x) => Object.is(x, v))) out.push(v);
  };
  const visit = (t) => {
    if (t.isUnion()) return t.types.forEach(visit);
    const f = t.flags;
    if (f & ts.TypeFlags.NumberLiteral) return push(t.value);
    if (f & ts.TypeFlags.StringLiteral) return push(t.value);
    if (f & ts.TypeFlags.BooleanLiteral) return push(checker.typeToString(t) === 'true');
    if (f & ts.TypeFlags.Number) return NUMBER_SAMPLES.forEach(push);
    if (f & ts.TypeFlags.String) return STRING_SAMPLES.forEach(push);
    if (f & ts.TypeFlags.Boolean) return [true, false].forEach(push);
    if (f & ts.TypeFlags.Null) return push(null);
    if (f & ts.TypeFlags.Undefined) return push(undefined);
    throw new Error(`cannot sample type ${checker.typeToString(t)}`);
  };
  visit(type);
  if (optional) push(undefined);
  return out;
}

function argLists(sets) {
  const total = sets.reduce((n, s) => n * s.length, 1);
  if (total <= MAX_COMBOS) {
    let rows = [[]];
    for (const s of sets) rows = rows.flatMap((r) => s.map((v) => [...r, v]));
    return rows;
  }
  // Too many combinations: vary one parameter at a time, the others at their first value.
  const rows = [];
  sets.forEach((s, i) => s.forEach((v) => rows.push(sets.map((t, j) => (j === i ? v : t[0])))));
  return rows;
}

function call(fn, args) {
  try {
    return { out: fn(...args) };
  } catch (e) {
    return { out: { $: 'throws' } };
  }
}

/** Serialises a value. `guide` (a snapshot node) decides which args each function is called with. */
function serialise(value, here, ctx) {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === undefined) return { $: 'undefined' };
  if (value instanceof RegExp) return { $: 'regex', v: String(value) };
  if (typeof value === 'function') return serialiseFunction(value, here, ctx);
  if (Array.isArray(value)) return value.map((v, i) => serialise(v, ctx.child(here, i), ctx));
  const out = {};
  for (const k of Object.keys(value)) out[k] = serialise(value[k], ctx.child(here, k), ctx);
  return out;
}

function serialiseFunction(fn, here, ctx) {
  const lists = ctx.argsFor(fn, here);
  return { $: 'fn', calls: lists.map((args) => ({ args: args.map(enc), ...call(fn, args) })).map((c) => ({ ...c, out: serialiseOut(c.out) })) };
}

function serialiseOut(out) {
  if (out === undefined) return { $: 'undefined' };
  return out;
}

async function loadCopy() {
  return import('../constants/copy.ts');
}

/** Writes the snapshot: argument lists come from the parameter types, read with the TypeScript compiler. */
async function writeSnapshot() {
  const ts = require('typescript');
  const cfgPath = path.join(root, 'tsconfig.json');
  const cfg = ts.getParsedCommandLineOfConfigFile(cfgPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); } });
  const program = ts.createProgram([COPY_MODULE], cfg.options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(COPY_MODULE);
  const moduleSymbol = checker.getSymbolAtLocation(source);

  // Type of each export, walked in step with the runtime value.
  const typeOf = new Map();
  for (const sym of checker.getExportsOfModule(moduleSymbol)) typeOf.set(sym.name, checker.getTypeOfSymbolAtLocation(sym, source));
  const childType = (t, key) => {
    if (!t) return undefined;
    if (typeof key === 'number') return checker.getIndexTypeOfType(t, ts.IndexKind.Number);
    const p = t.getProperty(key);
    return p ? checker.getTypeOfSymbolAtLocation(p, source) : undefined;
  };

  const unsampled = [];
  const typeAt = new Map(); // path -> type
  const pathOf = (parent, key) => (parent === '' ? String(key) : `${parent}${typeof key === 'number' ? `[${key}]` : `.${key}`}`);

  const mod = await loadCopy();
  const ctx = {
    child: (here, key) => ({ path: pathOf(here.path, key), type: here.type ? childType(here.type, key) : undefined }),
    argsFor: (fn, here) => {
      if (HAND_ARGS[here.path]) return HAND_ARGS[here.path];
      const sig = here.type && here.type.getCallSignatures()[0];
      if (!sig) {
        unsampled.push(here.path);
        return [];
      }
      try {
        const sets = sig.getParameters().map((p) => {
          const decl = p.valueDeclaration;
          if (decl && decl.dotDotDotToken) throw new Error('rest parameter');
          const optional = !!decl && (!!decl.questionToken || !!decl.initializer);
          return sampleType(ts, checker, checker.getTypeOfSymbolAtLocation(p, source), optional);
        });
        return argLists(sets);
      } catch (e) {
        unsampled.push(`${here.path} (${e.message})`);
        return [];
      }
    },
  };

  const snapshot = {};
  for (const name of Object.keys(mod).sort()) snapshot[name] = serialise(mod[name], { path: name, type: typeOf.get(name) }, ctx);
  if (unsampled.length) {
    console.error('Functions the sampler cannot call (add rows to HAND_ARGS):');
    for (const u of unsampled) console.error(`  ${u}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
  fs.writeFileSync(SNAPSHOT, `${JSON.stringify(snapshot)}\n`);
  console.log(`wrote ${path.relative(root, SNAPSHOT)}`);
}

/** Calls the current copy with the snapshot's recorded arguments and returns the paths whose output differs. */
async function checkSnapshot() {
  const frozen = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  const mod = await loadCopy();
  const diffs = [];
  let calls = 0;
  let leaves = 0;

  const walk = (expected, actual, p) => {
    if (expected && typeof expected === 'object' && expected.$ === 'fn') {
      if (typeof actual !== 'function') return diffs.push(`${p}: is no longer a function`);
      for (const c of expected.calls) {
        calls++;
        const args = c.args.map(dec);
        const got = serialiseOut(call(actual, args).out);
        if (JSON.stringify(got) !== JSON.stringify(c.out)) diffs.push(`${p}(${JSON.stringify(c.args)}): ${JSON.stringify(c.out)} became ${JSON.stringify(got)}`);
      }
      return;
    }
    if (expected && typeof expected === 'object' && expected.$ === 'regex') {
      leaves++;
      return void (actual instanceof RegExp && String(actual) === expected.v || diffs.push(`${p}: regex changed`));
    }
    if (expected && typeof expected === 'object' && expected.$ === 'undefined') {
      leaves++;
      return void (actual === undefined || diffs.push(`${p}: should be undefined`));
    }
    if (Array.isArray(expected)) {
      if (!Array.isArray(actual) || actual.length !== expected.length) return diffs.push(`${p}: array changed`);
      return expected.forEach((e, i) => walk(e, actual[i], `${p}[${i}]`));
    }
    if (expected && typeof expected === 'object') {
      if (!actual || typeof actual !== 'object') return diffs.push(`${p}: is no longer an object`);
      for (const k of Object.keys(expected)) {
        if (!(k in actual)) diffs.push(`${p}.${k}: missing`);
        else walk(expected[k], actual[k], p ? `${p}.${k}` : k);
      }
      for (const k of Object.keys(actual)) if (!(k in expected)) diffs.push(`${p}.${k}: new key`);
      return;
    }
    leaves++;
    if (expected !== actual) diffs.push(`${p}: ${JSON.stringify(expected)} became ${JSON.stringify(actual)}`);
  };

  const names = Object.keys(frozen);
  for (const n of names) {
    if (!(n in mod)) diffs.push(`${n}: export removed`);
    else walk(frozen[n], mod[n], n);
  }
  for (const n of Object.keys(mod)) if (!(n in frozen)) diffs.push(`${n}: new export (add it to the snapshot only with a deliberate text change)`);
  return { diffs, calls, leaves };
}

// ---------------------------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------------------------

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const placeholders = (s) => new Set([...s.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]));

/** Flattens one registered tree to { key: text } and collects rule violations. */
function flatten(ns, tree, desc, problems) {
  const flat = {};
  const put = (key, text, where) => {
    if (key in flat) problems.push(`duplicate key ${key}`);
    flat[key] = text;
  };
  const segment = (k, where) => {
    if (String(k).includes('.')) problems.push(`${where}: key segment "${k}" has a dot`);
    return String(k);
  };
  const walk = (node, trail) => {
    const here = trail.join('.');
    if (typeof node === 'string') return put(here, node, here);
    if (typeof node === 'number' || typeof node === 'boolean' || node === null || node === undefined) return;
    const info = desc.info(node);
    if (info && info.kind === 'plural') {
      const forms = Object.entries(info.forms);
      for (const need of ['one', 'other']) if (typeof info.forms[need] !== 'string') problems.push(`${here}: plural has no "${need}" form`);
      for (const [form, text] of forms) {
        if (!placeholders(text).has('count')) problems.push(`${here}: plural form "${form}" does not use {{count}}`);
        put(`${here}_${form}`, text, here);
      }
      const sets = forms.map(([, text]) => [...placeholders(text)].sort().join(','));
      if (new Set(sets).size > 1) problems.push(`${here}: plural forms use different placeholders`);
      return;
    }
    if (info && info.kind === 'msg') return put(here, info.template, here);
    if (typeof node === 'function') return; // hand-written function: no catalog entry yet
    if (Array.isArray(node)) {
      node.forEach((item, i) => {
        if (typeof item === 'string') return problems.push(`${here}[${i}]: an array of strings has no stable key; make each one an object with a "value"`);
        if (!item || typeof item !== 'object' || typeof item.value !== 'string') return problems.push(`${here}[${i}]: array item needs a string "value" to key it (never the index)`);
        const base = [...trail, segment(item.value, `${here}[${i}]`)];
        for (const [k, v] of Object.entries(item)) if (k !== 'value') walk(v, [...base, segment(k, here)]);
      });
      return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, [...trail, segment(k, here)]);
  };
  walk(tree, [ns]);
  // A plain key that looks like a plural suffix would collide with the plural export.
  for (const key of Object.keys(flat)) {
    const m = PLURAL_SUFFIX.exec(key);
    if (m && key.slice(0, -m[0].length) in flat) problems.push(`${key} collides with ${key.slice(0, -m[0].length)}`);
  }
  return flat;
}

function nest(flat) {
  const out = {};
  for (const [key, text] of Object.entries(flat)) {
    const parts = key.split('.');
    let o = out;
    parts.slice(0, -1).forEach((p) => {
      if (typeof o[p] === 'string') throw new Error(`key ${key} sits under the text key ${p}`);
      o = o[p] ??= {};
    });
    o[parts[parts.length - 1]] = text;
  }
  return out;
}

function sameTree(a, b, msgs) {
  if (a === b) return true;
  const ia = msgs.info(a);
  const ib = msgs.info(b);
  if (ia || ib) return JSON.stringify(ia) === JSON.stringify(ib);
  if (typeof a !== typeof b || !a || !b || typeof a !== 'object') return false;
  if (a instanceof RegExp) return String(a) === String(b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b && sameTree(a[k], b[k], msgs));
}

function copyFiles() {
  const found = [];
  const skip = new Set(['node_modules', 'i18n', 'assistant', '.expo', 'android', 'ios', 'native', 'modules']);
  const scan = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!skip.has(e.name) && dir !== root) scan(p);
        else if (dir === root && ['constants', 'utils'].includes(e.name)) scan(p);
      } else if (/\.tsx?$/.test(e.name) && /\bdefineCopy\s*\(/.test(fs.readFileSync(p, 'utf8'))) found.push(p);
    }
  };
  scan(root);
  return found;
}

async function build() {
  const files = copyFiles();
  const problems = [];
  const seen = new Map();
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bdefineCopy\s*\(\s*'([^']*)'/g)) {
      if (seen.has(m[1])) problems.push(`namespace "${m[1]}" is used in ${path.relative(root, seen.get(m[1]))} and ${path.relative(root, f)}`);
      else seen.set(m[1], f);
    }
  }
  for (const f of files) await import(f);
  const reg = await import('../utils/i18n/defineCopy.ts');
  const msgs = await import('../utils/i18n/messages.ts');
  const flat = {};
  const localised = [];
  for (const [ns, tree] of [...reg.registeredTrees()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (ns.includes('.')) problems.push(`namespace "${ns}" has a dot`);
    const own = flatten(ns, tree, msgs, problems);
    Object.assign(flat, own);
    localised.push([ns, tree, own]);
  }
  // The walk that swaps in a catalog must use the same keys as this export: feeding it the English catalog has to give the tree back.
  for (const [ns, tree, own] of localised) {
    if (!sameTree(tree, reg.localise(ns, tree, own), msgs)) problems.push(`${ns}: defineCopy's keys do not match the exported keys`);
  }
  return { catalog: nest(flat), flat, problems };
}

/** The layer's own behaviour: interpolation, plural pick, locale tags, and the catalog walk with a made-up language. */
async function layerChecks(fail) {
  const { msg, plural } = await import('../utils/i18n/messages.ts');
  const { interpolate, pickPlural } = await import('../utils/i18n/format.ts');
  const { pluralCategory } = await import('../utils/i18n/pluralRules.ts');
  const { normaliseLocaleTag, pickCatalogLocale, uiLocale, formatLocale } = await import('../utils/i18n/locale.ts');
  const { localise } = await import('../utils/i18n/defineCopy.ts');
  const eq = (name, got, want) => JSON.stringify(got) === JSON.stringify(want) || fail(`layer: ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

  eq('interpolate', interpolate('Adding {{at}} of {{total}}…', { at: 2, total: 5 }), 'Adding 2 of 5…');
  eq('interpolate keeps a missing name', interpolate('Hi {{who}}', {}), 'Hi {{who}}');
  eq('interpolate with spaces', interpolate('{{ n }} MB', { n: 3 }), '3 MB');
  eq('plural en 1', pluralCategory('en', 1), 'one');
  eq('plural en 0/2/1.5', [0, 2, 1.5].map((n) => pluralCategory('en-US', n)), ['other', 'other', 'other']);
  eq('plural unknown language', pluralCategory('xx', 1), 'other');
  eq('pickPlural falls back to other', pickPlural({ other: 'o' }, 'few'), 'o');
  const download = plural({ one: 'Download {{count}} video', other: 'Download {{count}} videos' });
  eq('plural fn', [download(1), download(3)], ['Download 1 video', 'Download 3 videos']);
  eq('msg fn', msg('Added {{name}}.')({ name: 'a.mkv' }), 'Added a.mkv.');
  eq('tag _ and -u-', normaliseLocaleTag('en_US'), 'en-US');
  eq('tag extension dropped', normaliseLocaleTag('ko-KR-u-ca-gregory'), 'ko-KR');
  eq('tag empty/garbage/non-string', [normaliseLocaleTag(''), normaliseLocaleTag('!!'), normaliseLocaleTag(undefined)], ['en', 'en', 'en']);
  eq('catalog pick', [pickCatalogLocale('es-MX'), pickCatalogLocale('en-GB'), pickCatalogLocale('es-MX', ['en', 'es'])], ['en', 'en', 'es']);
  eq('phase 1 locale', [uiLocale(), formatLocale()], ['en', 'en-US']);

  const tree = { a: { t: 'Hello', n: 3, list: [{ value: 'x', title: 'X', description: 'Ex' }], fn: () => 'raw' }, m: msg('Hi {{name}}'), p: plural({ one: '{{count}} cat', other: '{{count}} cats' }) };
  const es = { 'ns.a.t': 'Hola', 'ns.a.list.x.title': 'Equis', 'ns.m': 'Hola {{name}}', 'ns.p_one': '{{count}} gato' };
  const out = localise('ns', tree, es);
  eq('localise leaf, array by value, number, function', [out.a.t, out.a.n, out.a.list[0], out.a.fn()], ['Hola', 3, { value: 'x', title: 'Equis', description: 'Ex' }, 'raw']);
  eq('localise msg', out.m({ name: 'Ana' }), 'Hola Ana');
  eq('localise plural falls back per form', [out.p(1), out.p(2)], ['1 gato', '2 cats']);
  eq('localise leaves the source alone', tree.a.t, 'Hello');
  const rules = async (t) => {
    const problems = [];
    flatten('ns', t, await import('../utils/i18n/messages.ts'), problems);
    return problems.length;
  };
  eq('good tree has no problems', await rules({ a: 'x', p: plural({ one: '{{count}} a', other: '{{count}} b' }), l: [{ value: 'v', t: 'T' }] }), 0);
  eq('array of strings is refused', await rules({ l: ['a'] }), 1);
  eq('array item without value is refused', await rules({ l: [{ t: 'a' }] }), 1);
  eq('dot in a key is refused', await rules({ 'a.b': 'x' }), 1);
  eq('plural without count is refused', await rules({ p: plural({ one: 'a', other: 'b' }) }), 2);
  eq('plural forms with other placeholders are refused', await rules({ p: plural({ one: '{{count}} {{x}}', other: '{{count}}' }) }), 1);
  eq('plain key beside a plural suffix is refused', await rules({ p: plural({ one: '{{count}}', other: '{{count}}' }), p_one: 'x' }), 1);
  eq('duplicate array values are refused', await rules({ l: [{ value: 'v', t: 'a' }, { value: 'v', t: 'b' }] }), 1);
  eq('localise with an empty catalog is English', localise('ns', tree, {}).a.t, 'Hello');
}

const sortedJson = (o) => `${JSON.stringify(o, null, 2)}\n`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--write-snapshot')) return writeSnapshot();

  const { catalog, flat, problems } = await build();
  const text = sortedJson(catalog);
  const check = args.includes('--check');
  let failed = 0;
  const fail = (m) => {
    failed++;
    console.error(`  FAIL ${m}`);
  };

  if (problems.length) problems.forEach((p) => fail(p));
  if (!check) {
    if (problems.length) process.exit(1);
    fs.mkdirSync(path.dirname(CATALOG), { recursive: true });
    fs.writeFileSync(CATALOG, text);
    console.log(`wrote ${path.relative(root, CATALOG)} (${Object.keys(flat).length} keys)`);
    return;
  }

  const committed = fs.existsSync(CATALOG) ? fs.readFileSync(CATALOG, 'utf8') : '';
  if (committed !== text) {
    let old = {};
    try {
      old = JSON.parse(committed || '{}');
    } catch {}
    const oldFlat = {};
    const flatOld = (o, t) => Object.entries(o).forEach(([k, v]) => (typeof v === 'string' ? (oldFlat[[...t, k].join('.')] = v) : flatOld(v, [...t, k])));
    flatOld(old, []);
    const gone = Object.keys(oldFlat).filter((k) => !(k in flat));
    if (gone.length) console.error(`  keys that disappeared from locales/en.json:\n${gone.map((k) => `    ${k}`).join('\n')}`);
    fail('locales/en.json is stale (run: node scripts/export-catalog.js)');
  } else console.log(`  ok   locales/en.json matches the copy files (${Object.keys(flat).length} keys)`);

  const before = failed;
  await layerChecks(fail);
  if (failed === before) console.log('  ok   locale layer behaves (interpolation, plurals, locale tags, catalog walk)');

  const snap = await checkSnapshot();
  if (snap.diffs.length) snap.diffs.slice(0, 40).forEach((d) => fail(`English changed: ${d}`));
  else console.log(`  ok   English output matches the frozen snapshot (${snap.leaves} values, ${snap.calls} function calls)`);

  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
