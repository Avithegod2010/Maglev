/**
 * Static checks for the browser: the Kotlin view, the module registration, the TS
 * binding and the bundled block list. Kotlin is never compiled locally (CI is the compiler), so this reads the source.
 *
 *   node scripts/test-browser-contract.js
 */
const assert = require('assert');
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

check('request interception blocks with an empty 204 response and counts per page', () => {
  assert(view.includes('shouldInterceptRequest'), 'shouldInterceptRequest');
  assert(/WebResourceResponse\("text\/plain", "utf-8", 204, "No Content", emptyMap\(\), ByteArrayInputStream\(ByteArray\(0\)\)\)/.test(view), '204 response');
  assert(view.includes('blockedPage.set(0)'), 'blocked count resets per page');
  assert(/FLUSH_MS\s*=\s*250L/.test(view), 'batch every 250 ms');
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
  assert.strictEqual((view.match(/addJavascriptInterface\(/g) || []).length, 1, 'no other JS interface');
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

check('the APK carries the seven filter lists, fetched at build time', () => {
  const script = read('scripts/build-filter-lists.js');
  for (const id of ['easylist', 'easyprivacy', 'ubo-filters', 'ubo-privacy', 'ubo-badware', 'ubo-unbreak', 'ubo-quick-fixes']) {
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
    e('set-constant.js', 'function setConstant(a, b) { safeSelf(); }', { aliases: ['set.js'], dependencies: ['safe-self.fn'] }),
    e('trusted-set-constant.js', 'function trustedSetConstant() {}', { requiresTrust: true }),
    e('prevent-clipboard-write.js', 'function preventClipboardWrite() {}', { requiresTrust: true }),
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
  assert.strictEqual(by['trusted-set-constant.js'].permission, 1);
  assert.strictEqual(by['prevent-clipboard-write.js'].permission, 1, 'trust comes from requiresTrust, not the name');
  assert.deepStrictEqual(out.trusted.sort(), ['prevent-clipboard-write.js', 'trusted-set-constant.js']);
  assert(by['remove-class.js'] && out.isolated.includes('remove-class.js'), "uBO's isolated-world scriptlets run in the page's world");
  assert.deepStrictEqual(out.skipped.map((s) => s.name).sort(), ['arrow.js', 'needs-it.js', 'needs-nothing-there.js', 'talks-to-extension.js']);
  assert(!by['arrow.js'] && !by['talks-to-extension.js'] && !by['needs-it.js'], 'skipped ones are not written');
});

check('Kotlin unit tests exist for the pure files', () => {
  for (const t of ['BlocklistTest', 'FoundClassifierTest', 'LocalHostTest']) {
    assert(fs.existsSync(path.join(ROOT, `${ENGINE}/android/src/test/java/com/maglev/engine/browser/${t}.kt`)), t);
  }
});

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\ntest-browser-contract: all checks passed');
