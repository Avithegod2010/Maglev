#!/usr/bin/env node
// Browser hardening: downloads without a tap, Back-button hijacking, HTTPS-first, the found-files
// hint and the mining block list. Pure TS rules run directly (Node 22.18+); the Kotlin side is checked as source, because
// Kotlin is only compiled in CI. The Kotlin mirrors have JVM tests in BrowserHardeningTest.kt with the same vectors.
process.removeAllListeners('warning');
const fs = require('fs');
const path = require('path');
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

require('node:module').registerHooks({
  resolve(spec, ctx, next) {
    try { return next(spec, ctx); } catch (e) {
      if (spec.startsWith('.') && !/\.\w+(\?.*)?$/.test(spec)) return next(spec + '.ts', ctx);
      throw e;
    }
  },
});
const h = require('../utils/browser/hardening.ts');
const { appendBlockedRedirect, redirectRows } = require('../utils/browser/blockedRedirects.ts');
const { configuredSiteHosts, hostFromAddress, popupOverride, popupOverridePatch, redirectSiteKey, setRedirectBlock } = require('../utils/browser/siteRules.ts');

{
  const rules = { popupAllowHosts: ['video.test'], popupBlockHosts: ['news.test'], redirectBlockHosts: ['news.test', 'shop.test'] };
  check('one settings list shows each configured address once', eq(configuredSiteHosts(rules), ['news.test', 'shop.test', 'video.test']));
  check('resetting a pop-up override leaves other sites and redirect settings intact',
    eq(popupOverridePatch(rules, 'news.test', 'default'), { popupAllowHosts: ['video.test'], popupBlockHosts: [] }));
  check('a recorded block wins over an older pop-up allow entry',
    popupOverride({ ...rules, popupAllowHosts: ['news.test'] }, 'news.test') === 'block');
  const covered = { popupAllowHosts: [], popupBlockHosts: ['example.com'] };
  check('a parent pop-up block shows on its subdomain, and Allow there replaces it',
    popupOverride(covered, 'login.example.com') === 'block' &&
    eq(popupOverridePatch(covered, 'login.example.com', 'allow'), { popupAllowHosts: ['login.example.com'], popupBlockHosts: [] }) &&
    popupOverride(popupOverridePatch(covered, 'login.example.com', 'allow'), 'login.example.com') === 'allow');
  const { hostFromAddress } = require('../utils/browser/siteRules.ts');
  check('an IPv6 site survives the trip through the settings route',
    hostFromAddress('[::1]') === '::1' && hostFromAddress(hostFromAddress('[::1]')) === '::1' && hostFromAddress('host:8080') === 'host');
}

check('redirect settings group subdomains without grouping unrelated hosting tenants',
  eq(['go.example.com', 'm.alice.github.io', 'bob.github.io', 'www.github.io', 'https://[::1]/'].map(redirectSiteKey),
    ['example.com', 'alice.github.io', 'bob.github.io', 'www.github.io', '::1']));
check('one site rule covers the site and every subdomain, with or without www and m',
  eq(['example.com', 'other.example.com', 'm.example.com', 'www.m.example.com'].map(redirectSiteKey), Array(4).fill('example.com')) &&
  eq(['www.m.example.com', 'm.example.com', 'WWW.Example.com.'].map(require('../utils/browser/popups.ts').normalizeSiteHost), Array(3).fill('example.com')));
check('clearing a redirect rule only clears the selected site',
  eq(setRedirectBlock(['alice.github.io', 'bob.github.io'], 'alice.github.io', false), ['bob.github.io']));

{
  const from = 'https://watch.example.com/video';
  const first = { sourceUrl: from, url: 'https://accounts.example.net/sign-in', canOpenOnce: true };
  const second = { sourceUrl: from, url: 'https://accounts.example.net/recover', canOpenOnce: true };
  const app = { sourceUrl: from, url: 'example-app:open', canOpenOnce: false };
  const original = appendBlockedRedirect([], first);
  check('redirect chooser: repeated attempts from the same host keep the same choice object',
    appendBlockedRedirect(original, { ...first, sourceUrl: from + '?step=2' }) === original);
  const later = appendBlockedRedirect(appendBlockedRedirect(original, second), app);
  const rows = redirectRows(later, 'Another app');
  check('redirect chooser: new attempts append and distinguish two paths on one host',
    later[0] === first && rows[1].attempt === second &&
    eq(rows.map(({ title, detail }) => [title, detail]), [
      ['accounts.example.net', '/sign-in'],
      ['accounts.example.net', '/recover'],
      ['Another app', undefined],
    ]));
  const fromSubdomain = { ...first, sourceUrl: 'https://go.example.com/' };
  const twoSenders = redirectRows(appendBlockedRedirect(original, fromSubdomain), 'Another app');
  check('redirect chooser: the same URL from two hosts keeps both exact sending hosts',
    eq(twoSenders.map((row) => row.source), ['watch.example.com', 'go.example.com']) &&
    twoSenders[0].key !== twoSenders[1].key);
  let flood = [];
  for (let i = 0; i < 100; i++) flood = appendBlockedRedirect(flood, { ...first, url: first.url + '?n=' + i });
  check('redirect chooser: a page that keeps redirecting keeps only the latest attempts',
    flood.length === 20 && flood[19].url.endsWith('?n=99') && appendBlockedRedirect(flood, flood[5]) === flood);
  const alternative = { ...first, url: first.url + '?provider=mail#continue' };
  check('redirect chooser: the same host and path keeps its differing address details',
    eq(redirectRows([first, alternative], 'Another app').map((row) => row.detail),
      ['/sign-in', '/sign-in?provider=mail#continue']));
}

const { asciiAddress, normalizeRedirectPairs, sameRedirectPair } = require('../utils/browser/redirects.ts');
check('redirect exceptions keep exact sending subdomains and drop pairs for sites with the switch off',
  eq(normalizeRedirectPairs([
    ['https://go.example.com/login', 'https://idp.test/start'],
    ['GO.EXAMPLE.COM', 'idp.test'],
    ['example.com', 'idp.test'],
    ['another.test', 'idp.test'],
    ['go.example.com', 'same.example.com'],
  ], ['example.com']), [['go.example.com', 'idp.test'], ['example.com', 'idp.test']]));
check('redirect exception normalization keeps www and m as exact hosts',
  eq(normalizeRedirectPairs([['www.example.com', 'm.idp.test']], ['example.com']),
    [['www.example.com', 'm.idp.test']]));
check('redirect destination entry keeps the exact host from a pasted address',
  hostFromAddress('https://www.idp.test:443/sign-in', true) === 'www.idp.test' &&
  hostFromAddress('https://www.idp.test:443/sign-in') === 'idp.test');
check('redirect exception normalization keeps a shared hosting tenant exact',
  eq(normalizeRedirectPairs([['www.github.io', 'elsewhere.test']], ['www.github.io']),
    [['www.github.io', 'elsewhere.test']]));

// ---- 1. downloads ----
check('no tap, no user load: not asked for', h.downloadTapped(null, 0, false) === false);
check('typed or tapped navigation: asked for', h.downloadTapped(null, 0, true) === true);
check('tap inside the window: asked for', h.downloadTapped(500, 0, false) && h.downloadTapped(3000, 0, false));
check('old tap does not count', h.downloadTapped(3001, 0, false) === false);
check('a tap vouches for one download only', h.downloadTapped(100, 1, false) === false && h.downloadTapped(100, 1, true));
check('save sheet: only untapped is held back (a missing flag counts as tapped)', h.opensSaveSheet(true) && h.opensSaveSheet(undefined) && !h.opensSaveSheet(false));

// ---- 2. back ----
check('back: nearest user entry', h.backSteps([true, true, false, false], 3) === 2 && h.backSteps([true, true, true], 2) === 1 && h.backSteps([true, true, false, true], 3) === 2);
check('back: all earlier no-tap goes to the first', h.backSteps([false, false, false, false], 3) === 3 && h.backSteps([true, false, false], 2) === 2);
check('back: nothing behind is 0', h.backSteps([true], 0) === 0 && h.backSteps([], 0) === 0);
check('back: unknown flags count as made', h.backSteps([], 4) === 1 && h.backSteps([true], 3) === 1 && h.backSteps([], 1) === 1);
{
  const f = h.newHistoryFlags();
  h.historyVisited(f, 'https://a.test/', 0, true);
  h.historyVisited(f, 'https://a.test/b', 1, true);
  h.historyVisited(f, 'https://a.test/b#x', 2, false);
  h.historyVisited(f, 'https://a.test/b#y', 3, false);
  check('history: new entries take the flag', eq(f.made, [true, true, false, false]));
  h.historyVisited(f, 'https://a.test/b', 1, false);
  h.historyVisited(f, 'https://a.test/b#x', 2, true);
  check('history: Back and Forward keep stored flags', eq(f.made, [true, true, false, false]));
}
{
  const f = h.newHistoryFlags();
  h.historyVisited(f, 'https://a.test/', 0, true);
  h.historyVisited(f, 'https://a.test/1', 1, true);
  h.historyVisited(f, 'https://a.test/2', 2, false);
  h.historyVisited(f, 'https://a.test/1', 1, false);
  h.historyVisited(f, 'https://a.test/3', 2, true);
  check('history: a new entry after Back drops the forward ones', eq(f.made, [true, true, true]) && f.urls.length === 3);
}
{
  const f = h.newHistoryFlags();
  h.historyVisited(f, 'https://a.test/', 0, true);
  h.historyVisited(f, 'https://a.test/1', 1, false);
  h.historyVisited(f, 'https://a.test/1b', 1, false);
  const kept = eq(f.made, [true, false]);
  h.historyVisited(f, 'https://a.test/1c', 1, true);
  check('history: a replace keeps the flag and a tap wins', kept && eq(f.made, [true, true]));
}
{
  const f = h.newHistoryFlags();
  h.historyVisited(f, 'http://a.test/', 0, true);
  h.historyVisited(f, 'https://b.test/', 1, true);
  h.historySkipIfUrl(f, 'https://other.test/');
  const untouched = eq(f.made, [true, true]);
  h.historySkipIfUrl(f, 'https://b.test/');
  check('history: a failed https try becomes a Back skip, only when it is the current entry', untouched && eq(f.made, [true, false]));
}
{
  // The hijack: A typed, B tapped, then the page pushes C, D, E without a tap. Back from E goes to B in one press.
  const f = h.newHistoryFlags();
  [['https://s.test/', true], ['https://s.test/post', true], ['https://s.test/post#1', false], ['https://s.test/post#2', false], ['https://s.test/post#3', false]]
    .forEach(([u, m], i) => h.historyVisited(f, u, i, m));
  check('hijack: one Back press leaves the spam', h.backSteps(f.made, 4) === 3);
  // Fragment change from a tap is user-made.
  h.historyVisited(f, 'https://s.test/post#faq', 5, true);
  h.historyVisited(f, 'https://s.test/post#faq2', 6, false);
  check('tapped fragment change is a stop', h.backSteps(f.made, 6) === 1 && h.backSteps(f.made, 5) === 4);
}

// ---- 5. https first ----
const none = new Set();
check('https: plain http is upgraded, path and query kept', h.upgradeToHttps('http://example.com/a?b=1#c', none) === 'https://example.com/a?b=1#c' && h.upgradeToHttps('HTTP://example.com', none) === 'https://example.com');
check('https: port 80 is dropped, other ports stay http', h.upgradeToHttps('http://example.com:80/x', none) === 'https://example.com/x' && h.upgradeToHttps('http://example.com:8080/x', none) === null);
check('https: exemptions', [
  'https://example.com/', 'http://localhost/', 'http://192.168.1.5/', 'http://8.8.8.8/', 'http://[2001:db8::1]/', 'http://nas/', 'http://router.local/', 'http://user@example.com/', 'http://2130706433/', 'http://0x7f.1/',
].every((u) => h.upgradeToHttps(u, none) === null));
check('https: a host the user fell back on is not upgraded again', h.upgradeToHttps('http://example.com/', new Set(['example.com'])) === null);
check('https: host parsing', h.httpsHostOf('http://u:p@Example.com:8080/x') === 'example.com' && h.httpsHostOf('http://[2001:db8::1]:80/') === '2001:db8::1' && h.httpsHostOf('not a url') === null);
check('https: failure and loop', h.isUpgradeFailure('example.com', 'https://example.com/a') && h.isUpgradeFailure('example.com', 'https://www.example.com/') && !h.isUpgradeFailure('example.com', 'https://other.test/') && !h.isUpgradeFailure(null, 'https://example.com/')
  && h.isUpgradeLoop('example.com', 'http://example.com/') && h.isUpgradeLoop('example.com', 'http://www.example.com/x') && !h.isUpgradeLoop('example.com', 'https://example.com/') && !h.isUpgradeLoop('example.com', 'http://other.test/'));

// ---- 3. found-files hint ----
check('hint: due once, with files, tray closed', h.foundHintDue(2, 'idle', false) && !h.foundHintDue(0, 'idle', false) && !h.foundHintDue(2, 'shown', false) && !h.foundHintDue(2, 'done', false) && !h.foundHintDue(2, 'idle', true));
check('hint: copy is plain', h.foundHintText(1) === 'Maglev found 1 file on this page' && h.foundHintText(4) === 'Maglev found 4 files on this page' && h.FOUND_HINT_MS <= 8000);

// ---- Kotlin and screen wiring (source checks) ----
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const view = strip(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/MaglevBrowserView.kt'));
const store = strip(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/MinerList.kt'));
const screen = read('app/browser.tsx');
check('kotlin: download event carries tapped, from the rule', /"tapped" to tapped/.test(view) && /DownloadRules\.tapped\(tapAge\(\), dlTapUses, pendingUserNav, /.test(view));
check('kotlin: Back uses BackRules over a history list and goBackOrForward', /BackRules\.steps\(history\.flags\(\), backForward\.currentIndex\)/.test(view) && /goBackOrForward\(-steps\)/.test(view));
check('kotlin: history is recorded from doUpdateVisitedHistory, not for reloads', /if \(url != null && !isReload\) recordHistory\(url\)/.test(view));
check('kotlin: canGoBack still comes from the WebView', /"canGoBack" to \(customView != null \|\| w\.canGoBack\(\)\)/.test(view));
check('kotlin: https-first on typed loads and link or redirect navigations', /httpsTryFor\(url\)/.test(view) && /httpsTryFor\(url, request\.method/.test(view) && /if \(httpsFirst\) HttpsFirst\.upgrade\(url, fallbackHostsInUse\(\), method\)/.test(view));
// loadUrl never reaches shouldOverrideUrlLoading, so a typed, deep-linked or held-redirect load is cleaned where the
// view starts it, before the https try; a link or a server redirect is cleaned in shouldOverrideUrlLoading.
check('kotlin: $removeparam cleans every top-level load the view starts, before the https try', (() => {
  const start = /private fun startLoad\(url: String\) \{[\s\S]*?\n    \}/.exec(view);
  const begin = /private fun beginLoad\(url: String\) \{[\s\S]*?\n    \}/.exec(view);
  const follow = /fun followRedirect\(raw: String, promise: Promise\) \{[\s\S]*?\n    \}/.exec(view);
  if (!start || !begin || !follow) return false;
  return /beginLoad\(withoutTracking\(url\)\)/.test(start[0]) &&
    // Right after a cold start the lists may still be loading: the load waits for them off the main thread.
    /if \(cleanable\(url\) && !FilterStore\.ready\(\)\) \{[\s\S]*?FilterStore\.awaitPage\(context\)[\s\S]*?token == startToken/.test(start[0]) &&
    /httpsTryFor\(url\)/.test(begin[0]) &&
    /val clean = withoutTracking\(url\)[\s\S]*?httpsTryFor\(clean\)/.test(follow[0]) &&
    /private fun withoutTracking\(url: String\): String = if \(cleanable\(url\)\) FilterStore\.rewriteUrl\(url, url\) \?: url else url/.test(view) &&
    /val clean = FilterStore\.rewriteUrl\(url, url\)/.test(view);
})());
check('kotlin: the fallback runs before the SSL refusal and only for the upgrade', (() => {
  const i = view.indexOf('override fun onReceivedSslError');
  const body = view.slice(i, i + 700);
  return body.indexOf('fallBackToHttp(') > 0 && body.indexOf('fallBackToHttp(') < body.indexOf('refuse(failed');
})());
check('kotlin: main-frame errors fall back only for the pending upgrade', /override fun onReceivedError\(view: WebView, request: WebResourceRequest, error: WebResourceError\)/.test(view) && /if \(!request\.isForMainFrame\) return[\s\S]{0,400}pending\.owns\(failed\)/.test(view));
check('kotlin: a host that does not exist is reported plainly, never as a certificate problem, and a redirect hop never falls back to http', (() => {
  const i = view.indexOf('override fun onReceivedError');
  const body = view.slice(i, i + 1800);
  return /ERROR_HOST_LOOKUP/.test(body) && /!lookup \|\| \(!viaRedirect && HttpsFirst\.isUpgradeFailure\(pending\.host, failed\)\)/.test(body) && /refuse\(failed, HttpsFirst\.notFoundReason\(viaRedirect\)\)/.test(body) && !/"ssl"/.test(body) && /redirectTarget = if \(request\.isRedirect\) uri\.toString\(\) else null/.test(view) &&
    /private fun beginLoad[\s\S]{0,400}redirectTarget = null/.test(view) && /redirectTarget = https\b/.test(view) && /redirectTarget = clean\b/.test(view);
})());
check('screen: a missing-site notice of a background tab is kept on the tab and shown when it comes forward', /d\.missing = message/.test(read('app/browser.tsx')) && /if \(!d\?\.missing\) return;/.test(read('app/browser.tsx')) && /missing\?: string/.test(read('utils/browser/tabData.ts')));
check('screen: both not-found reasons have plain notices, and a certificate refusal still shows the security banner', /notFound: notices\.browser\.notFound/.test(read('app/browser.tsx')) && /redirectNotFound: notices\.browser\.redirectNotFound/.test(read('app/browser.tsx')) && /e\.reason === 'ssl' \|\| e\.reason === 'local'/.test(read('app/browser.tsx')) && /sslRefused: \{ title: "Couldn't open this page securely"/.test(read('constants/copy.ts')) && /missing page\. Go back or retry\./.test(read('constants/copy.ts')));
check('kotlin: fallback hosts live for the app session (companion set)', /private val httpsFallbackHosts[\s\S]{0,120}newSetFromMap/.test(view));
check('kotlin: the crash rebuild resets history and the upgrade', /history\.clear\(\)[\s\S]{0,80}upgrade = null/.test(view));
check('screen: an untapped download does not open the save sheet', /if \(!opensSaveSheet\(e\.tapped\)\) \{[\s\S]{0,400}DOWNLOAD_HELD_NOTICE[\s\S]{0,200}return;/.test(screen));
check('screen: the hint shows once per page and ends with the tray or a timer', /foundHintDue\(found\.length, data\.hint, trayOpen\)/.test(screen) && /FOUND_HINT_MS/.test(screen) && /d\.hint = 'idle'/.test(screen));
check('event type has tapped', /tapped: boolean;/.test(read('modules/maglev-engine/src/MaglevBrowser.tsx')));
const browserPrefs = read('utils/prefs/browser.ts');
const browserProps = read('modules/maglev-engine/src/MaglevBrowser.tsx');
const tab = read('components/browser/TabWebView.tsx');
const browserModule = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/MaglevEngineModule.kt');
check('redirect switch: saved preferences tolerate older data and reach the native view',
  /strings\(o.redirectBlockHosts\)\.map\(redirectSiteKey\)/.test(browserPrefs) &&
  /redirectBlockHosts=\{prefs.redirectBlockHosts\}/.test(screen) && /redirectBlockHosts=\{redirectBlockHosts\}/.test(tab) &&
  /redirectBlockHosts\?: string\[\]/.test(browserProps) && browserModule.includes('Prop("redirectBlockHosts")'));
const overrideStart = view.indexOf('override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest)');
const overrideEnd = view.indexOf('override fun onReceivedError', overrideStart);
const mainOverride = view.slice(overrideStart, overrideEnd);
check('redirect switch: the main-frame callback stops the navigation and emits the site event',
  /NavRules\.blocksRedirect[\s\S]+?stopSiteRedirect\([^\n]+"redirect"/.test(mainOverride) &&
  /fun stopSiteRedirect[\s\S]+?emitBlocked\([^\n]+canOpenSiteRedirectOnce = canOpenOnce/.test(view));
check('app links pass the redirect rule before app navigation can start',
  /isAppScheme\(scheme\)[\s\S]+?NavRules\.blocksAppRedirect[\s\S]+?stopSiteRedirect\([^\n]+"app"[\s\S]+?handleAppNavigation/.test(mainOverride));
check('both app-link entry points check a web fallback before loading it',
  /fun openApp\([\s\S]+?blockAppFallback\(fallback, source\)[\s\S]+?"fallbackBlocked"/.test(view) &&
  /fun handleAppNavigation\([\s\S]+?!blockAppFallback\(fb, source\)[\s\S]+?loadMain\(fb\)/.test(view) &&
  /fun blockAppFallback\([\s\S]+?NavRules\.blocksRedirect[\s\S]+?stopSiteRedirect\(url, "redirect", source, canOpenOnce = true/.test(view));
check('a saved pair matches with or without a leading www on either side, but not other subdomains',
  sameRedirectPair(['example.com', 'idp.test'], ['www.example.com', 'www.idp.test']) &&
  !sameRedirectPair(['example.com', 'idp.test'], ['example.com', 'm.idp.test']) &&
  eq(normalizeRedirectPairs([['example.com', 'idp.test'], ['www.example.com', 'www.idp.test']], ['example.com']), [['example.com', 'idp.test']]));
check('a typed address in another alphabet is saved in the ASCII form the browser reports',
  asciiAddress('münchen.de') === 'xn--mnchen-3ya.de' &&
  asciiAddress('https://BÜCHER.example/path') === 'https://xn--bcher-kva.example/path' &&
  asciiAddress('例え.jp') === 'xn--r8jz45g.jp' &&
  asciiAddress('example.com') === 'example.com');
check('an allowed pair also skips the cross-site hold for an untapped script navigation',
  /val held = !allowedOnce && !siteAllowsRedirect && scheme != "about"/.test(view));
check('saved destinations use the exact pair for app fallbacks as well as in-tab hops',
  /fun blockAppFallback\([\s\S]+?NavRules\.allowsRedirect\(from, to, redirectBlockHosts, redirectAllowPairs\)[\s\S]+?NavRules\.blocksRedirect/.test(view));
check('the main-frame filter receives the navigation state and the redirect rules share one tap decision',
  /pendingUserNav = request\.hasGesture\(\)[\s\S]+?mainFrameRefusal\(uri, asked = pendingUserNav && !request\.isRedirect\)/.test(mainOverride) &&
  (mainOverride.match(/trustTap\(/g) ?? []).length === 1);
check('no mock browser engine emits download requests', !/onDownloadRequest|BrowserDownloadRequest/.test(read('modules/maglev-engine/src/MaglevMockEngine.ts')));

// ---- 4. mining list ----
const miners = read('modules/maglev-engine/android/src/main/assets/miners.txt');
const lines = miners.split('\n');
const head = lines.filter((l) => l.startsWith('#')).join('\n');
const domains = lines.filter((l) => l && !l.startsWith('#'));
check('miners asset: header names source and MIT licence', /Source: https:\/\/raw\.githubusercontent\.com\/hoshsadiq\/adblock-nocoin-list\//.test(head) && /License: MIT/.test(head));
check('miners asset: declared count matches, valid unique domains', Number(/Domains: (\d+)/.exec(head)[1]) === domains.length && new Set(domains).size === domains.length && domains.length >= 100
  && domains.every((d) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(d)));
check('miners asset: well-known CoinHive hosts are listed', domains.includes('coinhiveproxy.com') && domains.includes('authedmine.com'));
check('miners: checked on every subresource before the ad-block switch, Allowed sites or a visit exemption', /ASSET = "miners\.txt"/.test(store)
  && /MinerList\.matcher\(\)\.matches\(host\)/.test(view) && view.indexOf('MinerList.matcher()') < view.indexOf('if (!filtersOn) return null'));
check('build script exists', fs.existsSync(path.join(ROOT, 'scripts/build-miners.js')));
check('Kotlin JVM test exists', fs.existsSync(path.join(ROOT, 'modules/maglev-engine/android/src/test/java/com/maglev/engine/browser/BrowserHardeningTest.kt')));

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\ntest-browser-hardening: all checks passed');
