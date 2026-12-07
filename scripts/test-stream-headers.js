/**
 * Source-level checks for the headers of stream downloads.
 * Rust is never compiled locally (CI is the compiler, and runs the #[cfg(test)] tests in fetch.rs), so this reads the
 * sources: the app sends Referer, Origin, the user agent and per-host cookies; the Rust side parses them, keeps them
 * for the life of the download and applies them to every request through one function.
 *
 *   node scripts/test-stream-headers.js
 */
const assert = require('assert');
const fs = require('fs');
const { readRustModule } = require('./lib/rust-module');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let failed = 0;
const pending = [];
function check(name, fn) {
  const fail = (e) => {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      pending.push(r.then(() => console.log(`ok   ${name}`), fail));
      return;
    }
    console.log(`ok   ${name}`);
  } catch (e) {
    fail(e);
  }
}

const found = read('components/browser/FoundDownload.tsx');
const types = read('modules/maglev-engine/src/MaglevEngine.types.ts');
const fetchRs = read('native/maglev-core/src/http_dl/stream/fetch.rs');
const driver = readRustModule('native/maglev-core/src/http_dl/driver.rs');
const run = read('native/maglev-core/src/http_dl/driver/stream_run.rs');
const sidecar = read('native/maglev-core/src/http_dl/sidecar.rs');

check('the app builds Referer, Origin (streams only), User-Agent and per-host cookies', () => {
  const fn = read('components/browser/downloadHeaders.ts');
  for (const k of ['headers.Referer', 'headers.Origin', "headers['User-Agent']", 'headers.Cookies', 'headers.Cookie ']) {
    assert(fn.includes(k), `buildDownloadHeaders does not set ${k.trim()}`);
  }
  assert(/getCookies\(u\)|cookieFor\(u\)/.test(fn), 'the page host cookie is not read');
  assert(fn.includes('[t.url, t.referer, t.pageUrl]'), 'cookies are read for url, referer and pageUrl');
  assert(/const referer = t\.referer \|\| t\.pageUrl/.test(fn), 'Referer/Origin prefer captured request referer over pageUrl');
  assert(/downloadHeaders\(t[^)]*\)[^{]*\{\s*return buildDownloadHeaders\(t, getCookies\);/.test(found), 'downloadHeaders must not ask for Origin');
  assert(/stream: true/.test(found), 'streamHeaders must ask for Origin');
});

check('streams use streamHeaders; direct files, batch and sizes use downloadHeaders', () => {
  const sheet = read('components/browser/StreamSheet.tsx');
  assert(!/\bdownloadHeaders\b/.test(sheet), 'StreamSheet must not use downloadHeaders');
  assert((sheet.match(/streamHeaders/g) || []).length >= 3);
  assert(/headersFor: downloadHeaders/.test(read('app/browser.tsx')), 'the batch uses downloadHeaders');
  assert(/downloadHeaders\(item\)|downloadHeaders\(\{/.test(read('components/browser/useFoundSize.ts')));
});

check('a direct file gets Referer, cookies and User-Agent but no Origin; a stream also gets Origin', async () => {
  const { buildDownloadHeaders } = await import('../components/browser/downloadHeaders.ts');
  const jar = { 'https://cdn.test/a.mp4': 'k=1', 'https://page.test/v': 'p=2', 'https://player.test/e': 'e=3' };
  const cookieFor = async (u) => jar[u];
  const t = { url: 'https://cdn.test/a.mp4', pageUrl: 'https://page.test/v', referer: 'https://player.test/e', userAgent: 'UA/1' };
  const direct = await buildDownloadHeaders(t, cookieFor);
  assert.strictEqual(direct.Referer, 'https://player.test/e');
  assert.strictEqual(direct['User-Agent'], 'UA/1');
  assert.strictEqual(direct.Cookie, 'k=1');
  assert.deepStrictEqual(direct.Cookies.map((c) => c.host), ['cdn.test', 'player.test', 'page.test']);
  assert(!('Origin' in direct), 'a direct file must not carry Origin');
  assert.strictEqual(direct.RetryOrigin, 'https://player.test', 'a direct file hands its page origin over for the retry');
  assert(!('RetryOrigin' in (await buildDownloadHeaders(t, cookieFor, { stream: true }))), 'a stream sends Origin itself, no retry value');
  const stream = await buildDownloadHeaders(t, cookieFor, { stream: true });
  assert.strictEqual(stream.Origin, 'https://player.test');
  const { RetryOrigin: _r, ...directRest } = direct;
  const { Origin: _o, ...streamRest } = stream;
  assert.deepStrictEqual(streamRest, directRest);
  const bare = await buildDownloadHeaders({ url: 'https://cdn.test/a.mp4', pageUrl: '', userAgent: '' }, async () => null);
  assert.deepStrictEqual(bare, {});
});

check('the TS options type carries Origin and Cookies', () => {
  assert(/Origin\?: string/.test(types) && /Cookies\?: \{ host: string; cookie: string \}\[\]/.test(types));
});

check('Rust reads RetryOrigin into the retry-only origin of a direct file and never sends it first', () => {
  assert(/Origin\?: string/.test(types) && /RetryOrigin\?: string/.test(types), 'the TS options type lacks RetryOrigin');
  assert(/rename = "RetryOrigin"/.test(driver), 'Rust does not parse RetryOrigin');
  assert(/retry_origin: h\.retry_origin\.clone\(\)\.or_else\(\|\| h\.origin\.clone\(\)\)/.test(driver), 'LinkHeaders ignores RetryOrigin (options)');
  assert(/retry_origin: l\.retry_origin\.clone\(\)\.or_else\(\|\| l\.origin\.clone\(\)\)/.test(driver), 'LinkHeaders ignores RetryOrigin (stored download)');
  assert(/a_browser_found_download_whose_server_insists_on_origin_finishes/.test(driver), 'the Rust test for the browser-style add is missing');
});

check('Rust parses Origin and Cookies and keeps them in memory per download', () => {
  assert(/rename = "Origin"/.test(driver) && /rename = "Cookies"/.test(driver));
  assert(/host_cookies: Vec<\(String, String\)>/.test(driver), 'Live has no host_cookies');
  // The sidecar's own `origin` is the video-identity mark (which video and quality), not the Origin header; tests may name either.
  const prod = sidecar.split('#[cfg(test)]')[0].replace(/\borigin\b: Option<String>|with_origin\(mut self, origin: Option<String>\)|self\.origin = origin|origin: None|\/\/\/.*$/gm, '');
  assert(!/host_cookies|cookie|origin/i.test(prod), 'the sidecar must never store them');
});

check('every ReqCtx is built with origin and host_cookies (probe, stored download, refresh)', () => {
  const n = (run.match(/ReqCtx \{/g) || []).length;
  assert.strictEqual(n, 3, `expected 3 ReqCtx builds, found ${n}`);
  assert((run.match(/origin: /g) || []).length >= 3, 'origin missing in a ReqCtx');
  assert((run.match(/host_cookies/g) || []).length >= 6, 'host_cookies missing in a ReqCtx');
  assert(/live\.host_cookies = host_cookies/.test(run) && /live\.origin = h\.origin/.test(run), 'refresh does not update the headers');
});

check('one function picks the cookie by host; the origin-host-only gate is gone', () => {
  assert(/pub fn cookie_for\(/.test(fetchRs));
  assert(/self\.cookie_for\(&host\)/.test(fetchRs));
  assert(/ORIGIN/.test(fetchRs));
  assert(/#\[test\]\s*fn each_host_gets_its_own_cookie/.test(fetchRs));
});

check('cookies are never sent to look-alike hosts (domain boundary)', () => {
  assert(/ends_with\(&format!\("\.\{domain\}"\)\)/.test(fetchRs));
});

Promise.all(pending).then(() => {
  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall stream header checks passed');
});
