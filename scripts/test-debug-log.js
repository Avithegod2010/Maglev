#!/usr/bin/env node
// Debug log: exportDebugLog across TS types, bridge, mock, Kotlin wiring, Rust logcat init,
// the About row and its Dialog copy, and the settings index. Static checks; Rust and Gradle run in CI.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let failed = 0;
function check(name, cond) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}`);
  }
}

const types = read('modules/maglev-engine/src/MaglevEngine.types.ts');
const bridge = read('modules/maglev-engine/src/MaglevNativeBridge.ts');
const mock = read('modules/maglev-engine/src/MaglevMockEngine.ts');
const mod = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/MaglevEngineModule.kt');
const host = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt');
const log = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/DebugLog.kt');
const paths = read('modules/maglev-engine/android/src/main/res/xml/file_paths.xml');
const rustLog = read('native/maglev-core/src/android_log.rs');
const rustJni = read('native/maglev-core/src/jni.rs');
const about = read('app/settings/about.tsx');
const copy = read('constants/aboutCopy.ts');
const index = read('utils/settingsIndex.ts');

console.log('TS API');
check('types: exportDebugLog(): Promise<EngineResult<{ uri: string }>>', /exportDebugLog\(\): Promise<EngineResult<\{ uri: string \}>>;/.test(types));
check('types: shareDebugLog(uri)', /shareDebugLog\(uri: string\): Promise<EngineResult>;/.test(types));
check('bridge routes exportDebugLog and shareDebugLog', /route\('exportDebugLog'\)/.test(bridge) && /route\('shareDebugLog', uri\)/.test(bridge));
check('both are read-class methods', /export const READ_METHODS[^;]*'exportDebugLog'[^;]*'shareDebugLog'/s.test(bridge));
check('mock returns ok with a fake content uri', /async exportDebugLog\(\)[\s\S]{0,120}ok: true, uri: 'content:\/\//.test(mock) && /async shareDebugLog\(/.test(mock));

console.log('Kotlin and Rust');
check('module exposes exportDebugLog off the main thread (io)', /AsyncFunction\("exportDebugLog"\)[\s\S]{0,120}io\(promise\)[\s\S]{0,60}EngineHost\.exportDebugLog\(\)/.test(mod));
check('module exposes shareDebugLog through io', /AsyncFunction\("shareDebugLog"\)[\s\S]{0,140}EngineHost\.shareDebugLog\(uri\)/.test(mod));
check('host only shares uris of its own FileProvider debug_log path', /FileActions\.authority\(c\)/.test(host) && /"debug_log"/.test(host));
check('log file lives in cache/debug and replaces older ones', /File\(c\.cacheDir, DIR\)/.test(log) && /DIR = "debug"/.test(log) && /listFiles\(\)\?\.forEach \{ if \(it\.name != file\.name\) it\.delete\(\) \}/.test(log));
check('file holds version, device, Android, settings and 2,000 logcat lines',
  /info\.versionName/.test(log) && /Build\.MANUFACTURER/.test(log) && /Build\.MODEL/.test(log) && /Build\.VERSION\.SDK_INT/.test(log)
  && /MAX_LOGCAT_LINES = 2000/.test(log) && /"logcat", "-d", "-v", "threadtime", "--pid"/.test(log));
check('size is capped near 2 MB and the text is redacted', /MAX_BYTES = 2 \* 1024 \* 1024/.test(log) && /capBytes\(DebugLogRedactor\.redact\(logcat\(\)(, secrets)?\)/.test(log));
check('redactor covers query, Cookie, Authorization and sk- keys', /\\\?\[\^\\s"'<>\]\*/.test(log) && /Cookie/.test(log) && /Authorization/.test(log) && /sk-/.test(log));
check('config secrets are removed by key name', /password\|passwd\|cookie\|api_\?key/.test(log));
check('FileProvider has a cache-path for debug/', /<cache-path name="debug_log" path="debug\/" \/>/.test(paths));
check('Rust logs info and above to logcat tag MaglevCore', /TAG: &str = "MaglevCore"/.test(rustLog) && /<= Level::INFO/.test(rustLog) && /__android_log_write/.test(rustLog));
check('logcat writer is android-only (host tests still build)', /#\[cfg\(target_os = "android"\)\]\s*fn write_logcat/.test(rustLog) && /#\[cfg\(not\(target_os = "android"\)\)\]/.test(rustLog));
check('nativeInit installs it once', /crate::android_log::init\(\)/.test(rustJni));

console.log('About row and Dialog');
check('copy: row title and caption', /title: 'Export debug log'/.test(copy) && /subtitle: 'For bug reports'/.test(copy));
check('copy: dialog title, body and buttons', /dialogTitle: 'Share debug log\?'/.test(copy)
  && /dialogBody: 'The log can include file names and website addresses\. Send it only to someone you trust\.'/.test(copy)
  && /share: 'Share'/.test(copy) && /cancel: 'Cancel'/.test(copy));
check('copy: failure notice', /failed: "Couldn't make the debug log\."/.test(copy));
check('About has the row, opening the warning first', /aboutExtrasCopy\.debugLog\.title/.test(about) && /setLogWarning\(true\)/.test(about) && /<Dialog/.test(about));
check('Share exports, then opens the share sheet', /exportDebugLog\(\)[\s\S]{0,200}shareDebugLog\(made\.uri\)/.test(about));
check('an error shows the notice', /showNotice\(\{ message: aboutExtrasCopy\.debugLog\.failed \}\)/.test(about));

console.log('Settings index');
const entry = /"about-export-debug-log",\s*"Export debug log",\s*"about",[\s\S]*?\],\s*\)/.exec(index);
check('entry exists with the visible title', !!entry);
check('entry keywords: logs, debug, bug report, diagnostics, support',
  !!entry && ['logs', 'debug', 'bug report', 'diagnostics', 'support'].every((k) => entry[0].includes(`"${k}"`)));

console.log('Debug actions (pull request builds)');
const dbg = 'modules/maglev-engine/android/src/main/java/com/maglev/engine/debug/';
const actionsKt = read(dbg + 'DebugActions.kt');
const receiverKt = read(dbg + 'DebugActionReceiver.kt');
const debugModuleKt = read(dbg + 'MaglevDebugModule.kt');
const actionsTs = read('utils/debug/debugActions.ts');
const catalog = [...actionsKt.matchAll(/Entry\("(\w+)", "[^"]*", "(app|native)"/g)].map((m) => ({ name: m[1], runsIn: m[2] }));
const appNames = catalog.filter((e) => e.runsIn === 'app').map((e) => e.name).sort();
const tsNames = ((/APP_ACTIONS = \[([^\]]*)\]/.exec(actionsTs) || [])[1] || '').match(/\w+/g) || [];
check('the catalog lists the first set of actions', ['open', 'add_link', 'add_links', 'add_torrent', 'share_text', 'set_setting', 'transfer', 'undo', 'stop_maglev', 'sheet', 'press', 'back', 'list_actions'].every((n) => catalog.some((e) => e.name === n)));
check('every app action in the catalog has a JS handler, and no handler is missing from the catalog', JSON.stringify([...tsNames].sort()) === JSON.stringify(appNames));
check('receiver checks its action name and PrDebugHooks.enabled', /intent\.action != DebugActions\.ACTION/.test(receiverKt) && /!PrDebugHooks\.enabled\(context\)/.test(receiverKt));
check('the app side answers only in a build with hooks', /PrDebugHooks\.enabled\(it\)\) DebugActions\.finishFromApp/.test(debugModuleKt) && /ready && \(context\?\.let \{ PrDebugHooks\.enabled\(it\) \}/.test(debugModuleKt));
check('an app action with no app running says so in its answer file', /app_not_ready/.test(actionsKt) && /app_no_answer/.test(actionsKt) && /action-\$id\.json/.test(actionsKt));
check('answers are cleaned like the dump', /DebugLogRedactor\.redact\(o\.toString\(2\), secrets\)/.test(actionsKt));
check('debug module stays far below the 30-entry method limit', (debugModuleKt.match(/^\s{8}(Function|AsyncFunction|Events|OnCreate|OnDestroy|Name)\b/gm) || []).length < 30);
check('plugin adds both receivers behind the DUMP permission and removes both at level 0', /DEBUG_RECEIVERS/.test(read('plugins/withPrBuild.js')) && /android\.permission\.DUMP/.test(read('plugins/withPrBuild.js')));
const ciText = read('.github/workflows/ci.yml');
check('CI fails a release APK that has the action receiver or its action name', /HAS_ACTIONS" = "\$WANT_RECEIVER"/.test(ciText) && /HAS_ACTION_NAME" = "\$WANT_RECEIVER"/.test(ciText));
check('JS handler reads no cookies, tokens or history', !/cookie|history|getToken|signIn/i.test(actionsTs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/SECRET_KEY = [^\n]*/, '')));
check('Button and MorphButton report to the debug registry', /useDebugButton\(label/.test(read('components/ui/Button.tsx')) && /useDebugButton\(label/.test(read('components/ui/MorphButton.tsx')));
check('Sheet, Dialog and FloatingSheet mark their buttons as overlay buttons', ['components/ui/Sheet.tsx', 'components/ui/Dialog.tsx', 'components/browser/FloatingSheet.tsx'].every((f) => /OverlayScope\.Provider value>/.test(read(f))));
check('the root layout mounts the action host', /<DebugActionHost \/>/.test(read('app/_layout.tsx')));

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall debug log checks passed');
