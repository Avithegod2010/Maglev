/**
 * Builds the resources the filter engine needs for `$redirect` rules and scriptlets, so they ship in the APK and never
 * come from a list host.
 *
 *   node scripts/build-filter-resources.js                write modules/maglev-engine/android/src/main/assets/filter-resources.json
 *   node scripts/build-filter-resources.js <file>         write to <file> instead
 *   node scripts/build-filter-resources.js --update-lock  after moving the uBO pin: record the new scriptlet file hashes
 *
 * The output is adblock-rust's own `[Resource]` JSON (`name`, `aliases`, `kind`, base64 `content`, `dependencies`,
 * `permission`), read by `nativeFiltersResources`. Sources, all pinned in scripts/filter-resources.lock.json:
 *
 *  - uBlock Origin's redirect resources: the files in src/web_accessible_resources, named and aliased by
 *    src/js/redirect-resources.js (the `noop.js`, `1x1.gif`, `google-analytics_ga.js` a `$redirect=` rule names).
 *    That file is read as text and never run. Entries that need a template (`params`) or carry `requiresTrust` are left
 *    out: a redirect can't be privileged.
 *  - uBlock Origin's scriptlets (`set-constant`, `abort-on-property-read`, `json-prune`, ...): an ES module graph rooted
 *    at src/js/resources/scriptlets.js, where each scriptlet is a plain function registered with its name, aliases,
 *    helper functions and `requiresTrust`. The files are fetched at the pinned commit, each checked against its SHA-256
 *    in the lock, and imported by a child Node that may only read that folder (no network, no writes, no processes).
 *    Each scriptlet becomes a resource holding the function's source. adblock-rust sees a resource that starts with
 *    `function name(` and injects it as `name("arg1", "arg2")` with every argument JSON-quoted, after the helpers it
 *    names in `dependencies`, each call in its own try/catch. That is the way Brave turns the same files into resources.
 *  - brave/adblock-resources `dist/resources.json`: Brave's own scriptlets, already in this shape.
 *
 * Licences: uBlock Origin is GPL-3.0 (Maglev's licence); brave/adblock-resources is MPL-2.0, which MPL-2.0 section 3.3
 * allows inside a GPL-3.0 work. Both are named in About (scripts/gen-licenses.js).
 */
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const url = require('url');

const LOCK_PATH = path.join(__dirname, 'filter-resources.lock.json');
const LOCK = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
const UPDATE_LOCK = process.argv.includes('--update-lock');
const OUT = process.argv.slice(2).find((a) => !a.startsWith('--')) || path.join(__dirname, '..', 'modules/maglev-engine/android/src/main/assets/filter-resources.json');

const UBO_RAW = `https://raw.githubusercontent.com/gorhill/uBlock/${LOCK.ubo.commit}/src`;
const BRAVE_RAW = `https://raw.githubusercontent.com/brave/adblock-resources/${LOCK.brave.commit}`;
const MAX_FILE = 1024 * 1024;

const MIME = {
  js: 'application/javascript',
  gif: 'image/gif',
  png: 'image/png',
  css: 'text/css',
  html: 'text/html',
  json: 'application/json',
  txt: 'text/plain',
  xml: 'text/xml',
  mp3: 'audio/mp3',
  mp4: 'video/mp4',
};

async function get(url, binary) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Maglev build' }, redirect: 'follow' });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_FILE * 4) throw new Error('too large');
      return binary ? buf : buf.toString('utf8');
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw new Error(`${url}: ${last && last.message}`);
}

/**
 * Entries of uBO's redirect-resources.js, read as text: `[ 'name', { alias: 'a' | [ 'a', 'b' ], data: 'text', ... } ],`.
 * Returns `[{name, aliases, trusted, template}]`.
 */
function parseRedirectIndex(text) {
  const out = [];
  const start = text.indexOf('export default new Map([');
  if (start < 0) throw new Error('redirect-resources.js has a shape this script does not know');
  const re = /\[\s*'([^']+)'\s*,\s*\{([\s\S]*?)\}\s*\]/g;
  re.lastIndex = start;
  let m;
  while ((m = re.exec(text))) {
    const body = m[2].replace(/\/\/[^\n]*/g, '');
    const aliases = [];
    const one = /alias:\s*'([^']+)'/.exec(body);
    const many = /alias:\s*\[([\s\S]*?)\]/.exec(body);
    if (many) for (const a of many[1].matchAll(/'([^']+)'/g)) aliases.push(a[1]);
    else if (one) aliases.push(one[1]);
    out.push({ name: m[1], aliases, trusted: /requiresTrust:\s*true/.test(body), template: /params:/.test(body) });
  }
  if (out.length < 20) throw new Error(`only ${out.length} redirect entries found: the file's shape changed`);
  return out;
}

const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : 'txt');

/** The permission bit a privileged scriptlet needs. Must equal `TRUSTED` in native/maglev-core/src/filters/mod.rs. */
const TRUSTED_BIT = 1;
const SCRIPTLET_ROOT = 'js/resources/scriptlets.js';
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** The relative modules a file imports: `import './x.js';` and `import { a } from '../y.js';` (one line or several). */
function importsOf(text) {
  const out = [];
  const re = /^\s*(?:import\s+['"](\.[^'"]+)['"]|(?:import|export)\b[^;]*?\bfrom\s+['"](\.[^'"]+)['"])/gm;
  for (const m of text.matchAll(re)) out.push(m[1] || m[2]);
  return out;
}

/**
 * Fetches uBO's scriptlet module graph at the pinned commit into `dir`, following imports from scriptlets.js. Every file
 * must carry the SHA-256 the lock has for it, and the lock must name exactly the files the graph has: a file that
 * changed or appeared under the same commit is refused before anything imports it. Returns `{path: sha256}`.
 */
async function fetchScriptletSources(dir) {
  const pinned = LOCK.ubo.scriptlets || {};
  const hashes = {};
  const want = [SCRIPTLET_ROOT];
  while (want.length) {
    const rel = want.shift();
    if (hashes[rel]) continue;
    if (!/^js\/[\w./-]+\.js$/.test(rel) || rel.split('/').includes('..')) throw new Error(`uBO scriptlets import ${rel}, outside src/js`);
    const text = await get(`${UBO_RAW}/${rel}`);
    hashes[rel] = sha256(text);
    if (!UPDATE_LOCK && pinned[rel] !== hashes[rel]) {
      throw new Error(`${rel} does not match its SHA-256 in filter-resources.lock.json (after moving the uBO pin on purpose, run with --update-lock)`);
    }
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
    for (const imp of importsOf(text)) want.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), imp)));
  }
  const extra = Object.keys(pinned).filter((k) => !hashes[k]);
  if (!UPDATE_LOCK && extra.length) throw new Error(`the lock names files the scriptlet graph no longer imports: ${extra.join(', ')}`);
  return hashes;
}

/**
 * Runs in a child Node that may read only the fetched folder: it imports uBO's module graph and prints each registered
 * scriptlet's details with its function's source.
 */
const EXTRACT = `
const { builtinScriptlets } = await import(process.argv[1]);
process.stdout.write(JSON.stringify(builtinScriptlets.map((s) => ({
  name: s.name,
  aliases: Array.isArray(s.aliases) ? s.aliases : [],
  dependencies: Array.isArray(s.dependencies) ? s.dependencies : [],
  world: s.world || 'MAIN',
  requiresTrust: s.requiresTrust === true,
  code: typeof s.fn === 'function' ? s.fn.toString() : '',
}))));
`;

function readScriptlets(dir) {
  const root = url.pathToFileURL(path.join(dir, SCRIPTLET_ROOT)).href;
  const out = execFileSync(
    process.execPath,
    ['--permission', `--allow-fs-read=${dir}${path.sep}*`, '--input-type=module', '-e', EXTRACT, root],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: dir, env: {}, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const list = JSON.parse(out);
  if (!Array.isArray(list) || list.length < 50) throw new Error(`only ${Array.isArray(list) ? list.length : 0} uBO scriptlets found: the module graph changed shape`);
  return list;
}

/** adblock-rust calls a resource as a function only when its text starts like this (its own pattern). */
const functionName = (code) => (/^function\s+([^(){}\s]+)\s*\(/.exec(code) || [])[1] || null;

/**
 * A scriptlet that talks to the extension itself (its messaging, tabs or storage) has nothing to talk to in a WebView.
 * The optional `self.chrome?.dom` lookup one helper makes is not that: it falls back to `shadowRoot`.
 */
const EXTENSION_ONLY = /\bvAPI\b|\b(?:chrome|browser)\.(?:runtime|scripting|tabs|storage|webRequest|declarativeNetRequest)\b/;

/**
 * Turns the scriptlets uBO registers into adblock-rust resources.
 *
 *  - `name.js` (what a `+js(name, ...)` rule calls, `.js` optional in the rule) becomes a `template` resource holding the
 *    function's source. A template can't answer a `$redirect`, so `$redirect=set-constant.js` never serves code.
 *  - `name.fn` (a helper another scriptlet lists in `dependencies`) becomes `fn/javascript`: added once before the
 *    calls, never callable from a rule.
 *  - `requiresTrust` sets the trusted bit, so only a list parsed with it can inject the scriptlet. The set comes from
 *    uBO's source, not from the `trusted-` prefix (`prevent-clipboard-write` has no prefix and needs it).
 *  - uBO runs the ones marked `world: 'ISOLATED'` in its extension's own world. None of them touches an extension API
 *    (they work on the DOM, cookies and storage, which both worlds share), so they run in the page's world, as in
 *    Brave. Only a scriptlet that needs the extension's APIs, or a helper that is missing or skipped, is left out.
 *
 * Returns `{ resources, skipped: [{name, why}], trusted: [name], isolated: [name] }`.
 */
function scriptletResources(entries) {
  const names = new Set(entries.map((e) => e.name));
  const skipped = new Map();
  for (const e of entries) {
    if (!/\.(js|fn)$/.test(e.name)) skipped.set(e.name, 'not a .js or .fn name');
    else if (!e.code) skipped.set(e.name, 'no function');
    else if (EXTENSION_ONLY.test(e.code)) skipped.set(e.name, "needs the extension's own APIs");
    else if (e.name.endsWith('.js') && !functionName(e.code)) skipped.set(e.name, 'not a plain named function');
    else {
      const missing = e.dependencies.find((d) => !names.has(d));
      if (missing) skipped.set(e.name, `needs ${missing}, which uBO doesn't register`);
    }
  }
  // A scriptlet whose helper is left out can't run either.
  for (let changed = true; changed; ) {
    changed = false;
    for (const e of entries) {
      const dep = !skipped.has(e.name) && e.dependencies.find((d) => skipped.has(d));
      if (dep) {
        skipped.set(e.name, `needs ${dep}, which is skipped`);
        changed = true;
      }
    }
  }
  const kept = entries.filter((e) => !skipped.has(e.name));
  const resources = kept.map((e) => {
    const r = {
      name: e.name,
      aliases: e.aliases,
      kind: e.name.endsWith('.fn') ? { mime: 'fn/javascript' } : 'template',
      content: Buffer.from(e.code, 'utf8').toString('base64'),
    };
    if (e.dependencies.length) r.dependencies = e.dependencies;
    if (e.requiresTrust) r.permission = TRUSTED_BIT;
    return r;
  });
  return {
    resources,
    skipped: [...skipped].map(([name, why]) => ({ name, why })),
    trusted: kept.filter((e) => e.requiresTrust).map((e) => e.name),
    isolated: kept.filter((e) => e.world === 'ISOLATED').map((e) => e.name),
  };
}

async function uboScriptlets() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maglev-ubo-')));
  try {
    const hashes = await fetchScriptletSources(dir);
    if (UPDATE_LOCK) {
      const sorted = Object.fromEntries(Object.keys(hashes).sort().map((k) => [k, hashes[k]]));
      LOCK.ubo.scriptlets = sorted;
      fs.writeFileSync(LOCK_PATH, `${JSON.stringify(LOCK, null, 2)}\n`);
      console.log(`lock: ${Object.keys(sorted).length} uBO scriptlet files recorded`);
    }
    return scriptletResources(readScriptlets(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const index = parseRedirectIndex(await get(`${UBO_RAW}/js/redirect-resources.js`));
  const resources = [];
  for (const e of index) {
    if (e.trusted || e.template) continue;
    const mime = MIME[extOf(e.name)];
    if (!mime) continue;
    let bytes;
    try {
      bytes = await get(`${UBO_RAW}/web_accessible_resources/${e.name}`, true);
    } catch (err) {
      // An entry whose file is gone is the pinned release's own gap: say so, and carry on without it.
      console.warn(`skipping ${e.name}: ${err.message}`);
      continue;
    }
    if (bytes.length > MAX_FILE) continue;
    resources.push({ name: e.name, aliases: e.aliases, kind: { mime }, content: bytes.toString('base64') });
  }
  const have = new Set(resources.flatMap((r) => [r.name, ...r.aliases]));
  const ubo = await uboScriptlets();
  const clashes = [];
  for (const r of ubo.resources) {
    // adblock-rust keeps one resource per name. A redirect file already holds it: keep the file, as Brave does.
    if ([r.name, ...r.aliases].some((n) => have.has(n))) {
      clashes.push(r.name);
      continue;
    }
    resources.push(r);
    for (const n of [r.name, ...r.aliases]) have.add(n);
  }
  const calls = ubo.resources.filter((r) => r.kind === 'template' && !clashes.includes(r.name)).length;
  console.log(`uBO scriptlets: ${calls} callable, ${ubo.resources.length - calls - clashes.length} helpers, ${ubo.trusted.length} need the trusted permission`);
  console.log(`  run in the page's world though uBO uses its isolated world: ${ubo.isolated.join(', ') || 'none'}`);
  console.log(`  skipped: ${ubo.skipped.map((s) => `${s.name} (${s.why})`).join(', ') || 'none'}`);
  if (clashes.length) console.log(`  name already taken by a redirect file, file kept: ${clashes.join(', ')}`);
  for (const needed of ['set-constant.js', 'abort-on-property-read.js', 'json-prune.js', 'safe-self.fn']) {
    if (!resources.some((r) => r.name === needed)) throw new Error(`scriptlet ${needed} is missing from the build`);
  }
  const brave = JSON.parse(await get(`${BRAVE_RAW}/dist/resources.json`));
  if (!Array.isArray(brave) || brave.length < 10) throw new Error('brave/adblock-resources dist/resources.json has an unexpected shape');
  for (const r of brave) {
    if (!r || typeof r.name !== 'string' || typeof r.content !== 'string') throw new Error('a Brave resource has an unexpected shape');
    // A name uBO already has stays uBO's: its lists are the ones that name it.
    if (![r.name, ...(r.aliases || [])].some((n) => have.has(n))) resources.push({ name: r.name, aliases: r.aliases || [], kind: r.kind, content: r.content });
  }
  for (const needed of ['noop.js', '1x1.gif', 'noop.txt']) {
    if (!resources.some((r) => r.name === needed)) throw new Error(`resource ${needed} is missing from the build`);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(resources));
  console.log(`filter resources: ${resources.length} -> ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
}

module.exports = { parseRedirectIndex, scriptletResources, importsOf, functionName };

if (require.main === module) {
  main().catch((e) => {
    console.error(`build-filter-resources: ${e.message}`);
    process.exit(1);
  });
}
