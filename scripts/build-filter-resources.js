/**
 * Builds the resources the filter engine needs for `$redirect` rules and scriptlets, so they ship in the APK and never
 * come from a list host.
 *
 *   node scripts/build-filter-resources.js              write modules/maglev-engine/android/src/main/assets/filter-resources.json
 *   node scripts/build-filter-resources.js <file>       write to <file> instead
 *
 * The output is adblock-rust's own `[Resource]` JSON (`name`, `aliases`, `kind: {mime}`, base64 `content`), read by
 * `nativeFiltersResources`. Two sources, both pinned to a commit in scripts/filter-resources.lock.json:
 *
 *  - uBlock Origin's redirect resources: the files in src/web_accessible_resources, named and aliased by
 *    src/js/redirect-resources.js (the `noop.js`, `1x1.gif`, `google-analytics_ga.js` a `$redirect=` rule names).
 *    That file is read as text and never run. Entries that need a template (`params`) or carry `requiresTrust` are left
 *    out: a redirect can't be privileged.
 *  - brave/adblock-resources `dist/resources.json`: Brave's own scriptlets, already in this shape.
 *
 * NOT here yet: uBlock Origin's scriptlets (`set-constant`, `abort-on-property-read`, ...). Since uBO 1.5x they are an ES
 * module graph (src/js/resources/scriptlets.js and the files it imports) with no ready-made adblock-rust form, so they need
 * a converter that has been checked against a phone. Until then a scriptlet rule that names one of them injects nothing.
 *
 * Licences: uBlock Origin is GPL-3.0 (Maglev's licence); brave/adblock-resources is MPL-2.0, which MPL-2.0 section 3.3
 * allows inside a GPL-3.0 work. Both are named in About (scripts/gen-licenses.js).
 */
const fs = require('fs');
const path = require('path');

const LOCK = JSON.parse(fs.readFileSync(path.join(__dirname, 'filter-resources.lock.json'), 'utf8'));
const OUT = process.argv[2] || path.join(__dirname, '..', 'modules/maglev-engine/android/src/main/assets/filter-resources.json');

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
  const brave = JSON.parse(await get(`${BRAVE_RAW}/dist/resources.json`));
  if (!Array.isArray(brave) || brave.length < 10) throw new Error('brave/adblock-resources dist/resources.json has an unexpected shape');
  const have = new Set(resources.flatMap((r) => [r.name, ...r.aliases]));
  for (const r of brave) {
    if (!r || typeof r.name !== 'string' || typeof r.content !== 'string') throw new Error('a Brave resource has an unexpected shape');
    // A name uBO already has stays uBO's: its lists are the ones that name it.
    if (!have.has(r.name)) resources.push({ name: r.name, aliases: r.aliases || [], kind: r.kind, content: r.content });
  }
  for (const needed of ['noop.js', '1x1.gif', 'noop.txt']) {
    if (!resources.some((r) => r.name === needed)) throw new Error(`resource ${needed} is missing from the build`);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(resources));
  console.log(`filter resources: ${resources.length} -> ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
}

module.exports = { parseRedirectIndex };

if (require.main === module) {
  main().catch((e) => {
    console.error(`build-filter-resources: ${e.message}`);
    process.exit(1);
  });
}
