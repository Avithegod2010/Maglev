/**
 * Fetches the seven default filter lists the APK carries, so the browser blocks from the first launch, offline.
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
 * A host that doesn't answer is tried three times, then through jsDelivr's copy of the list's GitHub repository.
 * Anything still missing fails the build: an APK without its lists would browse unblocked until the first update.
 *
 * Licences: EasyList and EasyPrivacy are GPL-3.0-or-later or CC BY-SA 3.0+ (taken under GPL-3.0,
 * https://easylist.to/pages/licence.html); uBlock Origin's lists are GPL-3.0
 * (https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE). Maglev is GPL-3.0.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = process.argv[2] || path.join(__dirname, '..', 'modules/maglev-engine/android/src/main/assets/filters');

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

const MAX_BYTES = 10 * 1024 * 1024;
const INCLUDE = /^!#include\s+(\S+)\s*$/;
const SAME_FOLDER = /^[A-Za-z0-9._-]+\.txt$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: 'text/plain, */*', 'User-Agent': 'Maglev build' }, redirect: 'follow' });
      if (!res.url.startsWith('https://')) throw new Error(`redirected off https to ${res.url}`);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error(`over ${MAX_BYTES} bytes`);
      if (/^\s*</.test(text)) throw new Error('got a web page, not a list');
      return text;
    } catch (e) {
      last = e;
      await sleep(2000 * (i + 1));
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
  console.log(`All lists: ${(total / 1048576).toFixed(2)} MB, ${(gz / 1048576).toFixed(2)} MB gzip, in ${OUT}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
