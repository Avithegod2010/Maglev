#!/usr/bin/env node
// Backup and restore. Pure modules under utils/backup run directly.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).
process.removeAllListeners('warning');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

async function main() {
  const F = await import('../utils/backup/format.ts');
  const M = await import('../utils/backup/migrate.ts');
  const E = await import('../utils/backup/export.ts');
  const I = await import('../utils/backup/import.ts');
  const { DEFAULT_SETTINGS } = await import('../modules/maglev-engine/src/MaglevSettings.types.ts');
  const { parseMagnet } = await import('../modules/maglev-engine/src/magnet.ts');

  const H1 = 'a'.repeat(40);
  const H2 = 'b'.repeat(40);
  const H3 = 'c'.repeat(40);
  const FOLDER = '/storage/emulated/0/Download/Maglev';
  const snap = (id, over = {}) => ({
    id, name: `Name ${id.slice(0, 2)}`, state: 'DOWNLOADING', pausedBy: null, finished: false, progressBytes: 0, totalBytes: 0,
    uploadedBytes: 0, downBps: 0, upBps: 0, peersLive: 0, peersSeen: 0, webSeeds: 0, etaSecs: -1, ratio: 0, seedingSecs: 0,
    addedAt: 1000, outputFolder: FOLDER, error: null, downLimitBps: 0, upLimitBps: 0,
    moveProgress: null, health: null, includedBytes: 0, resolvingSecs: null, ...over,
  });
  const dl = (url, over = {}) => ({
    id: 'd1', urlDisplay: url, name: 'file.zip', state: 'downloading', pausedBy: null, size: 1, downloaded: 0, downBps: 0, eta: -1,
    segmentsActive: 1, resumable: true, folder: FOLDER, addedAt: 2000, error: null, ...over,
  });

  const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  settings.network.proxy = { ...settings.network.proxy, enabled: true, host: 'h', port: 1, username: 'bob', password: 'hunter2' };
  settings.downloadFolder = { uri: 'content://tree/x', displayName: 'X', mode: 'direct' };
  settings.storage.customSafUri = 'content://tree/x';
  settings.network.boost = { enabled: true, limitMb: 2000, period: 'month', monthStartDay: 15, chargingOnly: true };

  const prefs = {
    'maglev.search.prefs.v2': {
      enabled: ['piratebay', 'torznab:abc'], torznab: [{ id: 'abc', name: 'Mine', url: 'https://t.example/api?apikey=SECRET1&t=search', categories: [] }],
      recents: ['private query'], clearances: [{ host: 'x' }],
    },
    'maglev.feeds.list.v1': [{ id: 'f1', name: 'Feed', url: 'https://feed.example/rss?passkey=SECRET2&x=1' }],
    'maglev.assistant.prefs.v1': { presetId: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm', keyRef: 'assistant.openrouter', tokensUsed: { input: 5, output: 6 }, enabled: true, apiKey: 'sk-LEAK' },
    'maglev.schedule.v1': { enabled: true, rules: [] },
    'maglev.tabs.prefs.v1': { order: ['index'], hidden: [] },
    'maglev.browser.prefs.v1': { blockThirdPartyCookies: false, cookieNote: 'x' },
    'maglev.browser.bookmarks.v1': [{ id: 'bm-1', url: 'https://a.example/x', title: 'A', host: 'a.example', addedAt: 5 }, { id: 'bm-2', url: 'https://b.example/', title: 'B', host: 'b.example', addedAt: 6 }],
    'maglev.browser.history.v1': [{ url: 'https://secret.example/' }],
  };
  const deps = {
    appVersion: '0.19', now: () => 1763000000000, settings, readPref: (k) => prefs[k],
    torrents: [snap(H1, { pausedBy: 'user', state: 'PAUSED' }), snap(H2), snap(H3, { pausedBy: 'wifi_only', state: 'PAUSED' })],
    downloads: [dl('https://host.example/a/file.zip'), dl('https://host.example/b.zip', { state: 'needs_link' }), dl('ftp://x/y', {})],
    torrentData: async (id) => (id === H1
      ? { trackers: ['udp://t.example:80/announce', 'https://t2.example/announce?x=1'], files: [{ index: 0, included: true }, { index: 1, included: false }, { index: 2, included: true }] }
      : id === H2 ? { trackers: [], files: [{ index: 0, included: true }] } : null),
  };

  // ---- Round trip ---------------------------------------------------------------------------
  const backup = await E.buildBackup(deps);
  const text = E.serializeBackup(backup);
  const parsed = M.parseBackup(text);
  check('round trip: parse ok', parsed.ok === true);
  const b = parsed.backup;
  check('envelope: format and version', b.format === 'maglev-backup' && b.v === 2 && b.app === '0.19' && b.created === 1763000000000);
  check('round trip: three torrents', b.torrents.length === 3);
  check('round trip: skipped needs_link and non-http downloads', b.downloads.length === 1 && b.downloads[0].url === 'https://host.example/a/file.zip');
  const t1 = b.torrents.find((t) => t.infoHash === H1);
  const m1 = parseMagnet(t1.magnet);
  check('magnet carries hash, name and trackers', m1 && m1.infoHash === H1 && m1.name === t1.name && m1.trackers.length === 2 && m1.trackers[1] === 'https://t2.example/announce?x=1');
  check('selected files are the included indices', JSON.stringify(t1.onlyFiles) === '[0,2]');
  check('all files included means null', b.torrents.find((t) => t.infoHash === H2).onlyFiles === null);
  check('user pause is kept, rule pause is not', t1.paused === true && b.torrents.find((t) => t.infoHash === H3).paused === false);
  check('torrent without detail still exports a magnet', parseMagnet(b.torrents.find((t) => t.infoHash === H3).magnet)?.infoHash === H3);
  check('folder and added date kept', t1.folder === FOLDER && t1.addedAt === 1000);
  const dlp = (state, pausedBy) => E.downloadToBackup({ id: 'd9', urlDisplay: 'https://a.example/f.zip', name: 'f.zip', state, pausedBy, size: 1, downloaded: 0, downBps: 0, eta: -1, segmentsActive: 0, resumable: true, folder: '/x', addedAt: 1, error: null });
  check('link download: user pause is kept, rule pauses (storage_full, wifi_only) export as not paused', dlp('paused', 'user').paused === true && dlp('paused', 'storage_full').paused === false && dlp('paused', 'wifi_only').paused === false && dlp('paused', null).paused === true && dlp('downloading', null).paused === false);
  check('torrentData failure does not stop the export', (await E.buildBackup({ ...deps, torrentData: async () => { throw new Error('x'); } })).torrents.length === 3);
  check('file name', E.backupFileName(Date.UTC(2026, 10, 13)) === 'maglev-2026-11-13.maglev-backup.json');

  // ---- Secrets ------------------------------------------------------------------------------
  const keyLike = (obj, trail = '') => {
    const hits = [];
    if (Array.isArray(obj)) obj.forEach((v, i) => hits.push(...keyLike(v, `${trail}[${i}]`)));
    else if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        if (F.isSecretField(k, v)) hits.push(`${trail}.${k}`);
        hits.push(...keyLike(v, `${trail}.${k}`));
      }
    }
    return hits;
  };
  check('no field named like a key or token anywhere', keyLike(JSON.parse(text)).length === 0, keyLike(JSON.parse(text)).join(', '));
  for (const leak of ['SECRET1', 'SECRET2', 'sk-LEAK', 'hunter2', 'bob', 'assistant.openrouter', 'private query']) {
    check(`file never contains "${leak}"`, !text.includes(leak));
  }
  check('a boolean named like a secret survives (Block cookies from other sites off stays off)', b.prefs['maglev.browser.prefs.v1'].blockThirdPartyCookies === false);
  check('a string named like a secret is still dropped', b.prefs['maglev.browser.prefs.v1'].cookieNote === undefined);
  check('scrubSecrets keeps booleans and numbers, drops strings and objects', JSON.stringify(F.scrubSecrets({ blockThirdPartyCookies: false, maxTokens: 5, apiKey: 'k', tokensUsed: { a: 1 } })) === '{"blockThirdPartyCookies":false,"maxTokens":5}');
  check('torznab URL keeps its non-secret query', text.includes('t.example/api?t=search'));
  check('assistant prefs keep provider choice', b.prefs['maglev.assistant.prefs.v1'].model === 'm' && b.prefs['maglev.assistant.prefs.v1'].enabled === true);
  check('device-bound settings are out of the file', b.settings.downloadFolder === null && b.settings.storage.customSafUri === undefined);
  check('scrubUrl drops credentials and secret params', F.scrubUrl('https://u:p@h.example/x?token=1&a=2') === 'https://h.example/x?a=2');

  // ---- Version and shape --------------------------------------------------------------------
  const future = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 3 }));
  check('future version is refused with a plain message', !future.ok && future.reason === 'too_new' && /newer Maglev/.test(future.message));
  for (const [name, input] of [['not JSON', 'nope{'], ['wrong format', '{"format":"x","v":1}'], ['no version', '{"format":"maglev-backup"}'], ['v0', '{"format":"maglev-backup","v":0}'], ['an array', '[]'], ['null', 'null']]) {
    const r = M.parseBackup(input);
    check(`refuses ${name}`, !r.ok && r.reason === 'not_backup' && r.message === "That isn't a Maglev backup.");
  }
  const sparse = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, torrents: [{ infoHash: 'zz' }, null, 5, { infoHash: H1.toUpperCase(), name: 'N', onlyFiles: [2, 'x', -1, 2, 0] }], downloads: [{ url: 'file:///x' }, { url: 'https://a.example/f' }] }));
  check('bad entries are dropped, good ones normalised', sparse.ok && sparse.backup.torrents.length === 1 && sparse.backup.torrents[0].infoHash === H1 && JSON.stringify(sparse.backup.torrents[0].onlyFiles) === '[0,2]' && sparse.backup.downloads.length === 1);
  check('missing parts are empty, not errors', sparse.ok && sparse.backup.settings === null && Object.keys(sparse.backup.prefs).length === 0);

  // ---- Settings go through the store's migrate ----------------------------------------------
  const old = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, settings: { version: 1, settings: { appearance: { fontStyle: 'bogus' }, bandwidth: { maxActiveDownloads: 'many' } } } }));
  check('old or broken settings are migrated to the current schema', old.ok && old.backup.settings.appearance.fontStyle === 'clean' && old.backup.settings.bandwidth.maxActiveDownloads === DEFAULT_SETTINGS.bandwidth.maxActiveDownloads && old.backup.settings.power && old.backup.settings.network.proxy);
  const merged = F.mergeDeviceBound(b.settings, settings);
  check("import keeps this phone's folder and proxy login", merged.downloadFolder.uri === 'content://tree/x' && merged.network.proxy.password === 'hunter2' && merged.storage.customSafUri === 'content://tree/x');
  check('Boost settings survive the backup round trip', JSON.stringify(b.settings.network.boost) === JSON.stringify(settings.network.boost));
  const noBoost = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, settings: { version: 4, settings: { network: { wifiOnly: true } } } }));
  check('a backup without Boost reads as off, 1 GB, per day, day 1', noBoost.ok && JSON.stringify(noBoost.backup.settings.network.boost) === JSON.stringify(DEFAULT_SETTINGS.network.boost) && noBoost.backup.settings.network.boost.limitMb === 1000);
  const { toGovernance } = await import('../modules/maglev-engine/src/toNativeConfig.ts');
  const gb = toGovernance(settings).boost;
  check('governance carries Boost and whether a proxy is set', gb && gb.enabled === true && gb.limitMb === 2000 && gb.period === 'month' && gb.monthStartDay === 15 && gb.chargingOnly === true && gb.proxySet === true);
  const oddBoost = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, settings: { version: 4, settings: { network: { boost: { enabled: true, limitMb: 10, period: 'week', monthStartDay: 40, chargingOnly: 'yes' } } } } }));
  const ob = oddBoost.ok && oddBoost.backup.settings.network.boost;
  const noLimitBoost = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, settings: { version: 4, settings: { network: { boost: { enabled: true, limitMb: 0, period: 'day', monthStartDay: 1, chargingOnly: false } } } } }));
  const customBoost = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, settings: { version: 4, settings: { network: { boost: { enabled: true, limitMb: 777, period: 'day', monthStartDay: 1, chargingOnly: false } } } } }));
  check('Boost accepts any whole MB from 50 to 1,000,000', customBoost.ok && customBoost.backup.settings.network.boost.limitMb === 777);
  check('Boost No limit (0) survives a backup read', noLimitBoost.ok && noLimitBoost.backup.settings.network.boost.limitMb === 0);
  check('odd Boost values fall back one by one', ob && ob.enabled === true && ob.limitMb === 1000 && ob.period === 'day' && ob.monthStartDay === 1 && ob.chargingOnly === false);
  check('import does not change onboarding state', F.mergeDeviceBound({ ...b.settings, onboarded: true }, { ...settings, onboarded: false }).onboarded === false);

  // ---- Bookmarks ----------------------------------------------------------------------------
  const bms = b.prefs['maglev.browser.bookmarks.v1'];
  check('bookmarks are exported and survive the round trip', Array.isArray(bms) && bms.length === 2 && bms[0].url === 'https://a.example/x');
  check('bookmarks belong to the settings part', F.PART_PREFS.settings.includes('maglev.browser.bookmarks.v1'));
  check('browsing history is never exported', !text.includes('secret.example') && !('maglev.browser.history.v1' in b.prefs));
  check('preview counts bookmarks', F.previewCounts(b).bookmarks === 2 && /2 bookmarks/.test(F.previewSentence(F.previewCounts(b))));
  const noBm = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, prefs: { 'maglev.tabs.prefs.v1': { order: [] } } }));
  check('an older backup without bookmarks parses and previews fine', noBm.ok && noBm.backup.prefs['maglev.browser.bookmarks.v1'] === undefined && F.previewCounts(noBm.backup).bookmarks === 0);

  // ---- Preview ------------------------------------------------------------------------------
  const p = F.previewCounts(b);
  check('preview counts', p.torrents === 3 && p.downloads === 1 && p.hasSettings && p.searchSources === 2 && p.feeds === 1 && p.hasSchedule && p.hasAssistant);
  check('preview sentence', F.previewSentence(p) === 'This backup has 3 torrents, 1 download, your settings, 2 search sources, 1 feed and 2 bookmarks.', F.previewSentence(p));
  check('preview sentence for the spec example', F.previewSentence({ torrents: 12, downloads: 3, hasSettings: true, searchSources: 28, feeds: 0 }) === 'This backup has 12 torrents, 3 downloads, your settings and 28 search sources.');
  check('empty backup says so', F.previewSentence({ torrents: 0, downloads: 0, hasSettings: false, searchSources: 0, feeds: 0 }) === 'This backup is empty.');

  // ---- Restore: duplicates, folders, paused, parts -------------------------------------------
  const calls = [];
  const engine = {
    addTorrent: async (src, o) => { calls.push(['addTorrent', src, o]); const h = parseMagnet(src).infoHash; return { ok: true, id: h, infoHash: h }; },
    addDownload: async (url, o) => { calls.push(['addDownload', url, o]); return { ok: true, id: `dl-${calls.length}` }; },
    recheck: async (id) => { calls.push(['recheck', id]); return { ok: true }; },
    resume: async (id) => { calls.push(['resume', id]); return { ok: true }; },
    resumeDownload: async (id) => { calls.push(['resumeDownload', id]); return { ok: true }; },
  };
  const applied = { settings: null, prefs: [] };
  const mk = (over = {}) => ({
    engine, folderExists: (f) => f === FOLDER, existingHashes: new Set([H2]), existingUrls: ['https://HOST.example/a/file.zip/'],
    currentSettings: settings, applySettings: (s) => { applied.settings = s; }, applyPref: (k) => { applied.prefs.push(k); }, ...over,
  });
  const all = new Set(F.BACKUP_PARTS);
  const bk = {
    ...b,
    torrents: b.torrents.map((t) => (t.infoHash === H3 ? { ...t, folder: '/sdcard/Gone' } : t)),
    downloads: [...b.downloads, { url: 'https://other.example/z', name: 'z', folder: '/sdcard/Gone', paused: false, state: 'downloading', addedAt: 1 }],
  };
  const r = await I.restoreBackup(bk, all, mk());
  check('a restore with no video downloads adds no queues', Array.isArray(r.addedQueueIds) && r.addedQueueIds.length === 0);
  check('duplicate torrent (same info hash) is skipped', r.torrentsAdded === 2 && r.torrentsSkipped === 1 && !calls.some((c) => c[0] === 'addTorrent' && parseMagnet(c[1]).infoHash === H2));
  check('duplicate download (same URL, any case or slash) is skipped', r.downloadsAdded === 1 && r.downloadsSkipped === 1);
  check('everything is added paused', calls.filter((c) => c[0] === 'addTorrent' || c[0] === 'addDownload').every((c) => c[2].paused === true));
  check('selected files travel with the torrent', JSON.stringify(calls.find((c) => c[0] === 'addTorrent' && c[1].includes(H1))[2].onlyFiles) === '[0,2]');
  const goneT = calls.find((c) => c[0] === 'addTorrent' && c[1].includes(H3));
  check('missing folder falls back to the default', goneT[2].outputFolder === null);
  check('existing folder is used', calls.find((c) => c[0] === 'addTorrent' && c[1].includes(H1))[2].outputFolder === FOLDER);
  check('folder fallback is counted for the note', r.defaultFolderCount === 2, String(r.defaultFolderCount));
  check('added torrents are rechecked', calls.filter((c) => c[0] === 'recheck').length === 2);
  check('settings and prefs applied', r.settingsApplied && applied.settings.downloadFolder.uri === 'content://tree/x' && applied.prefs.includes('maglev.search.prefs.v2') && applied.prefs.includes('maglev.tabs.prefs.v1'));
  const started = await I.startAdded(r, engine);
  check('Start all resumes only what was added', started === 3 && calls.filter((c) => c[0] === 'resume').map((c) => c[1]).sort().join() === [H1, H3].sort().join());

  calls.length = 0; applied.prefs.length = 0; applied.settings = null;
  const r2 = await I.restoreBackup(bk, new Set(['torrents']), mk());
  check('unticked parts are not touched', !r2.settingsApplied && applied.prefs.length === 0 && r2.downloadsAdded === 0 && !calls.some((c) => c[0] === 'addDownload'));
  const r3 = await I.restoreBackup(bk, new Set(['settings']), mk());
  check('settings only: no torrents added', r3.torrentsAdded === 0 && r3.settingsApplied);
  const r4 = await I.restoreBackup(bk, new Set(['torrents']), mk({ engine: { ...engine, addTorrent: async () => ({ ok: false, code: 'DUPLICATE', message: '' }) } }));
  check('engine DUPLICATE counts as skipped', r4.torrentsSkipped === 3 && r4.torrentsAdded === 0 && r4.torrentsFailed === 0);
  const r5 = await I.restoreBackup(bk, new Set(['torrents']), mk({ engine: { ...engine, addTorrent: async () => { throw new Error('boom'); } } }));
  check('a failing add is counted, not thrown', r5.torrentsFailed === 2);
  check('urlKey ignores case and trailing slash', I.urlKey('https://A.example/x/') === I.urlKey('https://a.example/x'));

  // ---- Include stats ------------------------------------------------------------------------
  const SO = await import('../utils/backup/statsOption.ts');
  const section = { v: 1, records: [], daily: [], monthly: [] };
  const withStats = await E.buildBackup({ ...deps, stats: section });
  const noStats = await E.buildBackup({ ...deps, stats: null });
  check('stats: export without the tick omits stats', !('stats' in noStats) && !('stats' in b));
  check('stats: export with the tick includes stats', 'stats' in withStats && withStats.stats === section);
  check('stats: the tick is passed to the export', SO.exportOptions(false).includeStats === false && SO.exportOptions(true).includeStats === true);
  check('stats: the pref defaults to off', SO.getIncludeStats() === false);
  SO.setIncludeStats(true);
  check('stats: the pref is remembered', SO.getIncludeStats() === true);
  SO.setIncludeStats(false);
  check('stats: the pref can go back off', SO.getIncludeStats() === false);
  check('stats: restore asks for stats when the file has them and they are ticked', SO.restoreParts(withStats, ['torrents'], true).includes('stats'));
  check('stats: restore skips stats when unticked', !SO.restoreParts(withStats, ['torrents'], false).includes('stats'));
  check('stats: restore skips stats when the file has none', !SO.restoreParts(noStats, ['torrents'], true).includes('stats') && !SO.hasStats(noStats));
  check('stats: the screen passes the tick and offers the restore row', /exportBackup\(exportOptions\(includeStats\)\)/.test(read('app/settings/backup.tsx')) && /hasStats\(step\.backup\)/.test(read('app/settings/backup.tsx')));


  // ---- Video-site downloads (page link, not the signed file address) ------------------------------
  const vid = (over = {}) => ({ ...dl('https://cdn.example/v/clip.mp4', { fromRead: true, pageUrl: 'https://video.example/watch?v=abc123', name: 'clip.mp4' }), ...over });
  const v1 = E.downloadToBackup(vid());
  check('video site: the page link is saved with its video id, not the file address', v1.url === 'https://video.example/watch?v=abc123' && v1.video.page === v1.url && v1.video.kind === 'video');
  check('video site: a signed query on the page link is still scrubbed', E.downloadToBackup(vid({ pageUrl: 'https://video.example/watch?v=abc&sig=SECRET9&token=T' })).video.page === 'https://video.example/watch?v=abc');
  check('video site: a stream read from a video site keeps its page link', E.downloadToBackup(dl('https://cdn.example/m.m3u8', { fromRead: true, stream: { kind: 'hls', segmentsDone: 0, segmentsTotal: 5 }, pageUrl: 'https://video.example/p/1' })).video.page === 'https://video.example/p/1');
  check('video site: a stream saved from a browser page is not read back by its page (it may hold several videos)', E.downloadToBackup(dl('https://cdn.example/m.m3u8', { stream: { kind: 'hls', segmentsDone: 0, segmentsTotal: 5 }, pageUrl: 'https://video.example/p/1' })).video.page === null);
  check('video site: an item with no page link is kept with page null so restore can count it', E.downloadToBackup(vid({ pageUrl: null })).video.page === null);
  const mp3 = E.downloadToBackup(vid({ audioConvert: { format: 'mp3', kbps: 320, title: '', artist: '', coverPath: '' } })).video;
  const opus = E.downloadToBackup(vid({ audioConvert: { format: 'opus', kbps: 0, title: '', artist: '', coverPath: '' } })).video;
  const m4a = E.downloadToBackup(vid({ extractAudio: true })).video;
  check('video site: audio choices (MP3 bitrate, Opus, M4A) are kept', mp3.kind === 'audio' && mp3.audio.format === 'mp3' && mp3.audio.mp3Bitrate === 320 && opus.audio.format === 'opus' && m4a.audio.format === 'm4a');
  check('video site: an unfinished video whose file link expired is still saved by its page link', E.downloadToBackup(vid({ state: 'needs_link' })).video.page === 'https://video.example/watch?v=abc123');
  check('plain file link has no video part', E.downloadToBackup(dl('https://host.example/a.zip')).video === undefined);
  const vText = E.serializeBackup(await E.buildBackup({ ...deps, downloads: [vid(), vid({ pageUrl: null, urlDisplay: 'https://cdn.example/v/other.mp4' }), vid({ pageUrl: 'https://video.example/watch?v=song', audioConvert: { format: 'mp3', kbps: 0, title: '', artist: '', coverPath: '' } })] }));
  const vb = M.parseBackup(vText).backup;
  check('video site: entries survive the file round trip', vb.downloads.length === 3 && vb.downloads[0].video.page === 'https://video.example/watch?v=abc123' && vb.downloads[1].video.page === null && vb.downloads[2].video.audio.mp3Bitrate === 0);
  const queues = [];
  const vEngine = { ...engine, videoQueueStart: async (q) => { queues.push(q); return { ok: true, id: `q${queues.length}` }; } };
  calls.length = 0;
  const rv = await I.restoreBackup(vb, new Set(['downloads']), mk({ engine: vEngine, existingUrls: [], existingPageUrls: [], defaultVideoQuality: () => '720p' }));
  check('restore: video downloads go through the video-site queue, not addDownload', calls.filter((c) => c[0] === 'addDownload').length === 0 && queues.length === 2);
  const vq = queues.find((q) => q.quality === '720p');
  const aq = queues.find((q) => q.quality === 'audio');
  check('restore: the video queue reads the page link', vq.entries.length === 1 && vq.entries[0].url === 'https://video.example/watch?v=abc123');
  check('restore: the sound queue carries the user choice (MP3, variable)', aq.audio.audioFormat === 'mp3' && aq.audio.mp3Bitrate === 'variable' && aq.entries[0].url.endsWith('v=song'));
  check('restore: an item with no page link is counted as expired, not added', rv.downloadsExpired === 1 && rv.downloadsQueued === 2 && rv.downloadsAdded === 0 && rv.downloadsFailed === 0);
  check('restore: every restored video queue is added paused and its id is kept for Start all', queues.length === 2 && queues.every((q) => q.paused === true) && rv.addedQueueIds.join() === 'q1,q2');
  const rv2 = await I.restoreBackup(vb, new Set(['downloads']), mk({ engine: vEngine, existingUrls: [], existingPageUrls: ['https://VIDEO.example/watch?v=abc123'] }));
  check('restore: a video already here (same page, same video id) is skipped', rv2.downloadsSkipped === 1 && rv2.downloadsQueued === 1);
  check('restore: Best keeps Best and 720 stays 720p; Ask (nobody to ask in a background queue) becomes 720p', I.restoreVideoQuality('best') === 'best' && I.restoreVideoQuality('720') === '720p' && I.restoreVideoQuality(undefined) === '720p' && I.restoreVideoQuality('ask') === '720p');
  const released = [];
  const sa = await I.startAdded({ addedTorrentIds: [], addedDownloadIds: [], addedQueueIds: rv.addedQueueIds }, { ...engine, videoQueueStartAll: async (id) => { released.push(id); return { ok: true, started: 3 }; } });
  check('restore: Start all releases each restored video queue and counts what it started', released.join() === 'q1,q2' && sa === 6);
  check('restore: Start all on an engine without the queue call still resolves', (await I.startAdded({ addedTorrentIds: [], addedDownloadIds: [], addedQueueIds: ['q9'] }, engine)) === 0);
  check('restore: the Video quality setting keeps its own height (360 stays 360p, 1440 stays 1440p)', I.restoreVideoQuality('360') === '360p' && I.restoreVideoQuality('1440') === '1440p' && I.restoreVideoQuality('2160') === '2160p' && I.restoreVideoQuality('1080') === '1080p' && I.restoreVideoQuality('ask') === '720p');
  check('restore: a different video id on the same host is not a duplicate', I.pageKey('https://video.example/watch?v=a') !== I.pageKey('https://video.example/watch?v=b'));
  const pageAudio = (extra) => vid({ pageUrl: 'https://video.example/watch?v=both', ...extra });
  const both = M.parseBackup(E.serializeBackup(await E.buildBackup({ ...deps, downloads: [pageAudio({ name: 'both.mp4' }), pageAudio({ name: 'both.m4a' })] })));
  check('video site: a plain M4A file is saved as sound, not as a video', both.backup.downloads[1].video.kind === 'audio' && both.backup.downloads[1].video.audio.format === 'm4a' && both.backup.downloads[0].video.kind === 'video');
  check('video site: a video and its sound from one page both survive the file', both.backup.downloads.length === 2);
  queues.length = 0;
  const rb = await I.restoreBackup(both.backup, new Set(['downloads']), mk({ engine: vEngine, existingUrls: [], existingPageUrls: [] }));
  check('restore: a video and its sound from one page are both queued', rb.downloadsQueued === 2 && rb.downloadsSkipped === 0 && queues.length === 2);
  queues.length = 0;
  const twoSites = M.parseBackup(E.serializeBackup(await E.buildBackup({ ...deps, downloads: [vid({ pageUrl: 'https://video.example/watch?v=s1' }), vid({ pageUrl: 'https://www.video.example/watch?v=s2' }), vid({ pageUrl: 'https://other.example/watch?v=s3' })] })));
  await I.restoreBackup(twoSites.backup, new Set(['downloads']), mk({ engine: vEngine, existingUrls: [], existingPageUrls: [] }));
  check('restore: videos from different sites go in separate queues (one site rate-limiting cannot stop the other)', queues.length === 2 && queues.some((q) => q.entries.length === 2) && queues.some((q) => q.entries.length === 1 && q.entries[0].url.includes('other.example')));
  const ph = (n, over = {}) => vid({ name: `Post ${n}.jpg`, pageUrl: `https://video.example/p/xyz?img_index=${n}`, ...over });
  const photoFile = M.parseBackup(E.serializeBackup(await E.buildBackup({ ...deps, downloads: [ph(1), ph(2), vid({ pageUrl: 'https://video.example/p/xyz?img_index=3', name: 'Post 3.mp4' })] })));
  check('photos: a saved photo keeps its kind and its place in the post', photoFile.backup.downloads[0].video.kind === 'photo' && photoFile.backup.downloads[1].video.page.endsWith('img_index=2') && photoFile.backup.downloads[2].video.kind === 'video');
  queues.length = 0;
  const rph = await I.restoreBackup(photoFile.backup, new Set(['downloads']), mk({ engine: vEngine, existingUrls: [], existingPageUrls: [], defaultVideoQuality: () => '720p' }));
  const photoQ = queues.find((q) => q.quality === 'photo');
  check('photos: restore sends photos to a photo queue (paused, one entry per place) and the video to the video queue', !!photoQ && photoQ.paused === true && photoQ.entries.length === 2 && photoQ.entries[1].url.endsWith('img_index=2') && queues.some((q) => q.quality === '720p' && q.entries.length === 1) && rph.downloadsQueued === 3);
  const oldKind = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 2, downloads: [{ url: 'https://video.example/p/xyz', name: 'a.jpg', video: { page: 'https://video.example/p/xyz', kind: 'video' } }] }));
  check('photos: an older file with no photo kind still imports as a video', oldKind.ok && oldKind.backup.downloads[0].video.kind === 'video');
  const rv3 = await I.restoreBackup(vb, new Set(['downloads']), mk({ engine: { ...engine, videoQueueStart: async () => ({ ok: false, code: 'X', message: '' }) }, existingUrls: [] }));
  check('restore: a queue that cannot start counts as failed', rv3.downloadsFailed === 2);
  const oldV1 = M.parseBackup(JSON.stringify({ format: 'maglev-backup', v: 1, downloads: [{ url: 'https://host.example/old.zip', name: 'old.zip' }] }));
  const rOld = await I.restoreBackup(oldV1.backup, new Set(['downloads']), mk({ existingUrls: [] }));
  check('a version 1 file still restores (plain link, no video part, no debrid)', oldV1.ok && oldV1.backup.downloads[0].video === undefined && rOld.downloadsAdded === 1 && rOld.downloadsExpired === 0 && rOld.debridSignIn.length === 0);

  // ---- Debrid services: names only ----------------------------------------------------------
  const withDebrid = await E.buildBackup({ ...deps, debridServices: ['torbox'] });
  const dText = E.serializeBackup(withDebrid);
  check('debrid: connected service names are saved', M.parseBackup(dText).backup.debridServices[0] === 'torbox');
  const rd = await I.restoreBackup(M.parseBackup(dText).backup, new Set(['settings']), mk({ connectedDebrid: async () => [] }));
  check('debrid: restore lists the service to sign in to again', rd.debridSignIn.length === 1 && rd.debridSignIn[0] === 'torbox');
  const rd2 = await I.restoreBackup(M.parseBackup(dText).backup, new Set(['settings']), mk({ connectedDebrid: async () => ['torbox'] }));
  check('debrid: a service already connected here is not listed', rd2.debridSignIn.length === 0);
  check('debrid: no service, no field', !('debridServices' in b));

  // ---- The settings 1.3 and 1.4 added -------------------------------------------------------
  const extra = {
    'maglev.update.prefs.v1': { updateMode: 'ask', updateAutoCheck: false, showHighlights: false, videoSitesAuto: false, videoSitesMobile: true, lastCheckAt: 5, skippedVersion: '9', pending: { info: {}, path: '/data/x.apk' }, available: { version: '9' }, refused: [{ sha256: 'a', at: 1 }] },
    'maglev.lists.prefs.v1': { listsAutoCheck: false, appliedSerial: 4, sourcesFile: { serial: 4 }, lastListCheckAt: 7 },
    'maglev.linkDownloads.prefs.v1': { downloadParts: 16, streamChunks: 9 },
    'maglev.stats.prefs.v1': { keepStats: false, mobileLimitMb: 500 },
    'opensubtitles.prefs': { useForAuto: true, keyState: 'working', hasKey: true, username: 'someone', tokenState: 'valid' },
    'maglev.clipboard.catch.v1': 0,
    'maglev.transfers.sort': { key: 'size', dir: 'asc' },
    'maglev.transfers.nameLines.v1': 3,
    'maglev.watch.v1': [{ id: 'w1', query: 'some show', category: 'tv', mustContain: [], intervalHours: 6, mobileData: false, paused: false, createdAt: 1, lastCheckedAt: 99, lastNewAt: 5, lastNewName: 'x', seen: ['k1', 'k2'] }],
  };
  const eb = (await E.buildBackup({ ...deps, readPref: (k) => extra[k] ?? prefs[k] }));
  const ep = M.parseBackup(E.serializeBackup(eb)).backup.prefs;
  check('extra prefs: update choices are saved, update files and history are not', ep['maglev.update.prefs.v1'].videoSitesAuto === false && ep['maglev.update.prefs.v1'].videoSitesMobile === true && ep['maglev.update.prefs.v1'].updateMode === 'ask' && ep['maglev.update.prefs.v1'].updateAutoCheck === false && ep['maglev.update.prefs.v1'].pending === undefined && ep['maglev.update.prefs.v1'].available === undefined && ep['maglev.update.prefs.v1'].refused === undefined && ep['maglev.update.prefs.v1'].lastCheckAt === undefined);
  check('extra prefs: list auto-check only', JSON.stringify(ep['maglev.lists.prefs.v1']) === '{"listsAutoCheck":false}');
  check('extra prefs: link download parts and chunks', ep['maglev.linkDownloads.prefs.v1'].downloadParts === 16 && ep['maglev.linkDownloads.prefs.v1'].streamChunks === 9);
  check('extra prefs: stats prefs', ep['maglev.stats.prefs.v1'].keepStats === false && ep['maglev.stats.prefs.v1'].mobileLimitMb === 500);
  check('extra prefs: OpenSubtitles use-for-auto only, no account state', JSON.stringify(ep['opensubtitles.prefs']) === '{"useForAuto":true}');
  check('extra prefs: clipboard, Transfers sort and name lines', ep['maglev.clipboard.catch.v1'].on === false && ep['maglev.transfers.sort'].key === 'size' && ep['maglev.transfers.nameLines.v1'].lines === 3);
  check('extra prefs: watches travel without what they have seen', ep['maglev.watch.v1'].length === 1 && ep['maglev.watch.v1'][0].query === 'some show' && ep['maglev.watch.v1'][0].seen.length === 0 && ep['maglev.watch.v1'][0].lastCheckedAt === 0);
  check('extra prefs: new pref keys sit in a restore part', ['update', 'lists', 'linkDownloads', 'statsPrefs', 'openSubtitles', 'clipboard', 'transfersSort', 'transfersNameLines', 'watch'].every((k) => Object.values(F.PART_PREFS).flat().includes(F.PREF_KEYS[k])));
  const rx = await I.restoreBackup({ ...b, prefs: ep }, new Set(['settings', 'search', 'feeds', 'schedule', 'assistant']), mk());
  check('extra prefs: restore hands every one to its store', Object.values(F.PREF_KEYS).every((k) => !ep[k] || rx.prefsApplied.includes(k)) && rx.prefsApplied.includes('maglev.watch.v1'));

  // ---- Feed and source addresses: cleaned under any field name ------------------------------
  const cleaned = F.scrubSecrets({ feeds: [{ link: 'https://t.example/rss?rsskey=AAA&torrent_pass=BBB&uid=7', href: 'https://t.example/r?authkey=CCC&cat=1', nested: { endpoint: 'https://t.example/x?passkey=DDD' } }], note: 'see https://x.example?token=EEE for details' });
  const cText = JSON.stringify(cleaned);
  check('addresses are cleaned in any field, not only one called url', !/AAA|BBB|CCC|DDD/.test(cText) && cText.includes('uid=7') && cText.includes('cat=1'));
  check('text that only contains an address is left alone', cleaned.note === 'see https://x.example?token=EEE for details');
  check('a field named url is cleaned even with a space in the address', !F.scrubSecrets({ url: 'https://example.com/api?token=PRIVATE&name=My Feed' }).url.includes('PRIVATE') && F.scrubSecrets({ url: 'https://example.com/api?token=PRIVATE&name=My Feed' }).url.includes('name=My Feed'));
  check('an ordinary query is kept', F.scrubUrl('https://v.example/watch?v=abc&list=PL1') === 'https://v.example/watch?v=abc&list=PL1');
  check('feed export never carries a passkey', !E.serializeBackup(await E.buildBackup({ ...deps, readPref: (k) => (k === 'maglev.feeds.list.v1' ? [{ id: 'f', name: 'F', feedLink: 'https://f.example/rss?passkey=ZZZ9&x=1' }] : undefined) })).includes('ZZZ9'));

  // ---- Every stored key is in the backup or on the "never" list ------------------------------
  const keyFiles = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const rel = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(ent.name)) keyFiles.push(rel);
    }
  };
  for (const d of ['app', 'components', 'context', 'hooks', 'utils', 'modules/maglev-engine/src']) { if (fs.existsSync(path.join(root, d))) walk(d); }
  const found = new Map();
  for (const f of keyFiles) {
    const src = read(f);
    for (const m of src.matchAll(/\b[A-Za-z_]*(?:KEY|SECRET)[A-Za-z_]*\s*(?::\s*string\s*)?=\s*['"]([A-Za-z][A-Za-z0-9]*\.[A-Za-z0-9_.-]+)['"]/g)) found.set(m[1], f);
  }
  check('key scan finds the stored keys (guards the scan itself)', found.size >= 30 && found.has('maglev.watch.v1') && found.has('maglev.update.prefs.v1'), `found ${found.size}`);
  const covered = new Set(Object.values(F.PREF_KEYS));
  const missing = [...found].filter(([k]) => !covered.has(k) && !(k in F.NEVER_BACK_UP)).map(([k, f]) => `${k} (${f})`);
  check('every stored key is in the backup (PREF_KEYS) or on NEVER_BACK_UP', missing.length === 0, `add to utils/backup/format.ts: ${missing.join(', ')}`);
  check('no key is both backed up and on the never list', [...covered].every((k) => !(k in F.NEVER_BACK_UP)));
  check('every NEVER_BACK_UP entry still exists in the code (no stale entries)', Object.keys(F.NEVER_BACK_UP).every((k) => found.has(k)), Object.keys(F.NEVER_BACK_UP).filter((k) => !found.has(k)).join(', '));
  check('no secret-named key is ever backed up', [...covered].every((k) => !/(apikey|token|secret|password)/i.test(k)));

  // ---- Wiring -------------------------------------------------------------------------------
  const screen = read('app/settings/backup.tsx');
  check('screen reads copy from constants/copy.ts', /backupCopy/.test(screen));
  check('screen has no raw colours', !/#[0-9a-fA-F]{3,8}\b/.test(screen));
  check('copy says secrets are never saved', /never saved/.test(read('constants/copy.ts')));

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nbackup: all checks passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
