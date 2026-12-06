/**
 * Fetches the default filter lists the APK carries (and copies Maglev's own), so the browser blocks from the first launch, offline.
 *
 *   node scripts/build-filter-lists.js              write modules/maglev-engine/android/src/main/assets/filters/
 *   node scripts/build-filter-lists.js <dir>        write to <dir> instead
 *
 * CI runs it before every APK build and before the Rust tests, which compile the result with the same adblock-rust
 * and run the canaries (MAGLEV_FILTER_LISTS, `cargo test filters`). The folder is not committed: it changes every
 * day, and the lists are fetched from the projects that make them.
 *
 * `!#include` lines are replaced by the file they name (same folder only, as uBlock Origin does), so each list is
 * one text. `!#if` blocks are left as they are: adblock-rust has no pre-parser, so Maglev evaluates them in Rust
 * (native/maglev-core/src/filters/preprocess.rs) every time it compiles, for the APK's copies and for downloaded
 * ones alike, and there is one evaluator to keep right.
 *
 * Each file starts with `! maglev-updated-at: <epoch ms>`, the time it was fetched, which Settings shows as
 * "Updated" until the phone downloads a newer copy. `!` starts a comment in both list formats.
 *
 * A host that doesn't answer is tried four times, then through jsDelivr's copy of the list's GitHub repository.
 * Anything still missing fails the build: an APK without its lists would browse unblocked until the first update.
 *
 * Licences: EasyList and EasyPrivacy are GPL-3.0-or-later or CC BY-SA 3.0+ (taken under GPL-3.0,
 * https://easylist.to/pages/licence.html); uBlock Origin's lists are GPL-3.0
 * (https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE). Maglev is GPL-3.0.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const https = require('https');

const CATALOG_MODE = process.argv.includes('--catalog');
const OUT = process.argv.slice(2).find((a) => !a.startsWith('--')) || path.join(__dirname, '..', 'modules/maglev-engine/android/src/main/assets/filters');

/** Same ids, addresses and GitHub copies as the Kotlin catalog (browser/filters/FilterCatalog.kt). */
const LISTS = [
  { id: 'easylist', url: 'https://easylist.to/easylist/easylist.txt', gh: ['easylist/easylist', 'gh-pages', 'easylist.txt'], min: 30000 },
  { id: 'easyprivacy', url: 'https://easylist.to/easylist/easyprivacy.txt', gh: ['easylist/easylist', 'gh-pages', 'easyprivacy.txt'], min: 20000 },
  { id: 'ubo-filters', url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt', gh: ['uBlockOrigin/uAssets', 'master', 'filters/filters.txt'], min: 10000 },
  { id: 'ubo-privacy', url: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt', gh: ['uBlockOrigin/uAssets', 'master', 'filters/privacy.txt'], min: 1000 },
  { id: 'ubo-badware', url: 'https://ublockorigin.github.io/uAssets/filters/badware.txt', gh: ['uBlockOrigin/uAssets', 'master', 'filters/badware.txt'], min: 1000 },
  { id: 'ubo-unbreak', url: 'https://ublockorigin.github.io/uAssets/filters/unbreak.txt', gh: ['uBlockOrigin/uAssets', 'master', 'filters/unbreak.txt'], min: 1000 },
  { id: 'ubo-quick-fixes', url: 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt', gh: ['uBlockOrigin/uAssets', 'master', 'filters/quick-fixes.txt'], min: 100 },
  { id: 'hagezi-pro', url: 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt', gh: ['hagezi/dns-blocklists', 'main', 'adblock/pro.txt'], min: 90000 },
];

/** Maglev's own list: committed in this repository, copied as it is, never fetched. The phone never downloads it either: each app update brings its new text. */
const OWN_LISTS = [{ id: 'maglev-fixes', file: path.join(__dirname, '..', 'modules/maglev-engine/filters/maglev-fixes.txt'), min: 5 }];

const MAX_BYTES = 10 * 1024 * 1024;
const INCLUDE = /^!#include\s+(\S+)\s*$/;
const SAME_FOLDER = /^[A-Za-z0-9._-]+\.txt$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One GET over node's own https module, following up to 5 redirects (https only). CI used to fail here with undici's
 * "assert(!this.paused)" or ECONNRESET: undici throws that from a socket event, outside any promise, so no retry could
 * catch it and the whole process died. The https module reports the same faults as ordinary errors on the request.
 */
function getOnce(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { Accept: 'text/plain, */*', 'Accept-Encoding': 'gzip', 'User-Agent': 'Maglev build' } }, (res) => {
      const code = res.statusCode;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) return reject(new Error('too many redirects'));
        const next = new URL(res.headers.location, url).href;
        if (!next.startsWith('https://')) return reject(new Error(`redirected off https to ${next}`));
        return getOnce(next, redirects + 1).then(resolve, reject);
      }
      if (code !== 200) {
        res.resume();
        const err = new Error(`HTTP ${code}`);
        err.retry = code === 429 || code >= 500;
        return reject(err);
      }
      const chunks = [];
      let size = 0;
      const body = res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip()) : res;
      const fail = (e) => {
        res.destroy();
        reject(e);
      };
      res.on('error', fail);
      body.on('error', fail);
      body.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) return fail(new Error(`over ${MAX_BYTES} bytes`));
        chunks.push(c);
      });
      res.on('aborted', () => fail(new Error('connection closed early')));
      body.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.setTimeout(30000, () => req.destroy(new Error('timed out after 30 s')));
    req.on('error', reject);
  });
}

/** Network faults, HTTP 429 and 5xx are retried with a growing pause; other statuses and a bad body are final for this address. */
async function fetchText(url) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const text = await getOnce(url);
      if (/^\s*</.test(text)) throw Object.assign(new Error('got a web page, not a list'), { retry: false });
      return text;
    } catch (e) {
      last = e;
      if (e.retry === false) break;
      if (i < 3) await sleep(2000 * 2 ** i);
    }
  }
  throw new Error(`${url}: ${last && last.message}`);
}

/** The list at `base`'s folder named `name`, with its own includes expanded (depth 2, as uBO's lists need 1). */
async function expand(text, folderUrl, depth) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = INCLUDE.exec(line.trim());
    if (!m) {
      out.push(line);
      continue;
    }
    const name = m[1];
    if (!SAME_FOLDER.test(name) || depth >= 2) throw new Error(`refusing include ${name}`);
    const sub = await fetchText(folderUrl + name);
    out.push(`! *** ${name} ***`, await expand(sub, folderUrl, depth + 1));
  }
  return out.join('\n');
}

const folderOf = (url) => url.slice(0, url.lastIndexOf('/') + 1);

async function one(list) {
  const sources = [list.url, `https://cdn.jsdelivr.net/gh/${list.gh[0]}@${list.gh[1]}/${list.gh[2]}`];
  let lastErr;
  for (const url of sources) {
    try {
      const text = await expand(await fetchText(url), folderOf(url), 0);
      const rules = text.split('\n').filter((l) => l.trim() && !l.startsWith('!') && !l.startsWith('[')).length;
      if (rules < list.min) throw new Error(`only ${rules} rule lines, expected at least ${list.min}`);
      return { text, rules, url };
    } catch (e) {
      lastErr = e;
      console.warn(`${list.id}: ${url} failed (${e.message})`);
    }
  }
  throw new Error(`${list.id}: no copy could be fetched (${lastErr && lastErr.message})`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const at = Date.now();
  let total = 0;
  let gz = 0;
  for (const list of LISTS) {
    const { text, rules, url } = await one(list);
    const body = `! maglev-updated-at: ${at}\n${text.endsWith('\n') ? text : text + '\n'}`;
    fs.writeFileSync(path.join(OUT, `${list.id}.txt`), body);
    const size = Buffer.byteLength(body);
    const zipped = zlib.gzipSync(body).length;
    total += size;
    gz += zipped;
    console.log(`${list.id}: ${rules} rule lines, ${(size / 1024).toFixed(0)} KB (${(zipped / 1024).toFixed(0)} KB gzip) from ${url}`);
  }
  for (const own of OWN_LISTS) {
    const text = fs.readFileSync(own.file, 'utf8');
    const rules = text.split('\n').filter((l) => l.trim() && !l.startsWith('!') && !l.startsWith('[')).length;
    if (rules < own.min) throw new Error(`${own.id}: only ${rules} rule lines, expected at least ${own.min}`);
    const body = `! maglev-updated-at: ${at}\n${text.endsWith('\n') ? text : text + '\n'}`;
    fs.writeFileSync(path.join(OUT, `${own.id}.txt`), body);
    total += Buffer.byteLength(body);
    console.log(`${own.id}: ${rules} rule lines, from ${path.relative(path.join(__dirname, '..'), own.file)}`);
  }
  console.log(`All lists: ${(total / 1048576).toFixed(2)} MB, ${(gz / 1048576).toFixed(2)} MB gzip, in ${OUT}`);
}

/**
 * `--catalog`: writes constants/uboCatalog.generated.ts, the names, groups, languages and addresses of uBlock Origin's
 * filter lists (about 10 KB), which Settings shows offline and on first launch. Only the catalog is shipped; a list's
 * text is downloaded on the phone when the user turns it on. It is committed, and regenerated by hand now and then.
 * The phone's own copy refreshes daily (utils/filters/catalogStore.ts). A list is marked `hosts` when its text is one.
 */
/** Lists kept although their text is over the cap: `--keep=<id>` (repeatable). */
const KEEP_OVERSIZE = new Set(process.argv.filter((a) => a.startsWith('--keep=')).map((a) => a.slice(7)));
const CATALOG_URL = 'https://raw.githubusercontent.com/gorhill/uBlock/master/assets/assets.json';

const looksLikeHosts = (text) => {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  const sample = lines.slice(0, 200);
  return sample.length > 0 && sample.filter((l) => /^(0\.0\.0\.0|127\.0\.0\.1)\s+\S+/.test(l)).length / sample.length > 0.8;
};

async function catalogMain() {
  const ubo = await import('../utils/filters/uboCatalog.ts');
  const res = await fetch(CATALOG_URL, { headers: { 'User-Agent': 'Maglev build' } });
  if (res.status !== 200) throw new Error(`catalog: HTTP ${res.status}`);
  const parsed = ubo.validateCatalog(await res.text());
  if (!parsed.ok) throw new Error(`catalog: ${parsed.reason}`);
  const lists = parsed.lists;
  let next = 0;
  const worker = async () => {
    while (next < lists.length) {
      const l = lists[next++];
      try {
        const r = await fetch(l.url, { headers: { 'User-Agent': 'Maglev build' }, signal: AbortSignal.timeout(30000), redirect: 'follow' });
        const text = r.status === 200 ? await r.text() : '';
        if (Buffer.byteLength(text) > MAX_BYTES && !KEEP_OVERSIZE.has(l.id)) {
          // The phone refuses a list over 10 MiB, so it could never be turned on: leave it out.
          console.warn(`${l.id}: ${(Buffer.byteLength(text) / 1048576).toFixed(1)} MiB, over the phone's 10 MiB cap; dropped (override: --keep=${l.id}, or a URL_OVERRIDES entry in utils/filters/uboCatalog.ts)`);
          l.drop = true;
          continue;
        }
        l.format = text ? (looksLikeHosts(text) ? 'hosts' : 'standard') : l.format;
        if (!text) console.warn(`${l.id}: HTTP ${r.status}, format taken from its address (${l.format})`);
      } catch (e) {
        console.warn(`${l.id}: ${e.message}, format taken from its address (${l.format})`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const rows = lists.filter((l) => !l.drop).map((l) => {
    const o = { id: l.id, title: l.title, group: l.group, langs: l.langs, url: l.url };
    if (l.format === 'hosts') o.format = 'hosts';
    return o;
  });
  const file = path.join(__dirname, '..', 'constants', 'uboCatalog.generated.ts');
  const body =
    `// Generated by \`node scripts/build-filter-lists.js --catalog\`. Do not edit.\n` +
    `// uBlock Origin's list catalog (names, groups, languages, addresses), shown before the phone has fetched a newer copy.\n` +
    `import type { UboList } from '../utils/filters/uboCatalog.ts';\n\n` +
    `export const UBO_CATALOG_SNAPSHOT: readonly Partial<UboList>[] = ${JSON.stringify(rows)};\n`;
  fs.writeFileSync(file, body);
  const hosts = rows.filter((r) => r.format === 'hosts').map((r) => r.id);
  console.log(`catalog: ${rows.length} lists, ${(Buffer.byteLength(body) / 1024).toFixed(1)} KB, hosts files: ${hosts.join(', ') || 'none'}`);
}

(CATALOG_MODE ? catalogMain : main)().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
