#!/usr/bin/env node
// A finished torrent never reads 99%, "Done · {reason}" on the card, Resume is not offered for a
// torrent held by a file health tag (card, swipe, menu, selection, Resume all, Kotlin), and a refused resume explains itself.
// Needs Node 22.18+.
process.removeAllListeners('warning');

const fs = require('fs');
const { readRustModule } = require('./lib/rust-module');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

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

const GB = 1024 * 1024 * 1024;
const row = (o = {}) => ({
  id: 'a', name: 'Season', state: 'PAUSED', pausedBy: 'files_changed', health: 'files_changed', finished: true,
  downloadSpeedBytes: 0, uploadSpeedBytes: 0, downloadedBytes: 24 * GB, totalSizeBytes: 24 * GB, includedBytes: 0,
  progressPercent: 99.6, etaSeconds: -1, error: null, ...o,
});

(async () => {
  const model = await import('../components/transfers/model.ts');
  const rules = await import('../components/transfers/resumeRules.ts');
  const { swipePlan } = await import('../components/transfers/swipe.ts');

  console.log('[card lines]');
  let s = model.torrentStatus(row(), '—');
  check('finished + files_changed: "Done · Files changed", no percent, size on the right', s.lead === 'Done · Files changed' && !s.pct && s.value === '24.0 GB' && s.slot === 'size', JSON.stringify(s));
  s = model.torrentStatus(row({ pausedBy: 'files_missing', health: 'files_missing' }), '—');
  check('finished + files_missing: "Done · Needs your choice"', s.lead === 'Done · Needs your choice' && !s.pct, JSON.stringify(s));
  s = model.torrentStatus(row({ pausedBy: 'files_foreign', health: 'files_foreign' }), '—');
  check('finished + files_foreign: "Done · Needs your choice"', s.lead === 'Done · Needs your choice' && !s.pct, JSON.stringify(s));
  s = model.torrentStatus(row({ pausedBy: 'user', health: null }), '—');
  check('finished + user pause: "Done · Paused"', s.lead === 'Done · Paused' && !s.pct, JSON.stringify(s));
  s = model.torrentStatus(row({ finished: false, pausedBy: 'user', health: null }), '—');
  check('finished by bytes alone (no flag) is still Done', s.lead === 'Done · Paused' && !s.pct, JSON.stringify(s));
  s = model.torrentStatus(row({ finished: false, pausedBy: 'user', health: null, downloadedBytes: 12 * GB }), '—');
  check('unfinished paused keeps the percent', s.lead === 'Paused' && s.pct === '50%', JSON.stringify(s));
  s = model.torrentStatus(row({ finished: false, pausedBy: 'user', health: null, downloadedBytes: 24 * GB - 1 }), '—');
  check('unfinished never reads above 99', s.pct === '99%', JSON.stringify(s));
  check('seed lines are unchanged', model.torrentStatus(row({ pausedBy: 'seed_limit', health: null }), '—').lead.startsWith('Done'));
  check('storage_full is not turned into Done', model.torrentStatus(row({ pausedBy: 'storage_full', health: 'storage_full', finished: false, downloadedBytes: 12 * GB }), '—').pct === '50%');

  console.log('[no Resume for a held torrent]');
  check('card: files_changed has no button', model.torrentCardAction(row()) === null);
  for (const tag of ['files_missing', 'files_foreign']) {
    const a = model.torrentCardAction(row({ pausedBy: tag, health: tag }));
    check(`card: ${tag} offers Choose folder`, !!a && a.kind === 'choose' && a.label === 'Choose folder' && a.icon === 'folder', JSON.stringify(a));
    const u = model.torrentCardAction(row({ pausedBy: 'user', health: tag }));
    check(`card: user pause over ${tag} still offers Choose folder`, !!u && u.kind === 'choose', JSON.stringify(u));
  }
  // Files that were there and match nothing: the card says Choose (the answer is Skip them or Replace, not a folder).
  const mm = model.torrentCardAction(row({ pausedBy: 'files_mismatch', health: 'files_mismatch' }));
  check('card: files_mismatch offers Choose', !!mm && mm.kind === 'choose' && mm.label === 'Choose', JSON.stringify(mm));
  check('files_mismatch holds the torrent and needs a choice', model.isHeldByFiles({ health: 'files_mismatch' }) && model.needsChoice({ pausedBy: 'files_mismatch' }));
  check('finished + files_mismatch: "Done · Needs your choice"', model.torrentStatus(row({ pausedBy: 'files_mismatch', health: 'files_mismatch', finished: true }), '—').lead === 'Done · Needs your choice');
  check('card: user pause over a files_changed tag has no button', model.torrentCardAction(row({ pausedBy: 'user' })) === null);
  check('card: a plain user pause still resumes', model.torrentCardAction(row({ pausedBy: 'user', health: null }))?.kind === 'resume');
  check('swipe: no right swipe for a held torrent', swipePlan({ action: model.torrentCardAction(row({ pausedBy: 'user' })), busy: false, selectionMode: false, enabled: true }).right === null);
  check('isHeldByFiles', model.isHeldByFiles(row()) && model.isHeldByFiles({ pausedBy: 'files_missing' }) && model.isHeldByFiles({ health: 'files_foreign' }) && !model.isHeldByFiles({ pausedBy: 'user', health: 'storage_full' }) && !model.isHeldByFiles({}));

  const list = [row({ id: 'h1' }), row({ id: 'h2', pausedBy: 'user' }), row({ id: 'u', pausedBy: 'user', health: null }), row({ id: 'n', pausedBy: null, health: null }), row({ id: 'w', pausedBy: 'wifi_only', health: null }), row({ id: 'd', state: 'DOWNLOADING', pausedBy: null, health: null }), row({ id: 'p', pausedBy: 'user', health: null })];
  check('Resume all and bulk Resume skip held torrents', rules.resumableIds(list, (id) => id === 'p').join() === 'u,n', rules.resumableIds(list).join());

  console.log('[the refused resume]');
  const refused = { ok: false, code: 'UNSUPPORTED', debugMessage: 'Files were changed after downloading. Recheck them first.' };
  let n = rules.resumeFailureNotice(refused, row(), 'Season');
  check('held + UNSUPPORTED: the engine message and an Open action', n.message === refused.debugMessage && n.openTorrent && rules.OPEN_TORRENT_LABEL === 'Open', JSON.stringify(n));
  n = rules.resumeFailureNotice({ ...refused, debugMessage: 'Some files are missing. Choose what to do with them first.', code: 'FILES_MISSING' }, row({ pausedBy: 'files_missing', health: 'files_missing' }), 'Season');
  check('held by files_missing: the engine message and Open', /missing/.test(n.message) && n.openTorrent);
  n = rules.resumeFailureNotice(refused, row({ pausedBy: 'user', health: null }), 'Season');
  check('UNSUPPORTED without a file hold keeps the generic text', n.message === "Couldn't resume Season. Try again." && !n.openTorrent, JSON.stringify(n));
  n = rules.resumeFailureNotice({ ok: false, code: 'FILES_MISSING', debugMessage: 'Some files are missing. Choose what to do with them first.' }, row({ pausedBy: 'user', health: null }), 'Season');
  check('FILES_MISSING before the row shows the tag: the engine message and Open', /missing/.test(n.message) && n.openTorrent, JSON.stringify(n));
  n = rules.resumeFailureNotice({ ok: false, code: 'INTERNAL', debugMessage: 'boom' }, row(), 'Season');
  check('another failure keeps the generic text', n.message === "Couldn't resume Season. Try again." && !n.openTorrent);
  n = rules.resumeFailureNotice(refused, undefined, 'Season');
  check('an unknown torrent keeps the generic text', !n.openTorrent);

  console.log('[which failed resume opens the choice dialog]');
  check('FILES_MISSING invites the choice', rules.resumeFailedOnFiles({ ok: false, code: 'FILES_MISSING' }, row({ pausedBy: 'user', health: null })));
  check('UNSUPPORTED on a files_foreign hold invites it', rules.resumeFailedOnFiles({ ok: false, code: 'UNSUPPORTED' }, row({ pausedBy: 'files_foreign', health: 'files_foreign' })));
  check('UNSUPPORTED on a files_changed hold does not', !rules.resumeFailedOnFiles({ ok: false, code: 'UNSUPPORTED' }, row()));
  check('an unrelated failure does not', !rules.resumeFailedOnFiles({ ok: false, code: 'INTERNAL' }, row({ pausedBy: 'files_missing', health: 'files_missing' })) && !rules.resumeFailedOnFiles({ ok: false, code: 'NETWORK' }, undefined));
  check('a resume that worked does not', !rules.resumeFailedOnFiles({ ok: true, code: 'FILES_MISSING' }, undefined));
  const page = read('app/torrent/[id].tsx');
  check('the page marks the Resume only through the files-hold callback', /resumeTorrent\(id, \(\) => \{\s*resumeTriedAt\.current = Date\.now\(\);/.test(page) && !/if \(!ok && !btnRunning\) resumeTriedAt/.test(page));

  console.log('[wiring]');
  const ctx = read('context/EngineContext.tsx');
  check('resume toast reads resumeFailureNotice and opens the torrent page', /resumeFailureNotice\(/.test(ctx) && /actionLabel: OPEN_TORRENT_LABEL/.test(ctx) && /pathname: '\/torrent\/\[id\]'/.test(ctx));
  check('resumeAll uses resumableIds', /resumableIds\(liveRef\.current\.torrents/.test(ctx));
  check('selection mode skips held torrents', /isHeldByFiles\(t\)/.test(read('app/(tabs)/index.tsx')) && /skipTorrent/.test(read('app/(tabs)/index.tsx')));
  const more = read('components/detail/TorrentMoreSheet.tsx');
  check('the ⋮ menu has no Resume row (the header button does it)', !/Resume|onTogglePause/.test(more));
  check('the detail page hides the header Resume when held', /MOVING' \|\| heldByFiles \? null/.test(read('app/torrent/[id].tsx')));
  const kt = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt');
  const ra = kt.slice(kt.indexOf('fun resumeAll('), kt.indexOf('fun resumeAll(') + 4000);
  check('Kotlin resumeAll (app and notification) skips file-health holds', /heldByFiles/.test(ra) && /files_changed/.test(ra) && /files_missing/.test(ra) && /files_foreign/.test(ra) && /files_mismatch/.test(ra) && /!heldByFiles/.test(ra));
  // Resume all on the notification starts only what Pause all stopped: a download paused by hand stays paused.
  const pa = kt.slice(kt.indexOf('fun pauseAll()'), kt.indexOf('fun pauseAll()') + 2400);
  const rn = kt.slice(kt.indexOf('fun resumeAllFromNotification()'), kt.indexOf('fun resumeAllFromNotification()') + 500);
  check('Pause all saves what it stopped; the notification\'s Resume all starts only that', /savePausedByAll\(pausedByAll\(\) \+ stopped\)/.test(pa) && /resumeAll\(onlyPausedByAll = true\)/.test(rn) && /!in only\)+ continue/.test(ra) && /savePausedByAll\(emptySet\(\)\)/.test(ra));
  check('a resume by hand takes the download out of Pause all\'s set, but only when the resume worked', /fun resumeTorrent\(id: String\)[\s\S]{0,200}if \(isOk\(it\)\) forgetPausedByAll/.test(kt) && /fun resumeDownload\(id: String\)[\s\S]{0,260}if \(isOk\(it\)\) forgetPausedByAll/.test(kt) && /fun resumeExempt\(key: String[\s\S]{0,200}if \(isOk\(res\)\) \{\s*forgetPausedByAll\(key\)/.test(kt));
  // Files deleted while Maglev stays on screen (split screen, a file manager on top) show up within a minute.
  const fg = kt.slice(kt.indexOf('fun onForeground()'), kt.indexOf('fun onForeground()') + 900);
  const bg = kt.slice(kt.indexOf('fun onBackground()'), kt.indexOf('fun onBackground()') + 200);
  const loop = kt.slice(kt.indexOf('private fun startForegroundScans()'), kt.indexOf('private fun startForegroundScans()') + 700);
  check('a 45 s scan runs while the app is on screen', /FOREGROUND_SCAN_MS = 45_000L/.test(kt) && /startForegroundScans\(\)/.test(fg));
  check('the scan stops when the app leaves the screen', /stopForegroundScans\(\)/.test(bg) && /foregroundScanJob\?\.cancel\(\)/.test(kt));
  check('one loop at a time, scans in sequence, only with the engine up', /foregroundScanJob\?\.isActive == true\) return/.test(loop) && /delay\(FOREGROUND_SCAN_MS\)/.test(loop) && /if \(!appInForeground\) break/.test(loop) && /if \(!initialized \|\| scansInFlight\.get\(\) > 0 \|\| resolvesInFlight\.get\(\) > 0\) continue/.test(loop));
  // A scan is a long run of blocking disk checks: it must not run on the control thread that user actions queue on.
  check('the on-screen scans run on the IO pool, not the control thread', /foregroundScanJob = ioScope\.launch/.test(loop) && /ioScope\.launch \{ scanFileHealth\(\) \}/.test(kt));
  const heldRule = kt.slice(kt.indexOf('private fun heldByRule('), kt.indexOf('private fun heldByRule(') + 400);
  check('Pause all leaves a torrent held for a folder choice alone', /files_foreign/.test(heldRule));
  check('Rust pause keeps a held torrent\'s files_foreign tag', /let held = m\.health\.as_deref\(\) == Some\(HEALTH_FILES_FOREIGN\) && m\.pending\.is_some\(\);\s*if !held \{\s*m\.paused_by = Some\(PAUSED_BY_USER/.test(readRustModule('native/maglev-core/src/engine.rs')));

  console.log('[Rust source]');
  const fh = read('native/maglev-core/src/file_health.rs');
  const eng = readRustModule('native/maglev-core/src/engine.rs');
  check('classify_file compares size only', /Some\(s\) if finished && s\.size != now\.size => FileState::Changed/.test(fh));
  check('judge_files refreshes the snapshot mtimes', /refresh_mtimes\(&probes, stats\.finished, snap\)/.test(eng));
  check('recheck_async settles before the planner: waits for the check, snapshots, clears', /settle_after_check\(id, hash\)/.test(eng) && /wait_until_initialized/.test(eng) && /settle_recheck\(m, finished\)/.test(eng));
  check('Rust unit tests for the changed-file check exist', /fn mtime_only_change_is_not_changed_and_refreshes_the_snapshot/.test(fh) && /fn size_change_is_changed_and_is_not_refreshed/.test(fh) && /fn missing_file_is_missing_not_refreshed/.test(fh) && /fn recheck_with_good_pieces_clears_the_tag_and_asks_for_a_snapshot/.test(fh));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
  console.log('all passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
