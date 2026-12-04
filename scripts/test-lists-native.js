#!/usr/bin/env node
/**
 * Static checks for the self-updating lists: the Kotlin signature check and its
 * embedded key, the conditional ad list requests and the 304 path, the module registration, the TS binding and the
 * pages.yml signing step. Kotlin is never compiled locally (CI is the compiler), so this reads the source.
 *
 *   node scripts/test-lists-native.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const KT = 'modules/maglev-engine/android/src/main/java/com/maglev/engine';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripKotlinComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
}
const must = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const sig = stripKotlinComments(read(`${KT}/lists/ListSignature.kt`));
const keys = stripKotlinComments(read(`${KT}/lists/ListKeys.kt`));
const store = stripKotlinComments(read(`${KT}/browser/filters/FilterStore.kt`));
const fetcher = stripKotlinComments(read(`${KT}/browser/filters/FilterFetch.kt`));
const mod = stripKotlinComments(read(`${KT}/MaglevEngineModule.kt`));
const pages = read('.github/workflows/pages.yml');

check('ListSignature verifies SHA256withECDSA with an EC key from X509EncodedKeySpec', () => {
  must(/Signature\.getInstance\("SHA256withECDSA"\)/.test(sig), 'no SHA256withECDSA');
  must(/KeyFactory\.getInstance\("EC"\)/.test(sig), 'no EC KeyFactory');
  must(/X509EncodedKeySpec/.test(sig), 'no X509EncodedKeySpec');
  must(/initVerify/.test(sig) && /\.verify\(/.test(sig), 'no initVerify/verify');
});
check('verify never throws and uses the embedded key', () => {
  must(/fun verify\(body: String, sigB64: String\): Boolean/.test(sig), 'signature of verify');
  must(/catch \(_: Throwable\)\s*\{\s*false/.test(sig), 'does not return false on any Throwable');
  must(/ListKeys\.PUBLIC_KEY_SPKI_B64/.test(sig), 'does not use ListKeys');
});
check('the embedded key is the SPKI base64 of a P-256 key', () => {
  const m = keys.match(/PUBLIC_KEY_SPKI_B64 =\s*"([A-Za-z0-9+/=]+)"/);
  must(m, 'no key constant');
  const der = Buffer.from(m[1], 'base64');
  must(der.length === 91 && der[0] === 0x30, 'not a 91-byte P-256 SPKI');
  must(!/PRIVATE/i.test(keys), 'looks like it holds a private key');
});
check('the module registers verifyListSignature', () => {
  must(/AsyncFunction\("verifyListSignature"\)\s*\{\s*body: String, sigB64: String, promise: Promise/.test(mod), 'verifyListSignature');
  must(/ListSignature\.verify\(body, sigB64\)/.test(mod), 'does not call ListSignature.verify');
});
check('a filter list keeps ETag and Last-Modified and sends them back', () => {
  must(/getHeaderField\("ETag"\)/.test(fetcher) && /getHeaderField\("Last-Modified"\)/.test(fetcher), 'validators not read from the response');
  must(/"If-None-Match"/.test(fetcher) && /"If-Modified-Since"/.test(fetcher), 'conditional headers not sent');
  must(/\.put\("etag"/.test(store) && /\.put\("lastModified"/.test(store), 'validators not stored per list');
});
check('a 304 keeps the list in use and writes nothing', () => {
  must(/code == 304/.test(fetcher), 'no 304 handling');
  must(/val text = f\.text \?: continue/.test(store), 'a 304 must skip the list before anything is staged');
});
check('a list with includes is fetched whole: a 304 for it says nothing about the files it includes', () => {
  must(/INCLUDE_MARK/.test(store) && /hasIncludes/.test(store), 'includes not detected');
});
check('the jsDelivr fallback is pinned to a commit at least a day old', () => {
  must(/DAY_MS = 24 \* 60 \* 60 \* 1000L/.test(fetcher), 'no one-day pin');
  must(/api\.github\.com\/repos\/\$\{gh\.repo\}\/commits\?/.test(fetcher) && /until=/.test(fetcher), 'no commits lookup');
  must(/cdn\.jsdelivr\.net\/gh\/\$\{gh\.repo\}@\$sha\//.test(fetcher), 'jsDelivr copy not pinned to the sha');
  must(/USER_AGENT = "Maglev"/.test(fetcher) && /setRequestProperty\("User-Agent", USER_AGENT\)/.test(fetcher), 'no User-Agent: Maglev');
  must(/MAX_INCLUDES = 20/.test(fetcher) && /byteCount\(/.test(fetcher), 'includes not capped');
  must(/isPublicHttpsAddress\(url\)/.test(fetcher), 'redirect hops not checked for a public https address');
  must(/pinnedFirst/.test(fetcher) && /haveCopy/.test(fetcher), 'catalog lists not taken pinned-first');
  must(/if \(mirror && !list\.pinnedFirst\) return Checked\.Held/.test(store), 'a fallback copy over the change cap must be refused');
});
check('the TS binding has the filter calls', () => {
  const b = read('modules/maglev-engine/src/MaglevBrowser.tsx');
  must(/filtersUpdateNow = \(\) =>/.test(b) && /filtersConfigure = \(config: FilterConfig\)/.test(b), 'filter calls');
  const bridge = read('modules/maglev-engine/src/MaglevNativeBridge.ts');
  must(/'verifyListSignature'/.test(bridge), 'bridge call');
  const mock = read('modules/maglev-engine/src/MaglevMockEngine.ts');
  must(/verifyListSignature\(\): Promise<boolean> \{\s*return false;/.test(mock), 'the mock must verify nothing');
});
check('pages.yml signs only with the secret, and the key never lands under _site', () => {
  must(/LISTS_SIGNING_KEY: \$\{\{ secrets\.LISTS_SIGNING_KEY \}\}/.test(pages), 'secret not wired');
  must(/if: env\.LISTS_SIGNING_KEY != ''/.test(pages), 'step not gated on the secret');
  must(/umask 077/.test(pages), 'no umask 077');
  must(/KEY="\$RUNNER_TEMP\//.test(pages), 'key not in RUNNER_TEMP');
  must(/openssl dgst -sha256 -sign "\$KEY"/.test(pages), 'no openssl sign');
  must(/base64 /.test(pages) && /_site\/lists\/sources\.json\.sig/.test(pages), 'signature not base64-encoded into _site/lists');
  must(/cp lists\/sources\.json _site\/lists\/sources\.json/.test(pages), 'sources.json not copied');
  must(/rm -f "\$KEY"/.test(pages), 'key not deleted');
  const step = pages.slice(pages.indexOf('name: Sign source lists'), pages.indexOf('name: Build F-Droid repo'));
  must(!/>\s*_site[^\n]*\n/.test(step.replace(/base64 -w0[^\n]*/, '')), 'something other than the signature is written under _site');
  must(!/KEY=.*_site/.test(step), 'the key path is under _site');
  must(!/echo [^\n]*LISTS_SIGNING_KEY/.test(step), 'the secret is echoed');
  must(pages.indexOf('name: Sign source lists') > pages.indexOf('Stage site without build sources'), 'signing must come after staging');
  must(/paths: \[[^\]]*'lists\/\*\*'/.test(pages), "'lists/**' not in the push paths");
});
check('the source list ships in lists/ with a README', () => {
  must(fs.existsSync(path.join(ROOT, 'lists/sources.json')) && fs.existsSync(path.join(ROOT, 'lists/README.md')), 'missing files');
});

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll list native checks passed.');
