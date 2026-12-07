/**
 * Static checks for the browser: the Kotlin view, the module registration, the TS
 * binding and the bundled block list. Kotlin is never compiled locally (CI is the compiler), so this reads the source.
 *
 *   node scripts/test-browser-contract.js
 */
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const ENGINE = 'modules/maglev-engine';
const BROWSER = `${ENGINE}/android/src/main/java/com/maglev/engine/browser`;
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

const view = stripKotlinComments(read(`${BROWSER}/MaglevBrowserView.kt`));
const mod = stripKotlinComments(read(`${ENGINE}/android/src/main/java/com/maglev/engine/MaglevEngineModule.kt`));
const ts = read(`${ENGINE}/src/MaglevBrowser.tsx`);
const scan = read(`${BROWSER}/PageScan.kt`);

// The events, commands, props and module functions the browser view exposes.
const EVENTS = ['onPage', 'onFound', 'onBlockedCount', 'onDownloadRequest', 'onMagnet', 'onRefused', 'onCrashed', 'onBlockedPage'];
const COMMANDS = ['goBack', 'goForward', 'reload', 'stop', 'loadUrl', 'scan', 'clearData', 'setVisitExempt', 'openAnyway'];
const PROPS = ['url', 'adBlock', 'allowAdsHosts', 'desktopMode'];
// The filter list functions live in FilterModulePart.kt (definition() is near the JVM method limit).
const MODULE_FUNCTIONS = ['clearBrowserData'];
const FILTER_FUNCTIONS = ['filtersConfigure', 'filtersStatus', 'filtersUpdateNow'];

check('view is registered in MaglevEngineModule', () => {
  assert(/View\(MaglevBrowserView::class\)\s*\{/.test(mod), 'View(MaglevBrowserView::class) missing');
  assert(/class MaglevBrowserView\([^)]*\)\s*:\s*ExpoView\(/.test(view), 'MaglevBrowserView must extend ExpoView');
});

check('every event is declared natively, dispatched, and typed in the binding', () => {
  const eventsDecl = /View\(MaglevBrowserView::class\)\s*\{\s*Events\(([^)]*)\)/.exec(mod);
  assert(eventsDecl, 'Events(...) missing in the view definition');
  for (const e of EVENTS) {
    assert(eventsDecl[1].includes(`"${e}"`), `${e} not in Events(...)`);
    assert(new RegExp(`private val ${e} by EventDispatcher`).test(view), `${e} has no EventDispatcher in the view`);
    assert(new RegExp(`\\b${e}\\??:`).test(ts), `${e} missing in the TS binding`);
  }
});

check('every command is an AsyncFunction on the view and in the binding ref', () => {
  for (const c of COMMANDS) {
    assert(new RegExp(`AsyncFunction\\("${c}"\\)\\s*\\{\\s*view:`).test(mod), `${c} is not a view AsyncFunction`);
    assert(new RegExp(`\\b${c}\\(`).test(ts), `${c} missing in the TS binding`);
  }
});

check('every prop is declared natively and in the binding', () => {
  for (const p of PROPS) {
    assert(new RegExp(`Prop\\("${p}"\\)`).test(mod), `Prop ${p} missing`);
    assert(new RegExp(`\\b${p}\\??:`).test(ts), `${p} missing in the TS binding`);
  }
});

check('module functions exist natively and in the binding', () => {
  for (const f of MODULE_FUNCTIONS) {
    assert(new RegExp(`AsyncFunction\\("${f}"\\)\\s*\\{[^\\n]*promise`).test(mod), `${f} missing in the module`);
    assert(ts.includes(`'${f}'`), `${f} missing in the TS binding`);
  }
});

check('binding uses the native view manager and no fake data', () => {
  assert(/requireNativeViewManager<[^>]*>\('MaglevEngine', 'MaglevBrowserView'\)/.test(ts), 'requireNativeViewManager call');
  assert(/isn't available in this build/.test(ts), 'plain fallback message');
});

check('WebView settings', () => {
  assert(view.includes('setSupportMultipleWindows(true)'), 'setSupportMultipleWindows(true)');
  assert(view.includes('MIXED_CONTENT_NEVER_ALLOW'), 'MIXED_CONTENT_NEVER_ALLOW');
  assert(/mediaPlaybackRequiresUserGesture\s*=\s*true/.test(view), 'mediaPlaybackRequiresUserGesture = true');
  assert(/javaScriptCanOpenWindowsAutomatically\s*=\s*true/.test(view), 'javaScriptCanOpenWindowsAutomatically = true (untapped window.open reaches the pop-up policy)');
  assert(/allowFileAccess\s*=\s*false/.test(view), 'allowFileAccess = false');
  assert(/allowContentAccess\s*=\s*false/.test(view), 'allowContentAccess = false');
  assert(view.includes('setSafeBrowsingEnabled(true)'), 'safe browsing on');
  assert(/setAcceptThirdPartyCookies\(\w+, !blockThirdPartyCookies\)/.test(view), 'third-party cookies follow the Block cookies pref (default on)');
  assert(/blockThirdPartyCookies = true/.test(view), 'block third-party cookies is on by default');
});

check('Global Privacy Control', () => {
  assert(/globalPrivacyControl = true/.test(view), 'GPC is on by default');
  assert(/Sec-GPC"\s+to\s+"1"/.test(view), 'main-frame loads send Sec-GPC: 1');
  assert(view.includes('Navigator.prototype,\'globalPrivacyControl\'') && /get:function\(\)\{return true\}/.test(view), 'navigator.globalPrivacyControl is true');
  assert((stripKotlinComments(view).match(/webView\.loadUrl\(/g) || []).length === 2, 'every main-frame load goes through loadMain (its two loadUrl calls are the only ones)');
  assert(!/"DNT"|DNT:/i.test(stripKotlinComments(view)), 'the deprecated DNT header is not sent');
  assert(/globalPrivacyControl/.test(fs.readFileSync(path.join(ROOT, 'app/settings/browser-privacy.tsx'), 'utf8')), 'Settings has the switch');
});

check('onReceivedSslError cancels and reports ssl', () => {
  const m = /override fun onReceivedSslError[\s\S]*?\n        \}/.exec(view);
  assert(m, 'onReceivedSslError missing');
  assert(m[0].includes('handler.cancel()'), 'must call handler.cancel()');
  assert(!m[0].includes('handler.proceed()'), 'must never proceed');
  assert(m[0].includes('"ssl"'), 'must report reason ssl');
});

check('onRenderProcessGone returns true and recreates', () => {
  const m = /override fun onRenderProcessGone[\s\S]*?\n        \}/.exec(view);
  assert(m, 'onRenderProcessGone missing');
  assert(/return true/.test(m[0]), 'must return true');
  assert(view.includes('recreateAfterCrash') && view.includes('onCrashed('), 'recreate and emit onCrashed');
});

check('permissions, dialogs and file chooser are denied', () => {
  assert(/onPermissionRequest[\s\S]*?request\.deny\(\)/.test(view), 'request.deny()');
  assert(/onGeolocationPermissionsShowPrompt[\s\S]*?callback\.invoke\(origin, false, false\)/.test(view), 'geolocation denied');
  assert(!/request\.grant\(/.test(view), 'must never grant a permission');
  for (const d of ['onJsAlert', 'onJsConfirm', 'onJsPrompt']) {
    assert(new RegExp(`${d}[\\s\\S]*?result\\.cancel\\(\\)`).test(view), `${d} must cancel`);
  }
  assert(/onShowFileChooser[\s\S]*?onReceiveValue\(null\)/.test(view), 'no file chooser');
  for (const r of ['"permission"', '"popup"', '"scheme"', '"local"', '"ssl"']) assert(view.includes(r), `refusal reason ${r}`);
});

check('request interception fails blocked loads as a network error and counts per page', () => {
  assert(view.includes('shouldInterceptRequest'), 'shouldInterceptRequest');
  // fetch() must reject for a blocked host (blocker tests count only that), so the body is a stream whose available() throws.
  assert(/BLOCK_AS_NETWORK_ERROR\s*=\s*true/.test(view), 'network-error mode is on');
  assert(/WebResourceResponse\(null, null, FailingStream\(\)\)/.test(view), 'blocked load gets the failing stream');
  assert(/WebResourceResponse\("text\/plain", "utf-8", null\)/.test(view), 'the no-body 404 fallback stays one switch away');
  const stream = /class FailingStream : InputStream\(\) \{[\s\S]*?\n\}/.exec(view);
  assert(stream, 'FailingStream missing');
  assert(/override fun available\(\): Int = throw IOException\(/.test(stream[0]), 'available() throws');
  assert(/override fun read\(\): Int = -1/.test(stream[0]), 'read() is end of stream');
  // Frames fail too; the page's start script collapses the refused <iframe src> so no error page shows.
  const failed = /private fun failedLoad[\s\S]*?\n        \}/.exec(view);
  assert(failed, 'failedLoad missing');
  assert(/isFrameRequest\(headers\)/.test(failed[0]) && /"text\/html", "utf-8"/.test(failed[0]), 'a blocked frame gets an HTML page, not the failure');
  assert(!/noContent\(\)/.test(failed[0]), 'frames are not answered with an empty 204');
  assert(/fun isFrameRequest\(headers: Map<String, String>\?\): Boolean = RequestType\.isFrame\(headers\)/.test(view), 'a blocked frame is recognised the way its type is guessed');
  // WebView's intercepted headers usually lack Sec-Fetch-Dest, so a frame is also known by its navigation headers;
  // taken for `other`, a player's frame that a list allows only as `$subdocument` fails and its video never starts.
  const rtype = stripKotlinComments(read(`${BROWSER}/filters/RequestType.kt`));
  const isFrame = /fun isFrame\(headers: Map<String, String>\?\): Boolean \{[\s\S]*?\n    \}/.exec(rtype);
  assert(isFrame, 'RequestType.isFrame missing');
  assert(/"Sec-Fetch-Dest"[\s\S]*?"iframe"[\s\S]*?"frame"/.test(isFrame[0]), 'Sec-Fetch-Dest decides when WebView passes it');
  assert(/"Upgrade-Insecure-Requests"/.test(isFrame[0]) && /"application\/xhtml\+xml"/.test(isFrame[0]), 'navigation headers decide when it does not');
  assert(/first == "text\/html" -> return if \(isFrame\(headers\)\) listOf\("subdocument"\) else listOf\("other", "xmlhttprequest"\)/.test(rtype), 'an HTML request is a frame only when isFrame says so');
  // A player's playlist, segments and byte-range reads are tried as media and XHR, and blocked when one blocks and none has an
  // exception over it, so a list's typed player exception wins over an untyped domain rule while a typed block still holds.
  assert(/in media, in streams -> return PLAYER/.test(rtype) && /header\(headers, "Range"\) != null\) return PLAYER/.test(rtype), 'player requests are media or XHR');
  assert(/val types = RequestType\.candidates\(false, headers, url\)/.test(view) && /1 -> blocked = true\s*2 -> return false/.test(view) && /return blocked/.test(view), 'blocked when a candidate blocks and none is excepted');
  assert(/val frame = frameSource\(request\.requestHeaders, page\)/.test(view) && /val from = if \(frame != null && type !in LOADED_BY_STYLESHEETS\) frame else source/.test(view), 'a cross-site frame\'s requests are judged against that frame');
  assert(/"media" !in types && CnameUncloak\.eligible\(host, page\)/.test(view), 'a first-party video is not uncloaked into a third party');
  assert(/EMPTY_FRAME =[\s\S]*?background:transparent/.test(view), 'the frame page is transparent');
  const scripts = read(`${ENGINE}/android/src/main/java/com/maglev/engine/browser/filters/CosmeticScripts.kt`);
  const bridge = read(`${ENGINE}/android/src/main/java/com/maglev/engine/browser/filters/CosmeticBridge.kt`);
  assert(scripts.includes('b.blockFrame') && bridge.includes('fun blockFrame'), 'refused iframes are collapsed through a yes/no bridge call');
  assert(scripts.includes('b.blockBeacon') && bridge.includes('fun blockBeacon'), 'beacons are checked through a yes/no bridge call');
  // A $redirect stub is still served as a 200 the page can load.
  assert(/val stub = types\.firstNotNullOfOrNull \{ RedirectResponse\.responseFor\(url, from, it, method\) \}\n[^\n]*\n\s*return stub \?: failedLoad\(headers\)/.test(view), 'redirects first, then the failure');
  const redirect = stripKotlinComments(read(`${BROWSER}/filters/RedirectResponse.kt`));
  assert(/200,\s*"OK"/.test(redirect), 'redirect resources are a 200');
  // The page counter moves once per blocked sub-resource, in the view's own check only.
  const intercept = /override fun shouldInterceptRequest\(view: WebView[\s\S]*?\n        \}/.exec(view);
  assert(intercept, 'browser shouldInterceptRequest missing');
  assert(/val blocked = blockedAnswer\([\s\S]*?if \(blocked != null\) \{\s*blockedPage\.incrementAndGet\(\)\s*blockedTotal\.incrementAndGet\(\)/.test(intercept[0]), 'counted once per block');
  assert.strictEqual((view.match(/blockedPage\.incrementAndGet\(\)/g) || []).length, 1, 'one place counts a blocked load');
  assert(view.includes('blockedPage.set(0)'), 'blocked count resets per page');
  assert(/FLUSH_MS\s*=\s*250L/.test(view), 'batch every 250 ms');
});

check('a failed sub-resource never counts as a failed page', () => {
  const errs = view.match(/override fun onReceived(Http)?Error\([\s\S]*?\n        \}/g) || [];
  assert(errs.length >= 1, 'onReceivedError missing');
  for (const e of errs) assert(/if \(!request\.isForMainFrame\) return/.test(e), 'every error callback returns early for a sub-resource');
});

check('service workers go through the same block check, in every profile, without throwing', () => {
  assert(/ServiceWorkerController\.getInstance\(\)/.test(view) && /profile\?\.serviceWorkerController/.test(view), 'default and private profiles');
  assert(/setServiceWorkerClient\(serviceWorkerClient\)/.test(view), 'client registered');
  assert(/if \(!watchedProfiles\.add\(name\)\) return/.test(view), 'once per profile');
  assert(/watchServiceWorkers\(w\)/.test(view), 'registered from createWebView');
  const client = /object : ServiceWorkerClient\(\) \{[\s\S]*?\n        \}/.exec(view);
  assert(client && /try \{\s*serviceWorkerAnswer\(request\)\s*\} catch \(_: Throwable\) \{\s*null\s*\}/.test(client[0]), 'the client never throws');
  const answer = /private fun serviceWorkerAnswer[\s\S]*?\n        \}/.exec(view);
  assert(answer && answer[0].includes('it.blockingOn('), 'respects each view\'s switch for the site');
  assert(answer[0].includes('blockedAnswer('), 'same decision as the page');
  assert(view.includes('liveViews.add(this)') && view.includes('liveViews.remove(this)'), 'views join and leave the set');
});

check('scheme, magnet and local-network rules', () => {
  assert(/"magnet"/.test(view) && view.includes('request.hasGesture()'), 'magnet only on a gesture');
  assert(view.includes('LocalHost.isLanHost'), 'LAN rule');
  assert(view.includes('isTyped('), 'typed URLs may open LAN and blocked hosts');
});

check('fullscreen video uses the custom view callbacks', () => {
  assert(view.includes('onShowCustomView') && view.includes('onHideCustomView'), 'custom view callbacks');
});

check('popups use a capture view and need a user gesture', () => {
  assert(view.includes('onCreateWindow') && view.includes('WebViewTransport'), 'onCreateWindow with transport');
  assert(/handleNewWindow[\s\S]*?gesture[\s\S]*?onPopupBlocked|decide\(false, "window"\)/.test(view), 'untapped popup follows the policy');
});

check('the WebView is destroyed when the view is dropped', () => {
  assert(/OnViewDestroys\s*\{[^}]*destroyBrowser\(\)/.test(mod), 'OnViewDestroys calls destroyBrowser');
  assert(/\.destroy\(\)/.test(view), 'WebView.destroy()');
  assert(view.includes('removeJavascriptInterface'), 'bridge removed on destroy');
});

check('page scan bridge exposes exactly one method and validates input', () => {
  const bridge = /class PageScanBridge[\s\S]*$/.exec(scan)[0];
  assert.strictEqual((bridge.match(/@JavascriptInterface/g) || []).length, 1, 'one @JavascriptInterface');
  assert(scan.includes('MAX_REPORT_CHARS') && scan.includes('"n"'), 'size cap and nonce');
  assert(scan.includes('requestMediaKeySystemAccess'), 'EME detection');
  assert(/addJavascriptInterface\(bridge, PageScan\.BRIDGE_NAME\)/.test(view), 'only the scan bridge is added');
  // The one other interface is the file bridge (blob: and data: downloads). It takes a slice only for a job this side
  // accepted after the tap rule, and every call that starts or reports a job carries the view's key.
  assert(/addJavascriptInterface\(fileJobs\.bridge, PageFileJobs\.BRIDGE_NAME\)/.test(view), 'the file bridge is added by name');
  assert.strictEqual((view.match(/addJavascriptInterface\(/g) || []).length, 2, 'no other JS interface');
  const jobs = read(`${BROWSER}/PageFileJobs.kt`);
  assert(jobs.includes('it.state == State.ACTIVE && it.secret == secret'), 'a slice is taken only for an accepted job, with its secret');
  assert(jobs.includes('optString("k") == key'), 'a job starts only with the view key');
  assert(jobs.includes('host.userAsked(true)'), 'the download hold rule decides before anything is copied');
  assert(jobs.includes('MAX_BYTES') && jobs.includes('MAX_CHUNK_CHARS'), 'size caps');
  assert(view.includes('fileJobs.abortAll()'), 'a copy in flight is dropped on navigation and on destroy');
  // Blobs from script-made links: the hook is there before the page's scripts, keeps the blob (a revoked address cannot be
  // read), also sees synthetic click events, and only acts in the top frame.
  assert(/addDocumentStartJavaScript\(w, fileJobs\.script\(\)/.test(view), 'the file hook is a document-start script');
  assert(jobs.includes('URL.createObjectURL = function') && jobs.includes('S.blobs[url]'), 'the blob is kept when its address is made');
  assert(jobs.includes('EventTarget.prototype.dispatchEvent') && jobs.includes('HTMLAnchorElement.prototype.click'), 'both ways a script clicks a link are seen');
  assert(jobs.includes('window.top !== window'), 'only the top frame is hooked');
  assert(!/var B = window\.MaglevFileBridge/.test(jobs), 'the bridge is looked up at each call, not once at install');
  // A failed phone check must be readable: pull request builds log each step of a page-built file, whether the hook and
  // bridge are in the page after a load, and the page's own script errors. The released app writes none of it.
  assert(/fun trace\(line: String\)/.test(jobs) && jobs.includes('blob reported by the page') && jobs.includes('blob refused: '), 'each step of a page-built file is traced');
  assert(/override fun trace\(line: String\) \{\s*if \(prBuild\) Log\.i\(FILE_TAG, line\)/.test(view), 'tracing is for pull request builds only');
  assert(/onConsoleMessage[\s\S]{0,160}if \(prBuild &&/.test(view) && view.includes('traceFileHook(view)'), 'page errors and the hook check are logged in pull request builds only');
});

check('filter lists: functions, https only, atomic generations, 10 MB cap, 30 s timeouts', () => {
  const part = stripKotlinComments(read(`${ENGINE}/android/src/main/java/com/maglev/engine/FilterModulePart.kt`));
  for (const f of FILTER_FUNCTIONS) {
    assert(part.includes(`AsyncFunction("${f}")`), `${f} not in FilterModulePart.kt`);
    assert(ts.includes(`'${f}'`), `${f} missing in the TS binding`);
  }
  assert(/filterFunctions \{ context \}/.test(mod), 'definition() calls filterFunctions');
  assert(/"onFilterStatus"/.test(mod), 'onFilterStatus is a module event');
  const fetch = read(`${BROWSER}/filters/FilterFetch.kt`);
  const store = read(`${BROWSER}/filters/FilterStore.kt`);
  assert(/TIMEOUT_MS\s*=\s*30_000/.test(fetch) && fetch.includes('connectTimeout') && fetch.includes('readTimeout'), '30 s timeouts');
  assert(/MAX_BYTES\s*=\s*10 \* 1024 \* 1024/.test(fetch), '10 MB cap');
  assert(fetch.includes('startsWith("https://"'), 'https only');
  assert(store.includes('fd.sync()') && store.includes('renameTo'), 'tmp + fsync + rename');
  for (const c of ['NETWORK', 'HTTP_STATUS', 'LIST_INVALID', 'LIST_TOO_LARGE']) assert(fetch.includes(`"${c}"`), `${c} code`);
  assert(store.includes('BrowserGovernance.blockedReason'), 'governance check');
});

check('the APK carries the nine filter lists, eight fetched at build time, one copied from the repo', () => {
  const script = read('scripts/build-filter-lists.js');
  for (const id of ['easylist', 'easyprivacy', 'ubo-filters', 'ubo-privacy', 'ubo-badware', 'ubo-unbreak', 'ubo-quick-fixes', 'hagezi-pro', 'maglev-fixes']) {
    assert(script.includes(`id: '${id}'`), `${id} not fetched`);
  }
  assert(read('.gitignore').includes('modules/maglev-engine/android/src/main/assets/filters/'), 'the fetched lists are not committed');
  assert(read('.github/workflows/ci.yml').includes('node scripts/build-filter-lists.js'), 'CI fetches them');
});

check('the APK carries pinned scriptlet and redirect resources, and only uBO\'s own lists are trusted', () => {
  const lock = JSON.parse(read('scripts/filter-resources.lock.json'));
  assert(/^[0-9a-f]{40}$/.test(lock.ubo.commit) && /^[0-9a-f]{40}$/.test(lock.brave.commit), 'both sources are pinned to a commit');
  const script = read('scripts/build-filter-resources.js');
  assert(script.includes('filter-resources.lock.json'), 'the build reads the lock');
  assert(read('.gitignore').includes('assets/filter-resources.json'), 'the built resources are not committed');
  for (const wf of ['.github/workflows/ci.yml', '.github/workflows/release-apk.yml']) {
    assert(read(wf).includes('node scripts/build-filter-resources.js'), `${wf} builds them`);
  }
  const catalog = read(`${ENGINE}/android/src/main/java/com/maglev/engine/browser/filters/FilterCatalog.kt`);
  const trusted = /val trustedIds: Set<String> = setOf\(([^)]*)\)/.exec(catalog);
  assert(trusted, 'FilterCatalog names its trusted ids');
  const ids = [...trusted[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort().join(',');
  assert(ids === ['ubo-badware', 'ubo-filters', 'ubo-privacy', 'ubo-quick-fixes', 'ubo-unbreak'].join(','), `only the five uBO lists are trusted, got ${ids}`);
  assert(read(`${ENGINE}/android/src/main/java/com/maglev/engine/browser/filters/FilterStore.kt`).includes('"trusted", id in FilterCatalog.trustedIds'), 'compile marks them');
  // A list from uBlock Origin's catalog (a `ubo:` id) is downloaded on the phone and is never trusted.
  assert(!ids.includes('ubo:'), 'no catalog id is trusted');
  assert(/fun isTrusted\(id: String\): Boolean = id in trustedIds/.test(catalog), 'trust is only the fixed set');
  assert(/CATALOG_ID = Regex\("\^ubo:\[a-z0-9_-\]\{1,64\}\$"\)/.test(catalog), 'a catalog id has the ubo: prefix and a fixed shape');
  const rust = read('native/maglev-core/src/filters/mod.rs');
  assert(/filter\(\|s\| s\.trusted && !s\.id\.starts_with\("ubo:"\)\)/.test(rust), 'Rust refuses trust to a ubo: id even when marked');
  assert(read('native/maglev-core/src/filters/tests.rs').includes('a_catalog_list_is_never_trusted_even_when_marked'), 'and a Rust test holds it');
});

check("uBO's scriptlets become adblock-rust resources, pinned file by file", () => {
  const lock = JSON.parse(read('scripts/filter-resources.lock.json'));
  const files = Object.entries(lock.ubo.scriptlets || {});
  assert(files.some(([f]) => f === 'js/resources/scriptlets.js'), 'the lock pins the module graph root');
  assert(files.length >= 30 && files.every(([f, h]) => /^js\//.test(f) && /^[0-9a-f]{64}$/.test(h)), 'each scriptlet file has a SHA-256');
  // The trusted bit the build writes is the one the engine checks.
  assert(/pub const TRUSTED: PermissionMask = PermissionMask::from_bits\(1\);/.test(read('native/maglev-core/src/filters/mod.rs')), 'TRUSTED is bit 1');
  const { scriptletResources, importsOf, functionName } = require('./build-filter-resources.js');
  assert.deepStrictEqual(importsOf("import './a.js';\nimport {\n  b,\n  c,\n} from '../d.js';\nexport { e } from './e.js';\nconst f = 1;"), ['./a.js', '../d.js', './e.js']);
  assert.strictEqual(functionName('function setConstant(\n  ...args\n) {}'), 'setConstant');
  assert.strictEqual(functionName('class JSONPath {}'), null);
  const e = (name, code, more = {}) => ({ name, aliases: [], dependencies: [], world: 'MAIN', requiresTrust: false, code, ...more });
  const out = scriptletResources([
    e('safe-self.fn', 'function safeSelf() {}'),
    e('jsonpath.fn', 'class JSONPath {}'),
    e('unused.fn', 'function unused() {}'),
    e('json-prune.js', 'function jsonPrune() { new JSONPath(); }', { dependencies: ['jsonpath.fn'] }),
    e('set-constant.js', 'function setConstant(a, b) { safeSelf(); }', { aliases: ['set.js'], dependencies: ['safe-self.fn'] }),
    e('trusted-set-constant.js', 'function trustedSetConstant() {}', { requiresTrust: true }),
    e('prevent-clipboard-write.js', 'function preventClipboardWrite() {}', { requiresTrust: true }),
    e('trusted-create-html.js', 'function trustedCreateHTML() { createHtml(); }', { requiresTrust: true, dependencies: ['create-html.fn'] }),
    e('create-html.fn', 'function createHtml() {}'),
    e('trusted-replace-node-text.js', 'function trustedReplaceNodeText() {}', { requiresTrust: true, aliases: ['rpnt.js'] }),
    e('remove-class.js', 'function removeClass() {}', { world: 'ISOLATED' }),
    e('talks-to-extension.js', 'function x() { vAPI.messaging.send(); }'),
    e('needs-it.js', 'function y() {}', { dependencies: ['talks-to-extension.js'] }),
    e('needs-nothing-there.js', 'function z() {}', { dependencies: ['gone.fn'] }),
    e('arrow.js', '(a) => a'),
  ]);
  const by = Object.fromEntries(out.resources.map((r) => [r.name, r]));
  assert.deepStrictEqual(by['set-constant.js'].kind, 'template', 'a scriptlet is a template: callable, never a redirect body');
  assert.deepStrictEqual(by['set-constant.js'].aliases, ['set.js']);
  assert.deepStrictEqual(by['set-constant.js'].dependencies, ['safe-self.fn']);
  assert.strictEqual(Buffer.from(by['set-constant.js'].content, 'base64').toString(), 'function setConstant(a, b) { safeSelf(); }');
  assert.strictEqual(by['set-constant.js'].permission, undefined, 'an ordinary scriptlet needs no permission');
  assert.deepStrictEqual(by['safe-self.fn'].kind, { mime: 'fn/javascript' }, 'a helper is fn/javascript');
  assert.deepStrictEqual(by['jsonpath.fn'].kind, { mime: 'fn/javascript' }, 'a class helper is kept as it is');
  assert.strictEqual(by['trusted-set-constant.js'].permission, 1, 'an allowlisted privileged scriptlet keeps the trusted bit');
  assert.deepStrictEqual(out.trusted.sort(), ['trusted-set-constant.js']);
  // Privileged scriptlets off the allowlist are not converted at all, whatever their name, and so are their aliases.
  assert.deepStrictEqual(out.dropped, ['prevent-clipboard-write.js', 'trusted-create-html.js', 'trusted-replace-node-text.js']);
  assert(out.refused.includes('rpnt.js'), 'a dropped scriptlet refuses its aliases too');
  assert(!by['prevent-clipboard-write.js'] && !by['trusted-create-html.js'] && !by['trusted-replace-node-text.js']);
  // A helper only a dropped scriptlet needs, or that nothing needs, is left out; one a kept scriptlet needs stays.
  assert(!by['create-html.fn'] && !by['unused.fn'], 'unused helpers are left out');
  assert.deepStrictEqual(out.unused.sort(), ['create-html.fn', 'unused.fn']);
  // The real allowlist: nothing that writes markup, rewrites responses or evaluates strings.
  const { TRUSTED_ALLOWED, lockChanges } = require('./build-filter-resources.js');
  for (const n of TRUSTED_ALLOWED) {
    assert(!/create-html|replace|edit|prune|set-attr|clipboard|override|suppress|prevent-fetch/.test(n), `${n} must not be on the allowlist`);
  }
  assert.deepStrictEqual(lockChanges('x', { a: '1', b: '2' }, { b: '3', c: '4' }), ['- x a 1', '~ x b 2 -> 3', '+ x c 4']);
  assert(by['remove-class.js'] && out.isolated.includes('remove-class.js'), "uBO's isolated-world scriptlets run in the page's world");
  assert.deepStrictEqual(out.skipped.map((s) => s.name).sort(), ['arrow.js', 'needs-it.js', 'needs-nothing-there.js', 'talks-to-extension.js']);
  assert(by['jsonpath.fn'] && by['safe-self.fn'], 'helpers a kept scriptlet needs stay');
  assert(!by['arrow.js'] && !by['talks-to-extension.js'] && !by['needs-it.js'], 'skipped ones are not written');
});

check('the lock pins the redirect files, their index and Brave\'s file', () => {
  const lock = JSON.parse(read('scripts/filter-resources.lock.json'));
  assert(/^[0-9a-f]{64}$/.test(lock.ubo.redirectIndex), 'redirect-resources.js has a SHA-256');
  const files = Object.entries(lock.ubo.redirects || {});
  assert(files.length >= 30 && files.every(([, h]) => /^[0-9a-f]{64}$/.test(h)), 'each redirect file has a SHA-256');
  assert(files.some(([f]) => f === 'noop.js') && files.some(([f]) => f === '1x1.gif'), 'the common ones are there');
  assert(/^[0-9a-f]{64}$/.test(lock.brave.sha256), "Brave's resources.json has a SHA-256");
  const script = read('scripts/build-filter-resources.js');
  assert(/timeout: 60000/.test(script), 'the child Node has a time limit');
  assert(/process\.env\.CI/.test(script), '--update-lock refuses to run in CI');
});

/**
 * The resources to check: the built file when there is one (CI's MAGLEV_FILTER_RESOURCES, or the APK asset after a
 * build), else a few resources shaped the same way.
 */
function builtOrFixtureResources() {
  const asset = path.join(ROOT, `${ENGINE}/android/src/main/assets/filter-resources.json`);
  const file = process.env.MAGLEV_FILTER_RESOURCES || (fs.existsSync(asset) ? asset : null);
  if (file) return { from: file, list: JSON.parse(fs.readFileSync(file, 'utf8')) };
  const b64 = (t) => Buffer.from(t).toString('base64');
  return {
    from: 'fixture',
    list: [
      { name: 'safe-self.fn', aliases: [], kind: { mime: 'fn/javascript' }, content: b64('function safeSelf() { return { uboLog() {} }; }') },
      { name: 'set-constant.js', aliases: [], kind: 'template', content: b64("function setConstant(a = '', b = '') { safeSelf().uboLog(scriptletGlobals, a, b); }"), dependencies: ['safe-self.fn'] },
      { name: 'trusted-set-cookie.js', aliases: [], kind: 'template', content: b64('function trustedSetCookie(...args) { safeSelf(); }'), dependencies: ['safe-self.fn'], permission: 1 },
    ],
  };
}

check('the largest script a page can get parses: every scriptlet and helper in one wrapper', () => {
  const rs = read('native/maglev-core/src/filters/mod.rs');
  const notice = /pub const SCRIPTLET_NOTICE: &str = "([\s\S]*?)";/.exec(rs);
  assert(notice, 'mod.rs has the licence notice');
  assert(rs.includes(`format!("{SCRIPTLET_NOTICE}(function(){{\\n'use strict';\\nconst scriptletGlobals = {{}};\\n{script}\\n}})();\\n")`), 'the wrapper is the one this check rebuilds');
  const vm = require('vm');
  const { from, list } = builtOrFixtureResources();
  const text = (r) => Buffer.from(r.content, 'base64').toString('utf8');
  // adblock-rust's shape: each dependency's source once, then each call in its own try/catch.
  const fns = list.filter((r) => r.kind === 'template' || (r.kind && r.kind.mime === 'fn/javascript'));
  const calls = list.filter((r) => r.kind === 'template').map((r) => /^function\s+([^(){}\s]+)\s*\(/.exec(text(r)));
  assert(fns.length >= 3 && calls.every(Boolean), `${from}: every scriptlet is a named function`);
  const body = fns.map((r) => `${text(r)}\n`).join('') + calls.map((m) => `try {\n${m[1]}("a", "b", "c")\n} catch ( e ) { }\n`).join('');
  const script = `${notice[1]}(function(){\n'use strict';\nconst scriptletGlobals = {};\n${body}\n})();\n`;
  try {
    new vm.Script(script, { filename: 'worst-case-scriptlets.js' });
  } catch (e) {
    throw new Error(`${from}: ${e.message}`);
  }
  console.log(`     ${from}: ${fns.length} functions, ${calls.length} calls, ${(script.length / 1024).toFixed(0)} KB`);
  // Redirect files are not scriptlets: a `+js(...)` rule can't name one.
  for (const r of list) {
    if (r.kind && r.kind.mime === 'application/x-maglev-redirect-javascript') assert(!r.dependencies, `${r.name} is a plain redirect body`);
  }
});

check('Kotlin unit tests exist for the pure files', () => {
  for (const t of ['BlocklistTest', 'FoundClassifierTest', 'LocalHostTest']) {
    assert(fs.existsSync(path.join(ROOT, `${ENGINE}/android/src/test/java/com/maglev/engine/browser/${t}.kt`)), t);
  }
});

// The injected scripts run for real, in a fake page: the strings are cut out of the Kotlin source.
function injected(name) {
  const src = read(`${BROWSER}/filters/CosmeticScripts.kt`);
  const m = new RegExp(`private const val ${name} = """([\\s\\S]*?)"""`).exec(src);
  assert(m, `${name} missing in CosmeticScripts.kt`);
  assert(!m[1].includes('$'), `${name} has a $ that Kotlin would read as a template`);
  return m[1];
}

function fakePage({ blockSocket = () => false, blockBeacon = () => false, blockFrame = () => false, frames = [], bridgeless = false } = {}) {
  const log = { sockets: [], beacons: [], asked: [], observers: [], pending: [] };
  class FakeSocket {
    constructor(url, protocols) {
      this._url = String(url);
      this._l = {};
      this.protocol = protocols ? [].concat(protocols)[0] : '';
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.binaryType = 'blob';
      log.sockets.push(this._url);
      // A refused socket ends the way a failed connection does: error, then close, on a later turn.
      if (this._url.startsWith('ws://127.0.0.1:1/')) log.pending.push(() => { this._fire('error'); this._fire('close'); });
    }
    get url() { return this._url; }
    addEventListener(t, f) { (this._l[t] = this._l[t] || []).push(f); }
    _fire(t) { (this._l[t] || []).forEach((f) => f({ type: t })); }
  }
  FakeSocket.CONNECTING = 0; FakeSocket.OPEN = 1; FakeSocket.CLOSING = 2; FakeSocket.CLOSED = 3;
  class FakeNavigator { sendBeacon(url) { log.beacons.push(String(url)); return true; } }
  const element = (tag, attrs) => {
    const style = {};
    return {
      nodeType: 1, localName: tag,
      style: {
        setProperty: (k, v, p) => { style[k] = `${v}${p ? ' !' + p : ''}`; },
        getPropertyValue: (k) => (style[k] || '').replace(/ !.*$/, ''),
        getPropertyPriority: (k) => ((style[k] || '').includes(' !') ? (style[k] || '').split(' !')[1] : ''),
        removeProperty: (k) => { delete style[k]; },
        got: style,
      },
      getAttribute: (k) => (k in attrs ? attrs[k] : null), querySelectorAll: () => [],
      setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, attrs,
    };
  };
  const made = frames.map((f) => element(f.tag || 'iframe', { src: f.src }));
  const root = { nodeType: 1, localName: 'html', querySelectorAll: () => made };
  const window = { WebSocket: FakeSocket, Navigator: FakeNavigator };
  const bridge = bridgeless ? {} : {
    blockSocket: (...a) => { log.asked.push(['socket', ...a]); return blockSocket(...a); },
    blockBeacon: (...a) => { log.asked.push(['beacon', ...a]); return blockBeacon(...a); },
    blockFrame: (...a) => { log.asked.push(['frame', ...a]); return blockFrame(...a); },
  };
  const ctx = vm.createContext({
    window, Navigator: FakeNavigator, URL, Proxy, Reflect, WeakMap, bridge,
    location: { href: 'https://page.test/dir/index.html' },
    document: { baseURI: 'https://page.test/base/', documentElement: root },
    MutationObserver: class { constructor(cb) { this.cb = cb; log.observers.push(this); } observe() {} },
  });
  const run = (...names) => vm.runInContext(`(function(){ var b = bridge;\n${names.map(injected).join('\n')}\n})()`, ctx);
  return { window, log, run, FakeNavigator, made, element, ctx };
}

check('injected WebSocket wrapper: a blocked socket looks like a failed real one', () => {
  const p = fakePage({ blockSocket: (u) => u === 'wss://ads.test/feed' });
  p.run('SOCKETS');
  const W = p.window.WebSocket;
  const s = new W('wss://ads.test/feed');
  const events = [];
  s.addEventListener('error', () => events.push('error'));
  s.addEventListener('close', () => events.push('close'));
  p.log.pending.forEach((f) => f());
  assert.deepStrictEqual(events, ['error', 'close']);
  assert.strictEqual(s.url, 'wss://ads.test/feed');
  assert.deepStrictEqual(p.log.sockets, ['ws://127.0.0.1:1/'], 'nothing is aimed at the blocked address');
  assert(s instanceof W, 'instanceof WebSocket');
  assert.strictEqual(W.OPEN, 1);
  for (const k of ['binaryType', 'protocol', 'readyState', 'bufferedAmount']) assert(k in s, `${k} exists`);
  // The bridge is asked with the address only: the page's own idea of "who is asking" is not passed.
  assert.deepStrictEqual(p.log.asked[0], ['socket', 'wss://ads.test/feed']);
});

check('injected WebSocket wrapper: an allowed socket is the real constructor\'s result; other schemes are not asked about', () => {
  const p = fakePage({ blockSocket: () => false });
  p.run('SOCKETS');
  const s = new p.window.WebSocket('wss://ok.test/live');
  assert.strictEqual(s.url, 'wss://ok.test/live');
  assert.deepStrictEqual(p.log.sockets, ['wss://ok.test/live']);
  const t = new p.window.WebSocket('/rel');
  assert.strictEqual(p.log.asked.length, 1, 'only wss: addresses are asked about');
  assert.strictEqual(t.url, '/rel', 'passed through untouched');
});

check('injected sendBeacon wrapper: blocked returns false, allowed goes through', () => {
  const p = fakePage({ blockBeacon: (u) => u.includes('track') });
  p.run('SOCKETS');
  const nav = new p.FakeNavigator();
  assert.strictEqual(nav.sendBeacon('https://track.test/b'), false);
  assert.strictEqual(nav.sendBeacon('/ok'), true);
  assert.deepStrictEqual(p.log.beacons, ['/ok']);
  assert.deepStrictEqual(p.log.asked.map((a) => a[1]), ['https://track.test/b', 'https://page.test/ok']);
  assert(p.log.asked.every((a) => a.length === 2), 'the address is the only argument');
});

check('injected frame script: blocked iframes are hidden, existing ones swept, base URL used', () => {
  const p = fakePage({
    blockFrame: (u) => u === 'https://ads.test/frame' || u === 'https://page.test/base/ad.html',
    frames: [{ src: 'https://ads.test/frame' }, { src: 'ad.html' }, { src: 'https://fine.test/' }, { src: 'javascript:void(0)' }],
  });
  p.run('FRAMES');
  const hidden = p.made.map((f) => f.style.got.display);
  assert.deepStrictEqual(hidden, ['none !important', 'none !important', undefined, undefined]);
  assert(!p.log.asked.some((a) => a[1].startsWith('javascript:')), 'only http(s) is asked about');
  assert(p.log.asked.every((a) => a.length === 2), 'the address is the only argument');
  // A frame added or re-pointed later goes through the observer.
  const late = p.element('iframe', { src: 'https://ads.test/frame' });
  p.log.observers[0].cb([{ type: 'childList', addedNodes: [late], target: null }]);
  assert.strictEqual(late.style.got.display, 'none !important');
  const moved = p.element('iframe', { src: 'https://fine.test/' });
  p.log.observers[0].cb([{ type: 'attributes', addedNodes: [], target: moved }]);
  assert.strictEqual(moved.style.got.display, undefined);
});

check('injected frame script: a frame it hid is shown again, with the page\'s own display, once its src is allowed', () => {
  const p = fakePage({ blockFrame: (u) => u === 'https://ads.test/frame' });
  p.run('FRAMES');
  const f = p.element('iframe', { src: 'https://ads.test/frame' });
  f.style.setProperty('display', 'block');
  p.log.observers[0].cb([{ type: 'childList', addedNodes: [f], target: null }]);
  assert.strictEqual(f.style.got.display, 'none !important');
  f.attrs.src = 'https://fine.test/';
  p.log.observers[0].cb([{ type: 'attributes', addedNodes: [], target: f }]);
  assert.strictEqual(f.style.got.display, 'block', 'the page\'s own value is back');
  assert.strictEqual(f.attrs['data-maglev-hid'], undefined);
  // A frame with no inline display of its own goes back to none set at all.
  const g = p.element('iframe', { src: 'https://ads.test/frame' });
  p.log.observers[0].cb([{ type: 'childList', addedNodes: [g], target: null }]);
  delete g.attrs.src;
  p.log.observers[0].cb([{ type: 'attributes', addedNodes: [], target: g }]);
  assert.strictEqual(g.style.got.display, undefined);
});

check('injected scripts do nothing without the bridge methods', () => {
  const p = fakePage({ bridgeless: true, frames: [{ src: 'https://ads.test/frame' }] });
  p.run('SOCKETS', 'FRAMES');
  assert.strictEqual(p.log.observers.length, 0);
  assert.strictEqual(new p.window.WebSocket('wss://x.test/').url, 'wss://x.test/');
});

check('bridge methods are capped per host and ignore a caller-supplied page', () => {
  const bridge = stripKotlinComments(read(`${BROWSER}/filters/CosmeticBridge.kt`));
  for (const m of ['blockSocket', 'blockBeacon', 'blockFrame']) {
    assert(new RegExp(`fun ${m}\\(url: String\\?\\): Boolean`).test(bridge), `${m} takes only the address`);
  }
  assert(/takeLookup\(uri\.host\.orEmpty\(\)\)\) return whenSpent/.test(bridge), 'the per-host budget applies');
  assert(/blockSocket[^\n]*whenSpent = true/.test(bridge) && /blockBeacon[^\n]*whenSpent = true/.test(bridge), 'spent budget blocks sockets and beacons');
  assert(/blockFrame[^\n]*whenSpent = false/.test(bridge), 'spent budget leaves frames alone');
});

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\ntest-browser-contract: all checks passed');
