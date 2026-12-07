#!/usr/bin/env node
// Drift check across the native bridge. Plain Node, no dependencies. Run: npm run check:bridge
//
//  (a) Every Kotlin `external fun` has a Rust JNI symbol Java_<package>_<Class>_<name>, and every Rust symbol has one.
//  (b) Every Function("x") / AsyncFunction("x") the Kotlin modules declare is used in the TypeScript that talks to native
//      code: modules/maglev-engine/src plus any file that calls requireOptionalNativeModule (utils/lists, utils/watch ...).
//  (c) Every native method that TypeScript calls (on a requireOptionalNativeModule object, on the browser view ref, and
//      through the callNative-style wrappers) is declared in Kotlin. Calls with a computed name are not seen.
//  (d) The mock engine needs no check of its own: MaglevMockEngine and MaglevEngineBridge both declare
//      `implements MaglevEngineApi`, so tsc (npm run typecheck) already fails when either one lacks a method.
//  (e) No single Kotlin module method declares more than 30 DSL entries (the JVM 64 KB method limit).
//
// MAGLEV_BRIDGE_ROOT points the script at another copy of the repository (used to prove it fails on a broken tree).
const fs = require('fs');
const path = require('path');

const ROOT = process.env.MAGLEV_BRIDGE_ROOT || path.join(__dirname, '..');
const KOTLIN = path.join(ROOT, 'modules/maglev-engine/android/src/main/java');
const RUST = path.join(ROOT, 'native/maglev-core/src');
const TS = path.join(ROOT, 'modules/maglev-engine/src');
const SKIP = new Set(['node_modules', '.git', 'android', 'ios', 'native', 'docs', 'scripts', '.expo', '.cache', 'dist', 'build']);

function walk(dir, ext, out = [], skip = null) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip && skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out, skip);
    else if (ext.test(e.name)) out.push(p);
  }
  return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');
const rel = (p) => path.relative(ROOT, p);
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const mangle = (s) => s.replace(/_/g, '_1');

const problems = [];
const ktFiles = walk(KOTLIN, /\.kt$/);

// (a) JNI
const ktJni = new Map(); // symbol -> where
for (const f of ktFiles) {
  const t = read(f);
  const pkg = (t.match(/^package\s+([\w.]+)/m) || [])[1];
  if (!pkg || !/external\s+fun\s/.test(t)) continue;
  const re = /external\s+fun\s+(\w+)/g;
  let m;
  while ((m = re.exec(t))) {
    const cls = [...t.slice(0, m.index).matchAll(/^\s*(?:\w+\s+)*(?:object|class)\s+(\w+)/gm)].pop();
    if (!cls) { problems.push(rel(f) + ': external fun ' + m[1] + ' is not inside an object or class'); continue; }
    const sym = 'Java_' + pkg.split('.').map(mangle).join('_') + '_' + mangle(cls[1]) + '_' + mangle(m[1]);
    ktJni.set(sym, rel(f) + ':' + lineOf(t, m.index) + ' ' + cls[1] + '.' + m[1]);
  }
}
const rsJni = new Map();
for (const f of walk(RUST, /\.rs$/)) {
  const t = read(f);
  for (const m of t.matchAll(/\bfn\s+(Java_\w+)/g)) rsJni.set(m[1], rel(f) + ':' + lineOf(t, m.index));
}
for (const [sym, where] of ktJni) if (!rsJni.has(sym)) problems.push(where.split(' ')[0] + ': ' + where.split(' ')[1] + ' has no Rust symbol ' + sym);
for (const [sym, where] of rsJni) if (!ktJni.has(sym)) problems.push(where + ': Rust symbol ' + sym + ' has no Kotlin external fun');

// (b) Expo module functions used from TypeScript
const tsFiles = [...new Set([
  ...walk(TS, /\.tsx?$/),
  ...walk(ROOT, /\.tsx?$/, [], SKIP).filter((f) => /require(?:Optional)?Native(?:Module|ViewManager)/.test(read(f))),
])];
const tsText = tsFiles.map(read).join('\n');
const expoFns = new Map();
for (const f of ktFiles) {
  const t = read(f);
  for (const m of t.matchAll(/\b(?:Async)?Function\("(\w+)"/g)) expoFns.set(m[1], rel(f) + ':' + lineOf(t, m.index));
}
for (const [name, where] of expoFns) {
  if (!new RegExp('\\b' + name + '\\b').test(tsText)) problems.push(where + ': module function ' + name + ' is never used in modules/maglev-engine/src');
}

// (c) Methods the TypeScript side calls on the native module or the browser view
// Wrappers that forward a method name to native: callNative('x'), callNativeRecovering('x'), updateCall('x'), and the
// engine's string dispatcher route('x'). A generic argument (possibly nested or multi-line) may sit before the paren.
const CALL_WRAPPERS = /\b(?:\w*[cC]all\w*|route)\s*(?:<[^'"`;]*?>)?\s*\(\s*['"](\w+)['"]/g;
const MEMBER = /\b(?:Native|NativeModule|native|nativeRef\.current|mod\(\))\??\.(\w+)/g; // Native.x(, NativeModule?.x, nativeRef.current?.x(, mod()?.x(
const IGNORED = new Set(['addListener', 'removeListeners', 'removeAllListeners', 'emit']);
const tsCalls = new Map();
for (const f of tsFiles) {
  const t = read(f);
  for (const re of [CALL_WRAPPERS, MEMBER]) {
    for (const m of t.matchAll(re)) {
      if (!IGNORED.has(m[1]) && !tsCalls.has(m[1])) tsCalls.set(m[1], rel(f) + ':' + lineOf(t, m.index));
    }
  }
}
for (const [name, where] of tsCalls) if (!expoFns.has(name)) problems.push(where + ': TypeScript calls native method ' + name + ' but no Kotlin module declares it');

// (e) The JVM caps one method at 64 KB, and the Expo DSL inlines every Function/AsyncFunction/View entry into the method
//     that declares it (definition() or a ModuleDefinitionBuilder extension). Past that, Build APK fails with "Method too
//     large". Each group may declare at most MAX_DSL_ENTRIES; move entries into another extension when one is full.
const MAX_DSL_ENTRIES = 30;
const DSL_START = /ModuleDefinition\s*\{|fun\s+ModuleDefinitionBuilder\.(\w+)\s*\(/g;
const DSL_ENTRY = /\b(?:Async)?Function\s*\(\s*"|\bView\s*\(|\bProperty\s*\(\s*"|\bEvents\s*\(/g;
let dslLargest = { count: 0, where: '' };
for (const f of ktFiles) {
  const t = read(f);
  const starts = [...t.matchAll(DSL_START)];
  starts.forEach((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : t.length;
    const count = (t.slice(m.index, end).match(DSL_ENTRY) || []).length;
    const where = rel(f) + ':' + lineOf(t, m.index) + ' ' + (m[1] || 'definition()');
    if (count > dslLargest.count) dslLargest = { count, where };
    if (count > MAX_DSL_ENTRIES) problems.push(where + ': ' + count + ' module entries in one method (max ' + MAX_DSL_ENTRIES + '); split it so the class stays under the JVM 64 KB method limit');
  });
}

if (problems.length) {
  console.log(problems.join('\n'));
  console.log('check-bridge: ' + problems.length + ' mismatch(es)');
  process.exit(1);
}
console.log('check-bridge: ok (' + ktJni.size + ' JNI symbols, ' + expoFns.size + ' module functions, ' + tsCalls.size + ' native methods called from TypeScript, largest module group ' + dslLargest.count + ' entries at ' + dslLargest.where + ')');
