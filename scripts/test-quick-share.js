#!/usr/bin/env node
// Quick share: plugin manifest output, the setting round trip, link classification
// (shared fixture with the Kotlin test) and the native wiring. Needs Node 22.18+ (runs the TypeScript source directly).
process.removeAllListeners('warning');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const ENGINE_KT = 'modules/maglev-engine/android/src/main/java/com/maglev/engine/';

async function main() {
  // --- classification: fixture shared with ShareClassifyTest.kt ---
  console.log('classification');
  const { classifyShare } = await import('../modules/maglev-engine/src/shareClassify.ts');
  const vectors = JSON.parse(read('modules/maglev-engine/src/shareClassify.fixture.json'));
  check('fixture has the five kinds', ['magnet', 'torrent_file', 'file_link', 'web_page', 'none'].every((k) => vectors.some((v) => v.kind === k)));
  for (const v of vectors) {
    const got = classifyShare(v.text, v.mime);
    let ok = true;
    try {
      assert.deepStrictEqual({ kind: got.kind, source: got.source, name: got.name, infoHash: got.infoHash }, { kind: v.kind, source: v.source, name: v.name, infoHash: v.infoHash });
    } catch (e) {
      ok = false;
    }
    check(`classify: ${v.label}`, ok, JSON.stringify(got));
  }
  const kt = read(ENGINE_KT + 'share/ShareClassify.kt');
  check('Kotlin classifier exists with the same entry point', /object ShareClassify/.test(kt) && /fun classify\(text: String\?, mime: String\?\)/.test(kt));
  const ktTest = read('modules/maglev-engine/android/src/test/java/com/maglev/engine/share/ShareClassifyTest.kt');
  check('Kotlin test reads the shared fixture', /shareClassify\.fixture\.json/.test(ktTest));

  // --- the setting round trip (AGENTS.md rule 6) ---
  console.log('setting: add without asking');
  const { DEFAULT_SETTINGS } = await import('../modules/maglev-engine/src/MaglevSettings.types.ts');
  const { migrateSettings, MaglevSettingsStore } = await import('../modules/maglev-engine/src/MaglevSettingsStore.ts');
  const { toGovernance } = await import('../modules/maglev-engine/src/toNativeConfig.ts');
  check('default is off', DEFAULT_SETTINGS.storage.addWithoutAsking === false);
  check('governance carries it (off)', toGovernance(DEFAULT_SETTINGS).quickAdd === false);
  const on = migrateSettings({ version: 3, settings: { storage: { addWithoutAsking: true }, appearance: { mode: 'light' } } });
  check('migrate keeps a stored true', on.storage.addWithoutAsking === true);
  check('migrate fills an old payload with false', migrateSettings({ version: 2, settings: { storage: {} } }).storage.addWithoutAsking === false);
  check('migrate ignores a wrong type', migrateSettings({ settings: { storage: { addWithoutAsking: 'yes' } } }).storage.addWithoutAsking === false);
  check('governance carries it (on) and the appearance mode', toGovernance(on).quickAdd === true && toGovernance(on).appearanceMode === 'light');
  const store = MaglevSettingsStore.getInstance();
  store.updateSettings({ storage: { ...store.getSettings().storage, addWithoutAsking: true } });
  check('store update sticks', store.getSettings().storage.addWithoutAsking === true && toGovernance(store.getSettings()).quickAdd === true);
  store.resetToDefaults();
  const types = read('modules/maglev-engine/src/MaglevEngine.types.ts');
  check('GovernanceConfig types the new fields', /quickAdd\??: boolean/.test(types) && /appearanceMode\??: /.test(types));
  const module_ = read(ENGINE_KT + 'MaglevEngineModule.kt');
  check('setGovernance saves quick share prefs', /QuickSharePrefs\.save\(/.test(module_));
  const prefs = read(ENGINE_KT + 'share/QuickSharePrefs.kt');
  check('Kotlin reads add_without_asking, default false', /add_without_asking/.test(prefs) && /getBoolean\(KEY_ADD_WITHOUT_ASKING, false\)/.test(prefs));
  check('prefs read the keys JS sends', /"quickAdd"/.test(prefs) && /"appearanceMode"/.test(prefs));
  // --- debrid: where a shared magnet goes (no peers before the user chose) ---
  console.log('debrid default');
  const { startingChoice, peerReadAllowed, debridOn, effectiveDefault } = await import('../utils/debridAdd.ts');
  check('default setting is Maglev', DEFAULT_SETTINGS.debrid.downloadWith === 'maglev');
  check('migrate keeps a stored choice and drops a wrong one', migrateSettings({ settings: { debrid: { downloadWith: 'torbox' } } }).debrid.downloadWith === 'torbox' && migrateSettings({ settings: { debrid: { downloadWith: 'x' } } }).debrid.downloadWith === 'maglev');
  check('governance carries it to Kotlin', toGovernance(DEFAULT_SETTINGS).debridDefault === 'maglev');
  check('Use debrid starts undecided, which counts as off', DEFAULT_SETTINGS.debrid.enabled === null && !debridOn(DEFAULT_SETTINGS.debrid));
  check('migrate keeps a stored switch and reads anything else as undecided', migrateSettings({ settings: { debrid: { enabled: true } } }).debrid.enabled === true && migrateSettings({ settings: { debrid: { enabled: 'yes' } } }).debrid.enabled === null);
  const switchedOn = { ...DEFAULT_SETTINGS, debrid: { ...DEFAULT_SETTINGS.debrid, enabled: true, downloadWith: 'torbox' } };
  check('with the switch on the default reaches Kotlin; off it is direct', toGovernance(switchedOn).debridDefault === 'torbox' && toGovernance({ ...switchedOn, debrid: { ...switchedOn.debrid, enabled: false } }).debridDefault === 'maglev');
  check('with the switch off nothing starts on a service and Search reads peers at once', effectiveDefault({ enabled: false, downloadWith: 'torbox' }) === 'maglev' && peerReadAllowed('maglev', [], null, true) && effectiveDefault({ enabled: true, downloadWith: 'torbox' }) === 'torbox');
  check('Kotlin saves and reads the key', /"debridDefault"/.test(prefs) && /debrid_default/.test(prefs));
  check('no service: Maglev, whatever the setting says', startingChoice('torbox', []) === 'maglev');
  check('an old saved Ask reads as Maglev', migrateSettings({ settings: { debrid: { downloadWith: 'ask' } } }).debrid.downloadWith === 'maglev');
  check('a service starts on it only while usable', startingChoice('torbox', ['torbox']) === 'torbox' && startingChoice('torbox', []) === 'maglev');
  check('peers are read first only for Maglev', peerReadAllowed('maglev', ['torbox']) && !peerReadAllowed('torbox', ['torbox']) && peerReadAllowed('torbox', []));
  const { unusableDefault } = await import('../utils/debridAdd.ts');
  const signedOut = [{ service: 'torbox', connected: true, state: 'sign_in' }];
  check('a signed-out or unreadable default never falls back to peers', unusableDefault('torbox', signedOut, false, ['torbox']) === 'torbox' && unusableDefault('torbox', [], true, ['torbox']) === 'torbox' && !peerReadAllowed('torbox', [], 'torbox'));
  check('a disconnected default is direct; nothing is read before the accounts load', unusableDefault('torbox', [], false, ['torbox']) === null && !peerReadAllowed('maglev', [], null, false));
  // A service picked on Add torrent whose account then can't be used (signed out, or a Free TorBox plan) is kept: a
  // magnet waits on it instead of going to peers, even though the pick skips the default's question.
  const { magnetWaitsOn } = await import('../utils/debridAdd.ts');
  check('a picked service that is no longer usable asks, picked or not', magnetWaitsOn('torbox', [], true, true, null) === 'torbox' && magnetWaitsOn('alldebrid', ['torbox'], true, false, null) === 'alldebrid');
  check('a usable picked service and a picked Direct ask nothing', magnetWaitsOn('torbox', ['torbox'], true, true, null) === null && magnetWaitsOn('maglev', [], true, true, 'torbox') === null);
  check('an unusable default asks until the user picks', magnetWaitsOn('maglev', [], true, false, 'torbox') === 'torbox');
  check('with Use debrid off nothing asks', magnetWaitsOn('torbox', [], false, true, null) === null);
  const addTorrent = read('app/add-torrent.tsx');
  check('Add torrent keeps the raw choice and asks through magnetWaitsOn', /as: DownloadChoice = choice\)/.test(addTorrent) && /magnetWaitsOn\(as, usable, debridEnabled, pickedRef\.current, blocked\)/.test(addTorrent));
  check('a new shared magnet asks the default question again', /lastIncoming\.current = incoming;[\s\S]{0,400}pickedRef\.current = false;/.test(addTorrent));
  check('a waiting magnet goes to the service it waited on once usable', /const service = debridView\.service;\s*if \(!usable\.includes\(service\)\) return;/.test(addTorrent));
  check('a Free TorBox wait says the plan, not sign in', /isFreeTorBox\(waitingAccount\) \? debridErrorCopy\('DEBRID_PLAN_NO_APPS'/.test(addTorrent));
  const share = read(ENGINE_KT + 'share/ShareDebrid.kt');
  const card = read(ENGINE_KT + 'share/QuickShareActivity.kt');
  check('the card routes a magnet before it reads anything', /ShareDebrid\.routeFor/.test(card) && card.indexOf('ShareDebrid.routeFor') < card.indexOf('if (addable) inspect()'));
  const tokenStore = read(ENGINE_KT + 'debrid/DebridTokenStore.kt');
  // utils/debridAccounts.ts imports React, so its list is read as text.
  const DEBRID_SERVICES = [...(/DEBRID_SERVICES[^=]*=\s*\[([^\]]*)\]/.exec(read('utils/debridAccounts.ts'))?.[1] ?? '').matchAll(/'(\w+)'/g)].map((x) => x[1]);
  check(
    'every service the app offers is one Kotlin knows, and none is hidden in Kotlin alone',
    DEBRID_SERVICES.length === 4 && DEBRID_SERVICES.every((s) => tokenStore.includes(`("${s}",`)) && !/ALLDEBRID_SHOWN/.test(share),
  );
  // A Free TorBox account is never offered: Add torrent, Search, the card and Settings' default all skip it.
  const accountsSrc = read('utils/debridAccounts.ts');
  check('usableServices skips a Free TorBox account', /function usableServices[\s\S]*?!isFreeTorBox\(a\)/.test(accountsSrc) && /service === 'torbox' && a\.connected && a\.plan === 'free'/.test(accountsSrc));
  check('the card never sends to a Free TorBox account', /"torbox" && it\["plan"\] == "free"/.test(share));
  check('Settings default cannot pick a Free TorBox account', /!isFreeTorBox\(a\)/.test(read('app/settings/debrid.tsx')));
  const storage = read('app/settings/downloads.tsx');
  check('Downloads screen has the toggle (moved from Storage in 0.25)', /addWithoutAsking/.test(storage) && /<Toggle/.test(storage));
  const copy = read('constants/copy.ts');
  const m = /\/\/ region quick share[\s\S]*?\/\/ endregion quick share/.exec(copy);
  check('copy block is marked', !!m);
  check('copy has the card strings', m && /No link in what you shared/.test(m[0]) && /This is a web page, not a file/.test(m[0]) && /Added to Maglev/.test(m[0]));
  const text = read(ENGINE_KT + 'share/QuickShareText.kt');
  const plain = m ? m[0].slice(m[0].indexOf('gettingDetails')) : '';
  const strings = [...plain.matchAll(/'([^'\n]{6,})'|"([^"\n]{6,})"/g)].map((x) => x[1] || x[2]).filter((s) => /^[A-Z]/.test(s));
  const missing = strings.filter((s) => !text.includes(s));
  check('every plain copy string is mirrored in Kotlin', strings.length > 8 && missing.length === 0, missing.join(' | '));

  // --- plugin output ---
  console.log('plugin manifest');
  const plugin = require('../plugins/withShareIntents.js');
  check('plugin exports applyQuickShareManifest', typeof plugin.applyQuickShareManifest === 'function');
  const ACT = 'com.maglev.engine.share.QuickShareActivity';
  const fromAppJson = JSON.parse(read('app.json')).expo.android.intentFilters;
  const asXml = (f) => ({
    action: [{ $: { 'android:name': `android.intent.action.${f.action}` } }],
    category: f.category.map((c) => ({ $: { 'android:name': `android.intent.category.${c}` } })),
    data: f.data.map((d) => ({ $: Object.fromEntries(Object.entries(d).map(([k, v]) => [`android:${k}`, v])) })),
  });
  const mainFilters = [
    ...fromAppJson.map(asXml),
    { action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }], category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }], data: [{ $: { 'android:scheme': 'maglev' } }] },
  ];
  const manifest = () => ({
    manifest: {
      application: [{ activity: [{ $: { 'android:name': '.MainActivity' }, 'intent-filter': JSON.parse(JSON.stringify(mainFilters)) }] }],
    },
  });
  const run = (mf) => plugin.applyQuickShareManifest(mf);
  const out = run(manifest());
  const acts = out.manifest.application[0].activity;
  const quick = acts.find((a) => a.$['android:name'] === ACT);
  const main = acts.find((a) => a.$['android:name'] === '.MainActivity');
  check('activity declared', !!quick);
  check('activity is exported, off the recents list, own affinity', quick && quick.$['android:exported'] === 'true' && quick.$['android:excludeFromRecents'] === 'true' && quick.$['android:taskAffinity'] === '');
  check('activity uses the translucent theme', quick && quick.$['android:theme'] === '@style/MaglevQuickShare');
  const flat = (a) => (a['intent-filter'] || []).map((f) => ({
    actions: (f.action || []).map((x) => x.$['android:name'].split('.').pop()),
    cats: (f.category || []).map((x) => x.$['android:name'].split('.').pop()),
    data: (f.data || []).map((x) => x.$),
  }));
  const qf = flat(quick);
  const hasAction = (n) => qf.some((f) => f.actions.includes(n));
  check('quick share gets SEND text/plain', qf.some((f) => f.actions.includes('SEND') && f.data.some((d) => d['android:mimeType'] === 'text/plain')));
  check('quick share gets SEND_MULTIPLE', hasAction('SEND_MULTIPLE'));
  check('quick share gets the magnet filter', qf.some((f) => f.actions.includes('VIEW') && f.data.some((d) => d['android:scheme'] === 'magnet')));
  check('quick share gets the torrent file filter', qf.some((f) => f.actions.includes('VIEW') && f.data.some((d) => d['android:pathPattern'] === '.*\\.torrent')));
  const isHttp = (f) => f.data.some((d) => d['android:scheme'] === 'http' || d['android:scheme'] === 'https');
  const web = qf.filter((f) => isHttp(f) && f.data.some((d) => d['android:mimeType']));
  check('one typed http(s) filter for other browsers', web.length === 1);
  const w = web[0] || { data: [], cats: [] };
  const mimes = w.data.map((d) => d['android:mimeType']).filter(Boolean);
  check('http(s) filter has both schemes', w.data.some((d) => d['android:scheme'] === 'http') && w.data.some((d) => d['android:scheme'] === 'https'));
  check('http(s) filter takes whole type families', ['application/*', 'binary/octet-stream', 'video/*', 'audio/*', 'image/*', 'font/*'].every((t) => mimes.includes(t)), mimes.join(','));
  check('http(s) filter has no text type', !mimes.some((t) => /^text\//.test(t) || t === '*/*' || t === '*'));

  // A small copy of IntentFilter.match for VIEW intents: every intent category must be in the filter, the scheme must
  // be listed, a typed filter needs a matching type (a partial "x/*" takes any subtype), an untyped one needs no type,
  // and host/path rules apply when present (pathPattern ".*\\.ext" read as a suffix test, good enough here).
  const matches = (f, intent) => {
    if (!f.actions.includes('VIEW')) return false;
    if (!intent.cats.every((c) => f.cats.includes(c))) return false;
    const u = new URL(intent.url);
    const scheme = u.protocol.slice(0, -1);
    if (!f.data.some((d) => d['android:scheme'] === scheme)) return false;
    const types = f.data.map((d) => d['android:mimeType']).filter(Boolean);
    if (types.length) {
      if (!intent.type) return false;
      const [major] = intent.type.split('/');
      if (!types.some((t) => t === intent.type || t === `${major}/*`)) return false;
    } else if (intent.type) return false;
    const pp = f.data.map((d) => d['android:pathPattern'] || d['android:pathSuffix']).filter(Boolean);
    if (pp.length && !pp.some((p) => u.pathname.endsWith(p.replace(/^(\.\*(\\\.\.\*)*)/, '').replace(/\\\./g, '.')))) return false;
    return true;
  };
  const answers = (intent) => qf.some((f) => matches(f, intent));
  // Firefox and its forks (Fennec, Iceraven, ...): "Downloads managed by another app" asks for VIEW url + Content-Type
  // + BROWSABLE, and drops any app that answers an untyped BROWSABLE VIEW of a sample page (a browser).
  const ff = (type) => ({ url: 'https://dl.example.com/get?id=1', type, cats: ['BROWSABLE'] });
  for (const t of ['application/octet-stream', 'application/vnd.android.package-archive', 'application/x-apple-diskimage', 'application/x-xz', 'application/x-rar', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/png', 'video/x-matroska', 'audio/mpeg', 'font/woff2', 'binary/octet-stream']) {
    check(`Firefox download prompt lists Maglev for ${t}`, answers(ff(t)));
  }
  check('a page opened with type text/html never offers Maglev', !answers(ff('text/html')));
  check('Firefox browser probe (untyped sample page) never matches: Maglev is not a browser', !answers({ url: 'http://www.mozilla.org/index.html', type: null, cats: ['BROWSABLE'] }) && !answers({ url: 'https://www.mozilla.org/index.html', type: null, cats: ['BROWSABLE'] }));
  check('a plain link tap (untyped, BROWSABLE) to a file never offers Maglev', !answers({ url: 'https://example.com/a/movie.mp4', type: null, cats: ['BROWSABLE'] }));
  check('Kiwi probe (untyped, no category) still lists Maglev', answers({ url: 'http://test.com/file.rar', type: null, cats: [] }));
  check('an untyped page link from another app never matches', !answers({ url: 'https://example.com/news/article', type: null, cats: [] }));
  check('typed http(s) filter is BROWSABLE and DEFAULT', w.cats.includes('BROWSABLE') && w.cats.includes('DEFAULT') && w.cats.length === 2);

  // Download manager pickers (issue #89). Kiwi and its forks list apps that answer
  // VIEW http://test.com/file.rar with no type, so a typed filter never shows up there.
  const hand = qf.filter((f) => isHttp(f) && !f.data.some((d) => d['android:mimeType']));
  check('one untyped http(s) filter, for download manager pickers', hand.length === 1);
  const h = hand[0] || { data: [], cats: [], actions: [] };
  const paths = h.data.map((d) => d['android:pathPattern']).filter(Boolean);
  const suffixes = h.data.map((d) => d['android:pathSuffix']).filter(Boolean);
  check('picker filter is VIEW, DEFAULT only, never BROWSABLE', h.actions.join() === 'VIEW' && h.cats.join() === 'DEFAULT');
  check('picker filter has both schemes and any host', ['http', 'https'].every((s) => h.data.some((d) => d['android:scheme'] === s)) && h.data.some((d) => d['android:host'] === '*'));
  check('picker filter never matches a bare link: every path rule ends in a file extension', paths.length > 0 && paths.every((p) => /\\\.[a-z0-9]+$/.test(p)) && suffixes.every((p) => /^\.[a-z0-9]+$/.test(p)));
  check('picker filter has no path, pathPrefix or type that would widen it', h.data.every((d) => !d['android:path'] && !d['android:pathPrefix'] && !d['android:pathAdvancedPattern']));
  const exts = new Set(suffixes.map((p) => p.slice(1)));
  check('picker filter covers rar (the Kiwi probe), zip, mp4, iso, torrent', ['rar', 'zip', 'mp4', 'iso', 'torrent'].every((e) => exts.has(e)), [...exts].join(','));
  check('picker filter has no apk', !exts.has('apk') && !paths.some((p) => /apk$/.test(p)));
  const ktExt = (read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/ShareClassify.kt').match(/FILE_EXTENSIONS = setOf\(([\s\S]*?)\)/) || [])[1] || '';
  const classifyExts = [...ktExt.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]).filter((e) => e !== 'apk');
  check('picker extensions are the classifier list (minus apk) plus torrent', classifyExts.length > 20 && classifyExts.every((e) => exts.has(e)) && exts.size === classifyExts.length + 1, `${exts.size} vs ${classifyExts.length}`);
  // PatternMatcher's ".*" stops at the first later dot, so "/v1.2/a.rar" needs ".*\..*\.rar". pathSuffix fixes it on API 31+.
  check('picker filter repeats each pattern for paths with more dots (pre-API 31)', paths.includes('.*\\.rar') && paths.includes('.*\\..*\\.rar') && paths.includes('.*\\..*\\..*\\.rar'));

  const allHttp = qf.concat(flat(main)).filter(isHttp);
  check('every http(s) filter has a mime type or file extension paths', allHttp.length === 2 && allHttp.every((f) => f.data.some((d) => d['android:mimeType']) || f.data.some((d) => d['android:pathPattern'])));
  check('the picker filter is not BROWSABLE, the typed filter is', allHttp.every((f) => f.data.some((d) => d['android:mimeType']) ? f.cats.includes('BROWSABLE') : !f.cats.includes('BROWSABLE')));
  check('MainActivity has no http(s) filter', flat(main).filter(isHttp).length === 0);
  const mf = flat(main);
  check('MainActivity lost SEND, SEND_MULTIPLE, magnet and torrent filters', mf.every((f) => !f.actions.some((a) => /^SEND/.test(a)) && !f.data.some((d) => d['android:scheme'] === 'magnet' || /torrent/.test(d['android:mimeType'] || '') || /torrent/.test(d['android:pathPattern'] || ''))));
  check('MainActivity keeps its own scheme filter', mf.some((f) => f.data.some((d) => d['android:scheme'] === 'maglev')));
  const twice = run(out);
  check('plugin is idempotent', twice.manifest.application[0].activity.filter((a) => a.$['android:name'] === ACT).length === 1 && flat(twice.manifest.application[0].activity.find((a) => a.$['android:name'] === ACT)).length === qf.length);
  assert.throws(() => run({ manifest: { application: [{ activity: [] }] } }), /MainActivity/);

  // Open with Maglev for web links: one alias that Android counts as a browser (VIEW + BROWSABLE + http and https, no host,
  // path or type) and that can be switched off on its own. Any extra rule on it would stop Android listing Maglev.
  const aliases = out.manifest.application[0]['activity-alias'] || [];
  const alias = aliases.find((a) => a.$['android:name'] === 'com.maglev.OpenWebLink');
  check('browser alias: declared once, exported, enabled in the manifest, aimed at the card', !!alias && aliases.filter((a) => a.$['android:name'] === 'com.maglev.OpenWebLink').length === 1 && alias.$['android:exported'] === 'true' && alias.$['android:enabled'] === 'true' && alias.$['android:targetActivity'] === ACT);
  const af = alias ? flat(alias) : [];
  check('browser alias: exactly one filter, VIEW with DEFAULT and BROWSABLE', af.length === 1 && af[0].actions.join() === 'VIEW' && [...af[0].cats].sort().join() === 'BROWSABLE,DEFAULT');
  check('browser alias: http and https only, no host, path or type', af.length === 1 && af[0].data.length === 2 && af[0].data.every((d) => Object.keys(d).length === 1 && (d['android:scheme'] === 'http' || d['android:scheme'] === 'https')) && af[0].data.some((d) => d['android:scheme'] === 'http') && af[0].data.some((d) => d['android:scheme'] === 'https'));
  check('browser alias: the card keeps its own filters', flat(quick).length === qf.length && !(alias && quick['intent-filter'].includes(alias['intent-filter'][0])));
  check('browser alias: replaces only its own, keeps the app icon aliases', (() => {
    const mf = manifest();
    mf.manifest.application[0]['activity-alias'] = [{ $: { 'android:name': 'com.maglev.MaglevIcon_lime' } }];
    const both = run(run(mf)).manifest.application[0]['activity-alias'].map((a) => a.$['android:name']);
    return both.length === 2 && both.includes('com.maglev.MaglevIcon_lime') && both.includes('com.maglev.OpenWebLink');
  })());
  check('browser alias: a plain link tap is a browser link, a typed or host-bound filter would not be', af.length === 1 && matches({ ...af[0], actions: af[0].actions }, { url: 'https://example.com/news/article', type: null, cats: ['BROWSABLE', 'DEFAULT'] }));
  {
    const qa = read(ENGINE_KT + 'share/QuickShareActivity.kt');
    const ol = read(ENGINE_KT + 'share/OpenLinks.kt');
    const mod = read(ENGINE_KT + 'share/MaglevQuickShareModule.kt');
    check('alias routing: the alias name is the same in the plugin and Kotlin', plugin.OPEN_WEB_LINK === 'com.maglev.OpenWebLink' && qa.includes('"com.maglev.OpenWebLink"') && ol.includes('"com.maglev.OpenWebLink"'));
    check('alias routing: an alias link counts as from a browser (never trusted, never added unasked)', /val fromBrowser = viaAlias \|\|/.test(qa));
    check('alias routing: an alias link is judged by its path, not by text in it', /ShareClassify\.classifyWebLink\(aliasLink/.test(qa) && /fun classifyWebLink/.test(read(ENGINE_KT + 'share/ShareClassify.kt')));
    check('alias routing: a page goes straight to the browser, with no card and no request', /aliasLink != null && cls\.kind == ShareKind\.WEB_PAGE\) \{\s*launchApp\("maglev:\/\/browser\?url=" \+ Uri\.encode\(aliasLink\)\)/.test(qa));
    check('alias routing: a video page gets the browser line on its card', /viaAlias = aliasLink != null/.test(qa) && /openInBrowserLine\) listOf\(VButton\(CardAction\.OPEN_BROWSER/.test(read(ENGINE_KT + 'share/QuickVideoFlow.kt')));
    check('switch: Kotlin turns the alias off with DONT_KILL_APP and skips an unchanged state', /COMPONENT_ENABLED_STATE_DISABLED/.test(ol) && /DONT_KILL_APP/.test(ol) && /if \(state != want\)/.test(ol) && !/SYNCHRONOUS/.test(ol));
    check('switch: the module exposes setOpenLinks and openLinksState', /Function\("setOpenLinks"\)/.test(mod) && /Function\("openLinksState"\)/.test(mod));
    const { normalizeBrowserPrefs, defaultBrowserPrefs } = await import('../utils/prefs/browser.ts');
    check('switch: on by default', defaultBrowserPrefs().openLinksFromApps === true);
    check('switch: a missing or non-boolean value reads as on, only false is off', normalizeBrowserPrefs({}).openLinksFromApps === true && normalizeBrowserPrefs({ openLinksFromApps: 'no' }).openLinksFromApps === true && normalizeBrowserPrefs({ openLinksFromApps: false }).openLinksFromApps === false);
    const sc = read('context/SettingsContext.tsx');
    check('switch: the alias follows the pref at start and on every change', /setOpenLinks\(on\)/.test(sc) && /subscribeBrowserPrefs\(push\)/.test(sc));
  }

  console.log('native wiring');
  {
    const qa = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickShareActivity.kt');
    check('VIEW hand-offs use the browser file name', /ACTION_VIEW\) cls = ShareClassify\.withHandOffName\(cls, handOffName\(original\)\)/.test(qa) && /"com\.android\.extra\.filename"/.test(qa));
  }
  const styles = read('modules/maglev-engine/android/src/main/res/values/quick_share.xml');
  check('theme resource', /name="MaglevQuickShare"/.test(styles) && /windowIsTranslucent/.test(styles));
  const act = read(ENGINE_KT + 'share/QuickShareActivity.kt');
  check('activity finishes without starting MainActivity for the card', !/startActivity[\s\S]{0,40}MainActivity\.class/.test(act));
  check('activity adds through EngineHost add paths', /EngineHost\.addTorrent|QuickShareAdd\.add/.test(act + read(ENGINE_KT + 'share/QuickShareAdd.kt')));
  const add = read(ENGINE_KT + 'share/QuickShareAdd.kt');
  check('add path reuses addTorrent and addDownload', /EngineHost\.addTorrent\(/.test(add) && /EngineHost\.addDownload\(/.test(add));
  check('add path starts the engine and the service', /EngineHost\.ensureStarted\(\)/.test(add) && /BackgroundStart\.start\(/.test(add));
  check('EngineHost exposes ensureStarted', /fun ensureStarted\(/.test(read(ENGINE_KT + 'EngineHost.kt')));
  check('routes: browser url and free space', /maglev:\/\/browser\?url=/.test(act) && /maglev:\/\/free-space/.test(act));
  check('Toast text', /Added to Maglev/.test(text));
  check('no Compose in the share code', !/androidx\.compose/.test(act + read(ENGINE_KT + 'share/QuickShareCard.kt')));
  // Issue #162: Soul Browser's hand-off reached the card with "No link in what you shared" while the same link pasted worked.
  check('#162 text extras are read as CharSequence (styled text kept the link from getStringExtra)',
    /getCharSequenceExtra\(key\)/.test(act) && !/getStringExtra\(Intent\.EXTRA_TEXT\)/.test(act));
  check('#162 every place a link can be: stream, text, clip data, subject, originating URI, link extras',
    ['EXTRA_STREAM', 'EXTRA_TEXT', 'clipData', 'EXTRA_SUBJECT', 'EXTRA_ORIGINATING_URI', 'LINK_EXTRAS'].every((k) => act.includes(k)));
  check('#162 the first candidate with a link wins (a shared file no longer hides the URL text)', /ShareClassify\.classifyFirst\(/.test(act));
  check('#162 the No-link card offers Copy details with the hand-off shape, never values',
    /CardAction\.COPY_DETAILS, QuickShareText\.COPY_DETAILS/.test(act) && /describeHandOff\(/.test(act) && /COPY_DETAILS = "Copy details"/.test(text));
  // Download right away: one video starts at once with a bar; anything needing a choice still gets the card.
  {
    const gate = /if \(!fromBrowser && !VideoHosts\.isYouTubePlaylist\(link\) && QuickSharePrefs\.shareDownloads\(applicationContext\)\) \{\s*shareDirect\(link\)/;
    check('a share starts at once only with the setting on, never from a web page or for a playlist', gate.test(act));
    const direct = act.slice(act.indexOf('private fun shareDirect('), act.indexOf('private fun showBar('));
    const askAt = direct.indexOf('quality == "ask"');
    const notifAt = direct.indexOf('VideoNotices.canPost(app)');
    const writeAt = direct.indexOf('VideoJobs.createDirect(');
    check('Ask each time for video and notifications off open the card before any job is written',
      askAt > 0 && notifAt > askAt && writeAt > notifAt && /!audio && quality == "ask"/.test(direct) && /askHint = true/.test(direct) && /shareNote = QuickShareText\.NEEDS_NOTIFICATIONS/.test(direct));
    check('the bar shows only after the job is on disk; a failed write opens the card saying so, and a live job of the link gets Already',
      /is VideoJobs\.Direct\.Added -> showBar\(/.test(direct) && /VideoJobs\.Direct\.Already -> showBar\(QuickShareText\.BAR_ALREADY, site, null\)/.test(direct) &&
        /VideoJobs\.Direct\.Failed -> \{\s*startVideo\(url[^)]*\)\s*video\?\.writeFailed\(\)/.test(direct) && /BAR_STARTS_LATER/.test(direct));
    const show = act.slice(act.indexOf('private fun showBar('), act.indexOf('/** The title the sending app put'));
    check('the bar window wraps the bar, lets outside taps through and closes on them; Undo cancels the job, then says Cancelled',
      /setLayout\(ViewGroup\.LayoutParams\.MATCH_PARENT, ViewGroup\.LayoutParams\.WRAP_CONTENT\)/.test(show) && /FLAG_NOT_TOUCH_MODAL or WindowManager\.LayoutParams\.FLAG_WATCH_OUTSIDE_TOUCH/.test(show) &&
        /MotionEvent\.ACTION_OUTSIDE\) \{\s*finish\(\)/.test(act) && /VideoJobs\.cancel\(app, id\)/.test(show) && /BAR_CANCELLED/.test(show) && /launchApp\("maglev:\/\/from\/notification"\)/.test(show));
    const barKt = read(ENGINE_KT + 'share/QuickShareBar.kt');
    check('the bar: a Pixelarticons tile, 44 dp buttons, no progress, announced, stays at most as long as Undo can take back an add',
      /IconView\(context, Icon\.VIDEO/.test(barKt) && /minHeight = dp\(44\)/.test(barKt) && /minWidth = dp\(44\)/.test(barKt) && !/ProgressBar|animate\(\)/.test(barKt) &&
        /getRecommendedTimeoutMillis\(/.test(barKt) && /RECENT_ADD_MS - /.test(barKt) && /ACCESSIBILITY_LIVE_REGION_POLITE/.test(barKt));
    const notices = read(ENGINE_KT + 'videosites/VideoNotices.kt');
    check('the notifications check covers the app switch and a blocked Problems channel', /fun canPost\(/.test(notices) && /areNotificationsEnabled\(\)/.test(notices) && /IMPORTANCE_NONE/.test(notices));
    const flow = read(ENGINE_KT + 'share/QuickVideoFlow.kt');
    check('the card shows the Ask each time hint with Change only when the share opened it', /askHint && asks/.test(flow) && /CardAction\.CHANGE_SETTINGS, QuickShareText\.CHANGE/.test(flow) && /settings\/video-sites\?focus=video-sites-quality/.test(flow));
  }
  // Issue #309: Soul Browser sends no action, the link as data and a mime type. 1.1 closed the card on it with nothing shown.
  check('#309 only a maglev:// route closes the card silently',
    /action == null && original\.data\?\.scheme\.equals\("maglev", ignoreCase = true\)\)\s*\{\s*rejectRoute\(\)/.test(act)
      && !/action == null && original\.data != null\)\s*\{\s*rejectRoute\(\)/.test(act));
  check('#309 a no-action hand-off with data is read as a VIEW',
    /if \(original\.action == null && original\.data != null\) original\.action = Intent\.ACTION_VIEW/.test(act));
  check('no system monospace', !/Typeface\.MONOSPACE|"monospace"/.test(read(ENGINE_KT + 'share/QuickShareCard.kt')));

  // The video card: an audio-only page saves as audio, the switch needs both kinds, and Download anyway reaches the job.
  const flow = read(ENGINE_KT + 'share/QuickVideoFlow.kt');
  const jobs = read(ENGINE_KT + 'videosites/VideoJobs.kt');
  const sites = read(ENGINE_KT + 'videosites/VideoSites.kt');
  check('video card: a read with no picture row switches to audio, one with no audio row to video',
    /if \(!hasVideo\(\)\) audio = true else if \(!hasAudio\(\)\) audio = false/.test(flow));
  check('video card: the Video | Audio switch shows only when both kinds exist', /if \(hasSwitch\(\)\) segment\(\)/.test(flow) && !/if \(hasAudio\(\)\) segment\(\)/.test(flow));
  // The choices match the post: a video is Video | Audio (never Photo, its cover is not a photo), photos only are Photo
  // with no switch, photos and videos are All | Video | Audio | Photo opening on All, a sound only is Audio.
  const kindsFn = /private fun kinds\(\): List<Kind> = listOfNotNull\(([\s\S]*?)\n    \)/.exec(flow);
  check('video card: the switch lists All, Video, Audio, Photo in that order, each only when the read has it',
    !!kindsFn && /Kind\.ALL\.takeIf \{ isMixed\(\) \}, Kind\.VIDEO\.takeIf \{ hasVideo\(\) \}, Kind\.AUDIO\.takeIf \{ hasAudio\(\) \}, Kind\.PHOTO\.takeIf \{ hasPhoto\(\) \}/.test(kindsFn[1]));
  check('video card: Photo needs photos in the read (a video\'s thumbnail never counts), All needs photos and videos',
    /private fun hasPhoto\(\): Boolean = video\?\.info\?\.photos\?\.isNotEmpty\(\) == true/.test(flow) && /private fun isMixed\(\): Boolean = video\?\.info\?\.mixed == true && hasVideo\(\)/.test(flow)
      && /val mixed: Boolean get\(\) = photos\.isNotEmpty\(\) && videoItems\.isNotEmpty\(\)/.test(read(ENGINE_KT + 'videosites/VideoSiteInfo.kt')));
  check('video card: photos only open on Photo, photos and videos on All, a video or a sound as before',
    /!hasVideo\(\) && !hasAudio\(\) && hasPhoto\(\) -> setKind\(Kind\.PHOTO\)\s*isMixed\(\) -> setKind\(Kind\.ALL\)/.test(flow));
  check('video card: Photo and All are never "Ask each time"', /private val asks get\(\) = quality == "ask" && !audio && !photo && !all/.test(flow));
  check('video card: audio rows are not chips beside the switch', /filter \{ !hasSwitch\(\) \|\| !it\.value\.audioOnly \}/.test(flow));
  check('video card: Download anyway passes anyway to the job, which saves it and skips its space check',
    /CardAction\.DOWNLOAD_ANYWAY -> v\.download\(anyway = true\)/.test(act)
      && /if \(anyway\) j\.put\("anyway", true\)/.test(jobs) && /if \(!j\.optBoolean\("anyway"\)\) \(audio\?\.needBytes \?: option\?\.estBytes\)/.test(jobs));
  check('video card: a JioSaavn album or list is a playlist on the card and in its job (Choose videos, not the first song)',
    /isPlaylistLink get\(\) = VideoHosts\.isPlaylist\(url\)/.test(flow) && /if \(VideoHosts\.isPlaylist\(url\)\) \{ playlist\(c, id\)/.test(jobs));
  const qtext = read(ENGINE_KT + 'share/QuickShareText.kt');
  check('video card: Snapchat errors have their own title and body and end on Close',
    /"SITE_SNAPCHAT_DOWN" -> "Try Snapchat again later"/.test(qtext) && /"SITE_SNAPCHAT_STORY" -> "Snapchat stories and profiles can't be saved\."/.test(qtext)
      && /"SITE_SNAPCHAT_DOWN", "SITE_SNAPCHAT_STORY"[^\n]*-> ErrorStep\.CLOSE to null/.test(qtext));
  check('a job joins the live read its holder already has instead of starting a second one',
    /readsByHolder\[holder\]\?\.let \{ !it\.finished && !it\.killing \} == true/.test(sites));
  check('a cookies file domain with a leading dot or #HttpOnly_ is a site',
    /removePrefix\("#httponly_"\)\.trimStart\('\.'\)/.test(read(ENGINE_KT + 'videosites/signin/SignInSites.kt')));

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nquick share checks passed');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
