#!/usr/bin/env node
// In-app updates: tag parsing, asset choice per ABI, state machine U1,
// the 24 h gate, managed sources, skipped versions, network and safe-to-install rules, issue URL. Pure plus a fake
// fetch. Needs Node 22.18+ (runs the TypeScript source directly).
process.removeAllListeners('warning');

const Module = require('module');
const fs0 = require('fs');

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

const SHA = 'a'.repeat(64);
const asset = (tag, abi, over = {}) => ({
  name: `Maglev-${tag}-${abi}.apk`,
  browser_download_url: `https://github.com/Kaos599/Maglev/releases/download/${tag}/Maglev-${tag}-${abi}.apk`,
  digest: `sha256:${SHA}`,
  size: 12345,
  ...over,
});
const release = (tag, over = {}) => ({
  tag_name: tag,
  html_url: `https://github.com/Kaos599/Maglev/releases/tag/${tag}`,
  body: '## What\'s new\n- one',
  draft: false,
  prerelease: false,
  assets: ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'universal'].map((a) => asset(tag, a)),
  ...over,
});

(async () => {
  Module.registerHooks({
    resolve(spec, ctx, next) {
      if (spec === 'expo-sqlite/kv-store') return { url: `stub:${spec}`, shortCircuit: true, format: 'commonjs' };
      return next(spec, ctx);
    },
    load(url, ctx, next) {
      if (url.startsWith('stub:')) {
        return { format: 'commonjs', shortCircuit: true, source: 'module.exports = { default: { getItemSync: () => null, setItemSync() {} } };' };
      }
      return next(url, ctx);
    },
  });
  const c = await import('../utils/update/check.ts');
  const m = await import('../utils/update/machine.ts');
  const r = await import('../utils/update/rules.ts');
  const prefs = await import('../utils/prefs/update.ts');

  console.log('[tags]');
  check('v0.23 parses', JSON.stringify(c.parseTag('v0.23')) === '{"major":0,"minor":23,"patch":0}');
  check('v1.0.1 parses with a patch', JSON.stringify(c.parseTag('v1.0.1')) === '{"major":1,"minor":0,"patch":1}');
  check('beta, four-part, bare and junk tags are ignored', ['v0.23-beta', 'v0.23.1-beta', 'v1.0.1.2', '0.23', 'v1', 'vx.y', '', null, 7].every((t) => c.parseTag(t) === null));
  check('minor and major compare', c.isNewer('v0.22', '0.21') && c.isNewer('v1.0', '0.99') && c.isNewer('v0.10', '0.9'));
  check('same or older is not newer', !c.isNewer('v0.21', '0.21') && !c.isNewer('v0.20', '0.21') && !c.isNewer('v0.9', '0.10'));
  check('a beta tag is never newer', !c.isNewer('v0.22-beta', '0.21') && !c.isNewer('v0.33-beta', '1.0'));
  check('patch ordering: 1.0 < 1.0.1 < 1.0.2 < 1.1 = 1.1.0 < 1.10', c.isNewer('v1.0.1', '1.0') && c.isNewer('v1.0.2', '1.0.1') && c.isNewer('v1.1', '1.0.2') && c.isNewer('v1.10', '1.1.0') && !c.isNewer('v1.1', '1.1.0') && !c.isNewer('v1.1.0', '1.1') && !c.isNewer('v1.0', '1.0.1') && !c.isNewer('v1.0.1', '1.0.1') && !c.isNewer('v1.1', '1.10'));
  check('a dev or pull request build is older than its own release, never newer than a later one', c.isNewer('v1.4', '1.4-dev.7') && c.isNewer('v1.4', '1.4-pr.12') && c.isNewer('v1.4.1', '1.4-dev.7') && !c.isNewer('v1.3.5', '1.4-dev.7') && !c.isNewer('v1.4', '1.5-dev.1') && !c.isNewer('v1.4', '1.4-nightly.7') && !c.isNewer('v1.4', '1.4-dev'));

  console.log('\n[assets]');
  check('ABI digits', c.abiForVersionCode(214) === 'arm64-v8a' && c.abiForVersionCode(211) === 'armeabi-v7a' && c.abiForVersionCode(213) === 'x86_64' && c.abiForVersionCode(210) === 'universal');
  check('unknown digit or junk has no ABI', c.abiForVersionCode(215) === null && c.abiForVersionCode(-1) === null && c.abiForVersionCode(null) === null && c.abiForVersionCode(2.5) === null);
  for (const [vc, abi] of [[214, 'arm64-v8a'], [211, 'armeabi-v7a'], [213, 'x86_64'], [210, 'universal']]) {
    const info = c.parseRelease(release('v0.22'), { version: '0.21', versionCode: vc });
    check(`versionCode ${vc} picks ${abi}`, !!info && info.apkUrl.endsWith(`-${abi}.apk`) && info.sha256 === SHA && info.version === '0.22' && info.tag === 'v0.22' && info.size === 12345);
  }
  const noDigest = release('v0.22', { assets: [asset('v0.22', 'arm64-v8a', { digest: null })] });
  check('a missing digest means no update for this phone', c.parseRelease(noDigest, { version: '0.21', versionCode: 214 }) === null);
  check('a malformed digest means no update', c.parseRelease(release('v0.22', { assets: [asset('v0.22', 'arm64-v8a', { digest: 'sha1:abc' })] }), { version: '0.21', versionCode: 214 }) === null);
  check('a missing ABI asset means no update', c.parseRelease(release('v0.22', { assets: [asset('v0.22', 'universal')] }), { version: '0.21', versionCode: 214 }) === null);
  check('a wrongly named asset is skipped', c.parseRelease(release('v0.22', { assets: [asset('v0.22', 'arm64-v8a', { name: 'app-arm64.apk' })] }), { version: '0.21', versionCode: 214 }) === null);
  check('digest hex is lowercased', c.parseRelease(release('v0.22', { assets: [asset('v0.22', 'arm64-v8a', { digest: `sha256:${'A'.repeat(64)}` })] }), { version: '0.21', versionCode: 214 }).sha256 === SHA);
  check('not newer gives null', c.parseRelease(release('v0.21'), { version: '0.21', versionCode: 214 }) === null);
  check('draft and prerelease give null', c.parseRelease(release('v0.22', { draft: true }), { version: '0.21', versionCode: 214 }) === null && c.parseRelease(release('v0.22', { prerelease: true }), { version: '0.21', versionCode: 214 }) === null);
  check('notes are capped at 4,000 characters', c.parseRelease(release('v0.22', { body: 'x'.repeat(9000) }), { version: '0.21', versionCode: 214 }).notes.length === 4000);
  check('plain notes drop markdown', c.plainNotes('## Hi\n- **bold** [site](http://x)\n\n\n\nend') === 'Hi\n• bold site\n\nend');

  console.log('\n[fetch]');
  const calls = [];
  const okFetch = (json, ok = true, status = 200) => async (url, init) => {
    calls.push({ url, init });
    return { ok, status, json: async () => json };
  };
  const inst = { version: '0.21', versionCode: 214 };
  const list = [release('v0.24.1-rc'), release('v0.22'), release('v0.23'), release('v0.25', { draft: true }), release('v0.26', { prerelease: true }), release('v0.27', { assets: [asset('v0.27', 'universal')] })];
  const got = await c.checkForUpdate(okFetch(list), inst);
  check('request is GET the 20 most recent releases with the right headers only', calls[0].url === 'https://api.github.com/repos/Kaos599/Maglev/releases?per_page=20' && calls[0].init.headers.Accept === 'application/vnd.github+json' && calls[0].init.headers['User-Agent'] === 'Maglev/0.21' && Object.keys(calls[0].init.headers).length === 2 && !('Authorization' in calls[0].init.headers));
  check('offers the highest release it can install, skipping unreadable tags, drafts, prereleases and releases with no APK for this phone', got && got.version === '0.23');
  check('the request omits credentials, so no github.com cookies go out', calls[0].init.credentials === 'omit');
  check('up to date gives null', (await c.checkForUpdate(okFetch([release('v0.21'), release('v0.20')]), inst)) === null && (await c.checkForUpdate(okFetch([]), inst)) === null);
  const fails = async (f) => {
    try {
      await c.checkForUpdate(f, inst);
      return null;
    } catch (e) {
      return e.kind;
    }
  };
  check('network failure throws', (await fails(async () => { throw new Error('offline'); })) === 'network');
  check('HTTP error throws', (await fails(okFetch({}, false, 403))) === 'status');
  check('unreadable body or a body that is not a list throws', (await fails(async () => ({ ok: true, status: 200, json: async () => { throw new Error('x'); } }))) === 'parse' && (await fails(okFetch(release('v0.22')))) === 'parse');
  const abortFetch = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  check('timeout aborts the request', (await (async () => { try { await c.checkForUpdate(abortFetch, inst, 20); return null; } catch (e) { return e.kind; } })()) === 'network');

  console.log('\n[24 h gate and managed sources]');
  const NOW = 1_800_000_000_000;
  const H = 3600_000;
  check('never checked is due', m.autoCheckDue({ now: NOW, lastCheckAt: null, autoCheck: true, managedBy: null }));
  check('23 h ago is not due', !m.autoCheckDue({ now: NOW, lastCheckAt: NOW - 23 * H, autoCheck: true, managedBy: null }));
  check('24 h ago is due', m.autoCheckDue({ now: NOW, lastCheckAt: NOW - 24 * H, autoCheck: true, managedBy: null }));
  check('a clock set back is due', m.autoCheckDue({ now: NOW, lastCheckAt: NOW + H, autoCheck: true, managedBy: null }));
  check('the toggle off is never due', !m.autoCheckDue({ now: NOW, lastCheckAt: null, autoCheck: false, managedBy: null }));
  for (const by of ['fdroid', 'obtainium', 'play']) check(`managed by ${by} is never due`, !m.autoCheckDue({ now: NOW, lastCheckAt: null, autoCheck: true, managedBy: by }));

  console.log('\n[U1 transitions]');
  const info = c.parseRelease(release('v0.22'), inst);
  const run = (events, from = m.initialState) => events.reduce((s, e) => m.reduce(s, e), from);
  const kind = (s) => s.kind;
  const found = [{ type: 'check' }, { type: 'checked', info, skippedVersion: null, manual: false }];
  check('Idle -> Checking', kind(run([{ type: 'check' }])) === 'checking');
  check('Checking -> UpToDate', kind(run([{ type: 'check' }, { type: 'checked', info: null, skippedVersion: null, manual: true }])) === 'upToDate');
  check('Checking -> Available', kind(run(found)) === 'available');
  check('a stale find goes back to Checking; Downloading ignores it', (() => { const av = run(found); return kind(m.reduce(av, { type: 'stale' })) === 'checking' && kind(m.reduce(m.reduce(av, { type: 'download' }), { type: 'stale' })) === 'downloading'; })());
  check('Checking -> CheckFailed', kind(run([{ type: 'check' }, { type: 'checkFailed' }])) === 'checkFailed');
  check('CheckFailed can check again', kind(run([{ type: 'check' }, { type: 'checkFailed' }, { type: 'check' }])) === 'checking');
  check('a check is ignored while checking', kind(run([{ type: 'check' }, { type: 'check' }])) === 'checking');
  check('Available -> Waiting in ask mode', kind(run([...found, { type: 'route', mode: 'ask', unmetered: true }])) === 'waiting');
  check('Available -> Downloading in download mode on Wi-Fi', kind(run([...found, { type: 'route', mode: 'download', unmetered: true }])) === 'downloading');
  check('Available -> Downloading in auto mode on Wi-Fi', kind(run([...found, { type: 'route', mode: 'auto', unmetered: true }])) === 'downloading');
  check('Available -> WaitingForWifi on mobile data', kind(run([...found, { type: 'route', mode: 'download', unmetered: false }])) === 'waitingForWifi');
  check('WaitingForWifi -> Downloading', kind(run([...found, { type: 'route', mode: 'download', unmetered: false }, { type: 'wifi' }])) === 'downloading');
  check('the user can start a download from Available, Waiting and WaitingForWifi', ['ask', 'download'].every((mode) => kind(run([...found, { type: 'route', mode, unmetered: false }, { type: 'download' }])) === 'downloading') && kind(run([...found, { type: 'download' }])) === 'downloading');
  const dl = [...found, { type: 'download' }];
  check('progress updates bytes and total', (() => { const s = run([...dl, { type: 'progress', bytes: 10, total: 100 }]); return s.bytes === 10 && s.total === 100; })());
  check('progress with unknown total keeps the known one', run([...dl, { type: 'progress', bytes: 10, total: 0 }]).total === info.size);
  check('Downloading -> Ready(path)', (() => { const s = run([...dl, { type: 'downloaded', path: '/x.apk' }]); return s.kind === 'ready' && s.path === '/x.apk'; })());
  check('Downloading -> DownloadFailed(code) -> Available', (() => { const f = run([...dl, { type: 'downloadFailed', code: 'NETWORK' }]); return f.kind === 'downloadFailed' && f.code === 'NETWORK' && kind(m.reduce(f, { type: 'dismissFailure' })) === 'available'; })());
  const ready = [...dl, { type: 'downloaded', path: '/x.apk' }];
  const inst1 = run([...ready, { type: 'readyRoute', mode: 'auto', safe: true }]);
  check('Ready -> Installing (silent) in auto mode when safe', inst1.kind === 'installing' && inst1.silent === true);
  check('Ready -> ReadyAsk in auto mode when not safe', kind(run([...ready, { type: 'readyRoute', mode: 'auto', safe: false }])) === 'readyAsk');
  check('Ready -> ReadyAsk in download and ask modes even when safe', ['download', 'ask'].every((mode) => kind(run([...ready, { type: 'readyRoute', mode, safe: true }])) === 'readyAsk'));
  check('ReadyAsk -> Installing when auto finds a safe moment', kind(run([...ready, { type: 'readyRoute', mode: 'auto', safe: false }, { type: 'readyRoute', mode: 'auto', safe: true }])) === 'installing');
  const tapped = run([...ready, { type: 'readyRoute', mode: 'download', safe: true }, { type: 'install' }]);
  check('ReadyAsk -> Installing on a tap (not silent)', tapped.kind === 'installing' && tapped.silent === false);
  check('Installing -> NeedsPermission', kind(run([{ type: 'installStatus', status: 'needs_permission' }], tapped)) === 'needsPermission');
  const perm = run([{ type: 'installStatus', status: 'needs_permission' }], tapped);
  const back = m.reduce(perm, { type: 'permissionReturned' });
  check('NeedsPermission -> Installing once on return', back.kind === 'installing' && back.retried === true);
  check('a second permission miss does not retry again', (() => { const p2 = m.reduce(back, { type: 'installStatus', status: 'needs_permission' }); return p2.kind === 'needsPermission' && m.reduce(p2, { type: 'permissionReturned' }) === p2; })());
  check('Installing -> NeedsUser', kind(run([{ type: 'installStatus', status: 'needs_user' }], tapped)) === 'needsUser');
  check('started keeps Installing', kind(run([{ type: 'installStatus', status: 'started' }], tapped)) === 'installing');
  check('Installing -> Done', kind(run([{ type: 'installed' }], tapped)) === 'done');
  check('NeedsUser -> Done', kind(run([{ type: 'installed' }], run([{ type: 'installStatus', status: 'needs_user' }], tapped))) === 'done');
  check('Installing -> InstallFailed, then a tap installs again', (() => { const f = run([{ type: 'installFailed', code: 'INSTALL_FAILED' }], tapped); return f.kind === 'installFailed' && kind(m.reduce(f, { type: 'install' })) === 'installing'; })());
  check('Restore: a file from an earlier run is Ready', kind(run([{ type: 'restore', info, path: '/x.apk' }])) === 'ready');
  check('Restore of an available release: check, checked(manual), route puts it back in Waiting, WaitingForWifi or Downloading', kind(run([{ type: 'check' }, { type: 'checked', info, skippedVersion: null, manual: true }, { type: 'route', mode: 'ask', unmetered: true }])) === 'waiting' && kind(run([{ type: 'check' }, { type: 'checked', info, skippedVersion: null, manual: true }, { type: 'route', mode: 'download', unmetered: false }])) === 'waitingForWifi' && kind(run([{ type: 'check' }, { type: 'checked', info, skippedVersion: null, manual: true }, { type: 'route', mode: 'download', unmetered: true }])) === 'downloading');
  check('Restore is ignored after a check started', kind(run([{ type: 'check' }, { type: 'restore', info, path: '/x.apk' }])) === 'checking');
  check('events that do not apply change nothing', (() => { const s = m.initialState; return m.reduce(s, { type: 'downloaded', path: '/x' }) === s && m.reduce(s, { type: 'installed' }) === s && m.reduce(s, { type: 'install' }) === s && m.reduce(s, { type: 'skip' }) === s; })());

  console.log('\n[skippedVersion]');
  const skipped = run([{ type: 'check' }, { type: 'checked', info, skippedVersion: '0.22', manual: false }]);
  check('the automatic check ignores a skipped version', skipped.kind === 'skipped' && skipped.version === '0.22');
  check('the manual check still shows it', kind(run([{ type: 'check' }, { type: 'checked', info, skippedVersion: '0.22', manual: true }])) === 'available');
  check('a newer version than the skipped one shows', kind(run([{ type: 'check' }, { type: 'checked', info, skippedVersion: '0.21', manual: false }])) === 'available');
  check('Available, Waiting, Ready and ReadyAsk can be skipped', [found, [...found, { type: 'route', mode: 'ask', unmetered: true }], ready, [...ready, { type: 'readyRoute', mode: 'ask', safe: true }]].every((evs) => { const s = m.reduce(run(evs), { type: 'skip' }); return s.kind === 'skipped' && s.version === '0.22'; }));
  check('Downloading cannot be skipped', kind(m.reduce(run(dl), { type: 'skip' })) === 'downloading');
  check('a skipped state can be checked again', kind(m.reduce(skipped, { type: 'check' })) === 'checking');

  console.log('\n[managed]');
  for (const by of ['accrescent', 'store']) check(`managed by ${by} is never due`, !m.autoCheckDue({ now: NOW, lastCheckAt: null, autoCheck: true, managedBy: by }));
  const copy = fs0.readFileSync(require('path').join(__dirname, '../constants/copy.ts'), 'utf8');
  check('About copy for Accrescent and other stores', /'Updates come from Accrescent\.'/.test(copy) && /'Updates come from the app store you installed Maglev from\.'/.test(copy));
  for (const by of ['fdroid', 'obtainium', 'play']) check(`Any -> Managed(${by})`, [m.initialState, run(found), run(ready), tapped].every((s) => { const x = m.reduce(s, { type: 'managed', by }); return x.kind === 'managed' && x.by === by; }));
  const managed = m.reduce(m.initialState, { type: 'managed', by: 'play' });
  check('Managed is final: no check, download or install', ['check', 'download', 'install', 'wifi'].every((t) => m.reduce(managed, { type: t }) === managed) && m.reduce(managed, { type: 'route', mode: 'auto', unmetered: true }) === managed);

  console.log('\n[network and safe-to-install]');
  const wifi = { connected: true, metered: false, vpn: false };
  const mobile = { connected: true, metered: true, vpn: false };
  const free = { wifiOnly: false, vpnOnly: false };
  check('offline blocks everything', !r.networkAllows({ ...wifi, connected: false }, free) && !r.networkAllows(null, free));
  check('mobile data is fine unless Wi-Fi only is on', r.networkAllows(mobile, free) && !r.networkAllows(mobile, { wifiOnly: true, vpnOnly: false }));
  check('VPN only blocks a link with no VPN', !r.networkAllows(wifi, { wifiOnly: false, vpnOnly: true }) && r.networkAllows({ ...wifi, vpn: true }, { wifiOnly: false, vpnOnly: true }));
  check('automatic downloads need an unmetered link', r.autoDownloadAllowed(wifi, free) && !r.autoDownloadAllowed(mobile, free));
  const facts = (over = {}) => ({ now: NOW, lastUploadAt: null, torrents: [], downloads: [], ...over });
  check('idle is safe', r.safeToInstall(facts()));
  check('a downloading torrent is not safe', !r.safeToInstall(facts({ torrents: [{ state: 'DOWNLOADING', upBps: 0 }] })));
  check('a torrent moving files is not safe', !r.safeToInstall(facts({ torrents: [{ state: 'MOVING' }] })));
  check('seeding with upload is not safe', !r.safeToInstall(facts({ torrents: [{ state: 'SEEDING', upBps: 5 }] })));
  check('seeding with no upload is safe', r.safeToInstall(facts({ torrents: [{ state: 'SEEDING', upBps: 0 }] })));
  check('upload in the last 60 s is not safe, older is', !r.safeToInstall(facts({ lastUploadAt: NOW - 59_000 })) && r.safeToInstall(facts({ lastUploadAt: NOW - 61_000 })));
  check('a running plain or stream download is not safe', ['downloading', 'resolving', 'verifying'].every((state) => !r.safeToInstall(facts({ downloads: [{ state }] }))));
  check('an open player screen is not safe', !r.safeToInstall(facts({ playerOpen: true })) && r.safeToInstall(facts({ playerOpen: false })));
  // The telemetry event carries plain and stream downloads in `downloads` (TelemetryEvent in MaglevEngine.types.ts,
  // read by EngineContext and by utils/update/index.ts, which feeds `e.downloads` to safeToInstall).
  const fs = require('fs');
  const types = fs.readFileSync(require('path').join(__dirname, '../modules/maglev-engine/src/MaglevEngine.types.ts'), 'utf8');
  const idx = fs.readFileSync(require('path').join(__dirname, '../utils/update/index.ts'), 'utf8');
  check('telemetry carries plain and stream downloads in `downloads`, and the updater reads that field', /interface TelemetryEvent \{[^}]*downloads\?: DownloadSnapshot\[\]/s.test(types) && /downloads: e\.downloads \?\? \[\]/.test(idx) && /safeToInstall\(\{[^}]*\.\.\.telemetry/.test(idx));
  check('every running download state blocks an install', ['resolving', 'downloading', 'verifying'].every((state) => !r.safeToInstall(facts({ downloads: [{ state }] }))));
  check('paused and finished transfers are safe', r.safeToInstall(facts({ torrents: [{ state: 'PAUSED' }, { state: 'COMPLETED' }], downloads: [{ state: 'paused' }, { state: 'finished' }] })));

  console.log('\n[prefs]');
  const d = prefs.defaultUpdatePrefs();
  check('defaults: download mode, auto check on', d.updateMode === 'download' && d.updateAutoCheck === true && d.lastCheckAt === null && d.skippedVersion === null && d.pending === null);
  check('junk falls back to defaults', JSON.stringify(prefs.normalizeUpdatePrefs({ updateMode: 'x', updateAutoCheck: 'no', lastCheckAt: 'now', skippedVersion: 3, pending: 7, refused: 'x' })) === JSON.stringify({ ...d, updateAutoCheck: true }));
  check('modes and the toggle are kept', prefs.normalizeUpdatePrefs({ updateMode: 'auto', updateAutoCheck: false }).updateMode === 'auto' && prefs.normalizeUpdatePrefs({ updateAutoCheck: false }).updateAutoCheck === false);
  check('showHighlights defaults on, only false turns it off, and toNativeConfig never reads it', d.showHighlights === true && prefs.normalizeUpdatePrefs({ showHighlights: 'no' }).showHighlights === true && prefs.normalizeUpdatePrefs({ showHighlights: false }).showHighlights === false && !/showHighlights/.test(fs.readFileSync(require('path').join(__dirname, '../modules/maglev-engine/src/toNativeConfig.ts'), 'utf8')));
  const pend = prefs.normalizeUpdatePrefs({ pending: { info, path: '/x.apk' } }).pending;
  check('a pending update survives normalizing', pend && pend.path === '/x.apk' && pend.info.sha256 === SHA && pend.info.version === '0.22');
  check('a pending update without a good hash is dropped', prefs.normalizeUpdatePrefs({ pending: { info: { ...info, sha256: 'zz' }, path: '/x.apk' } }).pending === null);
  check('available and notifiedVersion default to null and survive normalizing', d.available === null && d.notifiedVersion === null && (() => { const n = prefs.normalizeUpdatePrefs({ available: info, notifiedVersion: 'ready:0.22' }); return n.available && n.available.sha256 === SHA && n.notifiedVersion === 'ready:0.22'; })());
  check('an available update without a good hash is dropped', prefs.normalizeUpdatePrefs({ available: { ...info, sha256: 'zz' } }).available === null);
  check('round-trips through update', prefs.updateUpdatePrefs({ updateMode: 'ask', skippedVersion: '0.23', lastCheckAt: NOW }).updateMode === 'ask' && prefs.getUpdatePrefs().skippedVersion === '0.23' && prefs.getUpdatePrefs().lastCheckAt === NOW);

  console.log('\n[report a bug]');
  const url = c.buildIssueUrl({ version: '0.21', android: '14', device: 'Google Pixel 8 & Co/x?' });
  check('opens the bug form with every value encoded', url === 'https://github.com/Kaos599/Maglev/issues/new?template=bug.yml&version=0.21&android=14&device=Google%20Pixel%208%20%26%20Co%2Fx%3F');
  check('a hostile value cannot add a parameter', !/[?&]evil=/.test(c.buildIssueUrl({ version: '1&evil=1', android: '#', device: '"><b>' })) && c.buildIssueUrl({ version: '1&evil=1', android: '#', device: 'a' }).includes('version=1%26evil%3D1'));

  check('device name does not repeat the maker', c.deviceLabel('motorola', 'motorola edge 60 pro') === 'motorola edge 60 pro' && c.deviceLabel('Google', 'Pixel 8') === 'Google Pixel 8' && c.deviceLabel('samsung', 'SM-S918B') === 'samsung SM-S918B' && c.deviceLabel(undefined, 'X1') === 'X1' && c.deviceLabel('OnePlus', '') === 'OnePlus');

  console.log('\n[hardening]');
  const au = await import('../utils/update/audit.ts');
  const cp = require('path');
  const upIdx = fs.readFileSync(cp.join(__dirname, '../utils/update/index.ts'), 'utf8');
  const upUi = fs.readFileSync(cp.join(__dirname, '../app/settings/updates.tsx'), 'utf8');
  // 4: one check at a time
  check('checks are single-flight by kind: the same kind joins, a manual or unsigned one waits for another kind and then runs its own, a manual Check again never inherits the automatic one, and only this run routes what it found', /type FlightKey = 'auto' \| 'manual' \| 'unsigned' \| 'recheck:auto' \| 'recheck:manual'/.test(upIdx) && /cur\.key === key \|\| \(key === 'auto' && cur\.key === 'manual'\)/.test(upIdx) && /await cur\.p\.catch/.test(upIdx) && /singleFlight\(opts\.manual \? 'manual' : 'auto'/.test(upIdx) && /singleFlight\('unsigned'/.test(upIdx) && /singleFlight\(manual \? 'recheck:manual' : 'recheck:auto'/.test(upIdx) && /after\.kind === 'available'\) await routeFound\(t\)/.test(upIdx));
  // 5: the day is used up only by a success; a failure waits an hour
  check('lastCheckAt is written only by a successful check, a failure or a thin github.com answer writes lastCheckFailedAt', /const info = await runCheck\(t\);\s+\/\/ Only a check that got an answer counts for the 24 h gate\.\s+noteCheckDone\(!!info\)/.test(upIdx) && /function noteCheckDone\(found: boolean\)[\s\S]*?checkSource === 'github' && !found\) noteCheckFailed\(\);\s+else updateUpdatePrefs\(\{ lastCheckAt: Date\.now\(\) \}\)/.test(upIdx) && /lastCheckFailedAt: Date\.now\(\)/.test(upIdx) && (upIdx.match(/updateUpdatePrefs\(\{ lastCheckAt/g) || []).length === 1);
  check('a failed automatic check is due again after an hour, not before; a success still waits 24 h', !m.autoCheckDue({ now: NOW, lastCheckAt: NOW - 30 * H, lastFailAt: NOW - 59 * 60_000, autoCheck: true, managedBy: null }) && m.autoCheckDue({ now: NOW, lastCheckAt: NOW - 30 * H, lastFailAt: NOW - 61 * 60_000, autoCheck: true, managedBy: null }) && !m.autoCheckDue({ now: NOW, lastCheckAt: NOW - 2 * H, lastFailAt: NOW - 61 * 60_000, autoCheck: true, managedBy: null }) && m.autoCheckDue({ now: NOW, lastCheckAt: null, lastFailAt: null, autoCheck: true, managedBy: null }));
  check('lastCheckFailedAt defaults to null and survives normalizing', prefs.defaultUpdatePrefs().lastCheckFailedAt === null && prefs.normalizeUpdatePrefs({ lastCheckFailedAt: NOW }).lastCheckFailedAt === NOW && prefs.normalizeUpdatePrefs({ lastCheckFailedAt: 'x' }).lastCheckFailedAt === null);
  // 6: tapped Download on mobile data with Wi-Fi only waits for Wi-Fi
  check('Downloading -> WaitingForWifi (holdForWifi); only from Downloading', kind(run([...dl, { type: 'holdForWifi' }])) === 'waitingForWifi' && kind(m.reduce(run(found), { type: 'holdForWifi' })) === 'available');
  check('and WaitingForWifi downloads when Wi-Fi returns', kind(run([...dl, { type: 'holdForWifi' }, { type: 'wifi' }])) === 'downloading');
  check('Wi-Fi only waits, VPN only and offline fail', r.blockedDownloadOutcome('wifiOnly') === 'waitForWifi' && r.blockedDownloadOutcome('vpnOnly') === 'fail' && r.blockedDownloadOutcome(null) === 'fail');
  check('downloadNow holds for Wi-Fi and watches for it; the card shows the rule text and Open network settings, and no Download or dead Try again', /dispatch\(\{ type: 'holdForWifi' \}, 'tap'\);\s+startWifiWatch\(\)/.test(upIdx) && /waitingOnRule \? c\.waitingForWifiRule : c\.waitingForWifi/.test(upUi) && /\|\| state\.kind === 'waitingForWifi' \? getBlockedBy\(\)/.test(upUi) && /&& !waitingOnRule;/.test(upUi) && /Waiting for Wi-Fi\. Wi-Fi only is on in Settings → Network\./.test(copy));
  // 7: every code that drops the find re-checks and offers no retry
  check('DROPS_FIND has the four codes; only CANT_INSTALL_HERE, UPDATE_PULLED and UPDATE_SUPERSEDED re-check at once, UPDATE_INVALID never does (it would loop)', JSON.stringify(r.DROPS_FIND) === JSON.stringify(['UPDATE_INVALID', 'CANT_INSTALL_HERE', 'UPDATE_PULLED', 'UPDATE_SUPERSEDED']) && JSON.stringify(r.RECHECK_ON) === JSON.stringify(['CANT_INSTALL_HERE', 'UPDATE_PULLED', 'UPDATE_SUPERSEDED']) && /if \(RECHECK_ON\.includes\(res\.code\)\) void checkNow\(\{ manual: false \}\)/.test(upIdx) && /if \(RECHECK_ON\.includes\(code\)\) void checkNow/.test(upIdx) && /if \(res\.code === 'UPDATE_INVALID'\) refuse\(info\.sha256\)/.test(upIdx) && /if \(held\) refuse\(held\.sha256\)/.test(upIdx));
  check('a refused file is skipped by the automatic path for 24 h, then allowed; the manual path and a tap are never blocked', (() => { const SH = 'c'.repeat(64); const l = r.addRefused([], SH, NOW); return r.isRefused(l, SH, NOW + 23 * H) && !r.isRefused(l, SH, NOW + 25 * H) && !r.isRefused(l, 'd'.repeat(64), NOW) && r.addRefused(Array.from({ length: 9 }, (_, k) => ({ sha256: String(k).repeat(64).slice(0, 64), at: NOW })), SH, NOW).length === 8; })() && /isRefused\(getUpdatePrefs\(\)\.refused, state\.info\.sha256, Date\.now\(\)\)\) return;/.test(upIdx) && prefs.defaultUpdatePrefs().refused.length === 0 && prefs.normalizeUpdatePrefs({ refused: [{ sha256: 'c'.repeat(64), at: NOW }, { sha256: 'bad', at: 1 }] }).refused.length === 1);
  check('a Wi-Fi wait on the rule ends when the setting is off, not before: pollWifi needs the rule off, resume and the screen coming back both re-read it, and the card reads the live setting', /ruleCleared = blockedBy === 'wifiOnly' && !rules\(\)\.wifiOnly && networkAllows\(net, rules\(\)\)/.test(upIdx) && /recheckWifiWait = \(\): Promise<void> => pollWifi\(\)/.test(upIdx) && /useFocusEffect/.test(upUi) && /blockedBy === 'wifiOnly' && wifiOnlyIsOn\(\)/.test(upUi));
  check('a find that waited is routed when the daily recheck says it is still the pick', /if \(!manual && state\.kind === 'available'\) await routeFound\(t\);\s+return 'same'/.test(upIdx));
  check('the card offers Try again only while the find still exists', /state\.kind === 'downloadFailed' && !dropsFind\(state\.code\)/.test(upUi) && /state\.kind === 'installFailed' && !dropsFind\(state\.code\)/.test(upUi));
  // 8: a way out of Installing
  check('Installing -> ReadyAsk (installStalled), only from Installing', kind(m.reduce(tapped, { type: 'installStalled' })) === 'readyAsk' && m.reduce(tapped, { type: 'installStalled' }).path === '/x.apk' && kind(m.reduce(run(found), { type: 'installStalled' })) === 'available');
  check('stalled: no live session means stalled; a live session is never stalled by time alone; with no answer, two minutes count', r.installStalled({ live: false, since: NOW, now: NOW }) && !r.installStalled({ live: true, since: NOW - 10 * r.INSTALL_WAIT_MS, now: NOW }) && !r.installStalled({ live: null, since: NOW - 1000, now: NOW }) && r.installStalled({ live: null, since: NOW - 3 * 60_000, now: NOW }) && r.INSTALL_WAIT_MS === 120_000);
  check('resume replays a stored result and forgets only that result after applying it, never fires while the install call is on its way, and an automatic install does not loop on a stalled file', /async function reconcileInstall/.test(upIdx) && /installStatus\(null\)/.test(upIdx) && /handleInstallResult\(res\.result\);[\s\S]*?installStatus\(res\.result\.resultId\)/.test(upIdx) && /installCalling/.test(upIdx) && /stalledSha === state\.info\.sha256\) return;/.test(upIdx) && /await reconcileInstall\(\);/.test(upIdx) && /failure = \{ code: e\.code, retryAt: e\.retryAt \?\? null \}/.test(upIdx) && /The install didn't finish\. Tap Install to try again\./.test(copy) && /getInstallStalled\(\) \? updateCopy\.notices\.installDidntFinish/.test(upUi));
  check('while Installing, the resume reconcile also runs every two minutes in front, so an answer ignored natively for a forgotten session cannot leave the card waiting; it stops when Installing ends', /function armInstallWatch\(\)/.test(upIdx) && /setTimeout\([\s\S]*?reconcileInstall\(\)[\s\S]*?armInstallWatch\(\)[\s\S]*?INSTALL_WAIT_MS\)/.test(upIdx) && /installingSince = Date\.now\(\);\s*armInstallWatch\(\);/.test(upIdx) && /installingSince = null;\s*stopInstallWatch\(\);/.test(upIdx));
  check('an event about another install session is dropped, so an abandoned old session cannot cancel the new one', /installSession = res\.sessionId/.test(upIdx) && /e\.sessionId !== installSession\) return;/.test(upIdx) && /sessionId\?: number/.test(fs.readFileSync(cp.join(__dirname, '../modules/maglev-engine/src/MaglevEngine.types.ts'), 'utf8')));
  check('a session that stays live with no answer for half an hour is stalled too', r.INSTALL_LIVE_MAX_MS === 30 * 60_000 && r.installStalled({ live: true, since: NOW - 31 * 60_000, now: NOW }) && !r.installStalled({ live: true, since: NOW - 29 * 60_000, now: NOW }));
  // 2/3: the messages
  const T = new Date(2026, 11, 1, 14, 20).getTime();
  check('the retry time is local HH:mm', r.clockTime(T) === '14:20' && r.clockTime(new Date(2026, 11, 1, 9, 5).getTime()) === '09:05');
  check('a rate-limited check says when to try again, an install recheck too, and the generic line stays for other failures', /GitHub is busy right now\. Try again after \$\{time\}\./.test(copy) && /Try again after \$\{time\}\./.test(copy) && /f\.code === 'RATE_LIMITED' \? updateCopy\.check\.busy\(/.test(upUi) && /n\.checkFirstAt\(clockTime\(at\)\)/.test(upUi) && /failure = \{ code: res\.code, retryAt: res\.retryAt \?\? null \}/.test(upIdx));
  // 9: audit
  check('audit fields are cleaned: 40 characters, letters, digits and _ . : + > - only', au.cleanAuditField('https://x.y/a?token=1 b') === 'https:__x.y_a_token_1_b' && au.cleanAuditField('a'.repeat(99)).length === 40 && au.auditArgs('tap', 'download', 'available', 'downloading', null)[4] === null && au.auditArgs('tap', 'e', 'a', 'b', 'NETWORK')[4] === 'NETWORK');
  check('every state change goes to the audit trail with its trigger, except progress ticks', /if \(e\.type !== 'progress'\) audit\(trigger, e\.type, before\.kind, next\.kind, codeOf\(e\)\)/.test(upIdx) && /recordUpdateEvent\(\.\.\.auditArgs/.test(upIdx) && ["'tap'", "'auto'", "'restore'"].every((t) => upIdx.includes(t)));
  const brg = fs.readFileSync(cp.join(__dirname, '../modules/maglev-engine/src/MaglevNativeBridge.ts'), 'utf8');
  const mck = fs.readFileSync(cp.join(__dirname, '../modules/maglev-engine/src/MaglevMockEngine.ts'), 'utf8');
  check('the bridge and the mock carry installStatus(consumeId) and recordUpdateEvent', /public installStatus\(consumeId: number \| null\)/.test(brg) && /public recordUpdateEvent\(/.test(brg) && /async installStatus\(_consumeId: number \| null\)/.test(mck) && /async recordUpdateEvent\(\)/.test(mck));
  check('the unsigned manual check stays: a warning, never kept, never silent', /updateCopy\.unsigned\.dialogBody/.test(upUi) && /manual: true \}, 'tap'\)/.test(upIdx) && /checkNote = \{ reason: res\.reason, newerAndroid: null \}/.test(upIdx));
  {
    const hook = fs.readFileSync(cp.join(__dirname, '../components/settings/updates/useHasUpdate.ts'), 'utf8');
    const types = fs.readFileSync(cp.join(__dirname, '../modules/maglev-engine/src/MaglevEngine.types.ts'), 'utf8');
    const mf = fs.readFileSync(cp.join(__dirname, 'update-manifest.js'), 'utf8');
    const mach = fs.readFileSync(cp.join(__dirname, '../utils/update/machine.ts'), 'utf8');
    const rl = fs.readFileSync(cp.join(__dirname, '../utils/update/rules.ts'), 'utf8');
    const bnd = fs.readFileSync(cp.join(__dirname, '../handbook/engine-boundary.md'), 'utf8');
    const instF = (code) => ({ kind: 'installFailed', info: { version: '9.9', sha256: 'a'.repeat(64), size: 1 }, path: '/x.apk', code });
    const dlF = (code) => ({ kind: 'downloadFailed', info: { version: '9.9', sha256: 'a'.repeat(64), size: 1 }, code });
    check('Later on a failure that dropped its find goes back to Idle (install or download); one that keeps it does not', ['UPDATE_INVALID', 'CANT_INSTALL_HERE', 'UPDATE_PULLED', 'UPDATE_SUPERSEDED'].every((c) => m.reduce(instF(c), { type: 'dismissFailure' }).kind === 'idle' && m.reduce(dlF(c), { type: 'dismissFailure' }).kind === 'idle') && m.reduce(instF('INSTALL_FAILED'), { type: 'dismissFailure' }).kind === 'installFailed' && m.reduce(dlF('NETWORK'), { type: 'dismissFailure' }).kind === 'available');
    check('a failure that dropped its find is no update: Check for updates shows, and the card offers Check again and its Later dismisses', /const dropped = \(update\.kind === 'downloadFailed' \|\| update\.kind === 'installFailed'\) && dropsFind\(update\.code\);/.test(hook) && /const info = dropped \? null : updateInfoOf\(update\);/.test(hook) && /if \(failed\) dismissFailure\(\);/.test(upUi) && /failed && dropsFind\(state\.code\) \? \(\s*<Button\s*label=\{c\.checkAgain\}[\s\S]*?dismissFailure\(\);\s*onClose\(\);\s*void checkNow\(\{ manual: true \}\);/.test(upUi));
    check('the updater codes are EngineErrorCodes and the rate-limit check needs no cast', ['RATE_LIMITED', 'MANAGED', 'FOREIGN_BUILD', 'CANT_INSTALL_HERE', 'UPDATE_PULLED', 'UPDATE_SUPERSEDED', 'CHECK_FIRST', 'INSTALL_BLOCKED', 'UPDATE_INVALID', 'STORAGE_FULL', 'INSTALL_FAILED', 'INSTALL_CANCELLED'].every((c) => types.includes(`| '${c}'`)) && !/'RATE_LIMITED' as string/.test(upIdx));
    check('check-release loads the published tags before its local verify, like sign and verify', /cmd === 'sign' \|\| cmd === 'verify' \|\| cmd === 'check-release'\) \{\s*\/\/[^\n]*\n?[\s\S]{0,40}try \{\s*await R\.loadPublishedTags\(\);/.test(mf) || /cmd === 'sign' \|\| cmd === 'verify' \|\| cmd === 'check-release'\)[\s\S]{0,200}R\.loadPublishedTags\(\)/.test(mf));
    check('dropping a pulled find in the app clears its available and ready notices', /function dropPulled[\s\S]*?clearUpdateNotice\('available'\)[\s\S]*?clearUpdateNotice\('ready'\)[\s\S]*?\n\}/.test(upIdx));
    check('a live session with no answer stalls after 30 min, and the comments and the boundary say so', /INSTALL_LIVE_MAX_MS = 30 \* 60_000/.test(rl) && /thirty minutes passed with no answer while the session stays\s+\*?\s*live/.test(upIdx) && /no answer for thirty minutes while the session/.test(mach) && /after thirty minutes with no answer while the session stays live/.test(bnd));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
