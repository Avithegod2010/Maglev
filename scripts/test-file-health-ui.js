#!/usr/bin/env node
// File health banner machine, banner copy, magnet trackers, pending need and one-tap decision.
// One assertion per row of the transition table, on {kind, effects}.
// Needs Node 22.18+ (runs the TypeScript sources directly via type stripping).
process.removeAllListeners('warning');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  const m = await import('../components/detail/fileHealthMachine.ts');
  const { buildMagnet } = await import('../components/detail/magnet.ts');
  const adm = await import('../utils/admission.ts');

  const step = (state, event) => {
    const r = m.fileHealthStep(state, event);
    return { kind: r.state.kind, effects: r.effects, state: r.state };
  };
  const row = (name, state, event, kind, effects) => {
    const r = step(state, event);
    check(name, r.kind === kind && JSON.stringify(r.effects) === JSON.stringify(effects), JSON.stringify({ kind: r.kind, effects: r.effects }));
  };

  const idle = m.FILE_HEALTH_INITIAL;
  const missing = { kind: 'missing', indices: [2, 5] };
  const changed = { kind: 'changed', indices: [] };
  const picking = { kind: 'picking', indices: [2, 5], back: 'missing', action: 'folder' };
  const working = { kind: 'working', indices: [2, 5], back: 'missing', action: 'stop' };
  const workingChanged = { kind: 'working', indices: [], back: 'changed', action: 'recheck' };

  // SYNC
  row('idle + files_missing with files shows the banner', idle, { type: 'SYNC', health: 'files_missing', missing: [2, 5] }, 'missing', []);
  row('idle + files_missing with no file list yet stays idle', idle, { type: 'SYNC', health: 'files_missing', missing: [] }, 'idle', []);
  row('idle + files_changed shows the banner', idle, { type: 'SYNC', health: 'files_changed', missing: [] }, 'changed', []);
  row('missing + health cleared returns to idle', missing, { type: 'SYNC', health: null, missing: [] }, 'idle', []);
  row('changed + health cleared returns to idle', changed, { type: 'SYNC', health: null, missing: [] }, 'idle', []);
  row('missing + SYNC with more files updates the count', missing, { type: 'SYNC', health: 'files_missing', missing: [2, 5, 7] }, 'missing', []);
  check('missing + SYNC keeps the indices from the engine', step(missing, { type: 'SYNC', health: 'files_missing', missing: [2, 5, 7] }).state.indices.length === 3);
  row('working ignores SYNC', working, { type: 'SYNC', health: null, missing: [] }, 'working', []);
  row('picking ignores SYNC', picking, { type: 'SYNC', health: null, missing: [] }, 'picking', []);
  row('kept stays kept on files_changed', { kind: 'kept', indices: [] }, { type: 'SYNC', health: 'files_changed', missing: [] }, 'kept', []);
  row('kept + health cleared returns to idle', { kind: 'kept', indices: [] }, { type: 'SYNC', health: null, missing: [] }, 'idle', []);

  // Missing
  row('missing + STOP calls resolve stop with the indices', missing, { type: 'STOP' }, 'working', [
    { type: 'call', action: 'stop', indices: [2, 5], dir: '' },
  ]);
  row('missing + AGAIN calls resolve again with the indices', missing, { type: 'AGAIN' }, 'working', [
    { type: 'call', action: 'again', indices: [2, 5], dir: '' },
  ]);
  row('missing + PICK_FOLDER opens the picker', missing, { type: 'PICK_FOLDER' }, 'picking', [{ type: 'pickFolder' }]);
  row('missing + RECHECK is ignored', missing, { type: 'RECHECK' }, 'missing', []);

  // Picking
  row('picking + FOLDER_PICKED calls resolve folder with the path', picking, { type: 'FOLDER_PICKED', dir: '/storage/x' }, 'working', [
    { type: 'call', action: 'folder', indices: [2, 5], dir: '/storage/x' },
  ]);
  row('picking + FOLDER_CANCELLED returns to missing', picking, { type: 'FOLDER_CANCELLED' }, 'missing', []);
  row('picking + PICK_FAILED returns to missing with a message', picking, { type: 'PICK_FAILED' }, 'missing', [{ type: 'haptic', style: 'warning' }]);
  check('picking + PICK_FAILED stores the copy', step(picking, { type: 'PICK_FAILED' }).state.error === "Couldn't open the folder picker. Try again.");

  // Changed
  row('changed + RECHECK calls resolve recheck', changed, { type: 'RECHECK' }, 'working', [
    { type: 'call', action: 'recheck', indices: [], dir: '' },
  ]);
  row('changed + STOP_SHARING keeps it paused and hides the banner', changed, { type: 'STOP_SHARING' }, 'kept', []);
  row('changed + STOP is ignored', changed, { type: 'STOP' }, 'changed', []);

  // Working
  row('working + RESULT_OK clears to idle', working, { type: 'RESULT_OK' }, 'idle', [{ type: 'haptic', style: 'success' }]);
  row('working + RESULT_ERR returns to missing', working, { type: 'RESULT_ERR', code: 'FILES_MISSING', message: "Those files aren't in that folder." }, 'missing', [
    { type: 'haptic', style: 'warning' },
  ]);
  check(
    'working + RESULT_ERR FILES_MISSING keeps the native copy',
    step(working, { type: 'RESULT_ERR', code: 'FILES_MISSING', message: "Those files aren't in that folder." }).state.error === "Those files aren't in that folder.",
  );
  check('working + RESULT_ERR keeps the indices', step(working, { type: 'RESULT_ERR', code: 'X', message: 'm' }).state.indices.length === 2);
  row('working on changed + RESULT_ERR returns to changed', workingChanged, { type: 'RESULT_ERR', code: 'INVALID_STATE', message: '' }, 'changed', [
    { type: 'haptic', style: 'warning' },
  ]);
  check('INVALID_STATE copy', m.resolveErrorCopy('INVALID_STATE', '') === 'Wait until the move or check finishes.');
  row('working + STOP is ignored', working, { type: 'STOP' }, 'working', []);
  row('a failed missing state can retry', { kind: 'missing', indices: [2], error: 'x' }, { type: 'AGAIN' }, 'working', [
    { type: 'call', action: 'again', indices: [2], dir: '' },
  ]);

  // Banner copy
  const b2 = m.fileHealthBanner(missing);
  check('missing banner title (n files)', b2 && b2.title === '2 files were deleted outside Maglev.', b2 && b2.title);
  check('missing banner title (1 file)', m.fileHealthBanner({ kind: 'missing', indices: [1] }).title === '1 file was deleted outside Maglev.');
  check(
    'missing banner buttons',
    JSON.stringify(b2.buttons.map((b) => b.label)) === JSON.stringify(['Stop downloading them', 'Use same folder', 'Pick a folder']),
  );
  const bc = m.fileHealthBanner(changed);
  check('changed banner title', bc.title === 'Files were changed after downloading. Recheck before sharing them?');
  check('changed banner buttons', JSON.stringify(bc.buttons.map((b) => b.label)) === JSON.stringify(['Recheck', 'Stop sharing']));
  check('banner stays while working', m.fileHealthBanner(working) !== null && m.fileHealthBanner(workingChanged) !== null);
  check('no banner when idle or kept', m.fileHealthBanner(idle) === null && m.fileHealthBanner({ kind: 'kept', indices: [] }) === null);

  const full = m.healthBannerFor('storage_full');
  check('storage_full copy and actions', full.title === 'Storage full.' && full.buttons.map((b) => b.label).join('|') === 'Free up space|Move');
  const gone = m.healthBannerFor('storage_unavailable');
  check('storage_unavailable copy and actions', gone.title === "The SD card isn't there." && gone.buttons.map((b) => b.label).join('|') === 'Move');
  const np = m.healthBannerFor('no_peers');
  check('no_peers copy and actions', np.title === 'No one is sharing this yet' && np.buttons.map((b) => b.label).join('|') === 'Keep trying|Remove');
  check('no banner for the file tags or null here', m.healthBannerFor('files_missing') === null && m.healthBannerFor(null) === null);

  // Needs your choice for an earlier install's files: Pick a folder only. Android refuses this install's writes to
  // those files, so there is no Use same folder, and nothing in the machine leads to it.
  const foreign = { kind: 'foreign', indices: [] };
  row('idle + files_foreign needs a choice', idle, { type: 'SYNC', health: 'files_foreign', missing: [] }, 'foreign', []);
  row('foreign + Pick a folder opens the picker', foreign, { type: 'PICK_FOLDER' }, 'picking', [{ type: 'pickFolder' }]);
  row('foreign + AGAIN does nothing', foreign, { type: 'AGAIN' }, 'foreign', []);
  row('foreign + STOP does nothing', foreign, { type: 'STOP' }, 'foreign', []);
  const fPick = { kind: 'picking', indices: [], back: 'foreign', action: 'folder' };
  row('foreign picker backed out: the choice is back', fPick, { type: 'FOLDER_CANCELLED' }, 'foreign', []);
  row('foreign picker answered: resolve at that folder', fPick, { type: 'FOLDER_PICKED', dir: 'content://x' }, 'working', [
    { type: 'call', action: 'folder', indices: [], dir: 'content://x' },
  ]);
  const fRefused = step({ kind: 'working', indices: [], back: 'foreign', action: 'folder' }, { type: 'RESULT_ERR', code: 'PERMISSION', message: '' });
  check('a refused folder brings the foreign choice back with a reason', fRefused.kind === 'foreign' && /Pick another one/.test(fRefused.state.error), JSON.stringify(fRefused.state));
  const fb = m.fileHealthBanner(foreign);
  check('foreign banner: title and Pick a folder only', fb.title === 'Files from an earlier install are in this folder.' && fb.buttons.map((b) => b.label).join('|') === 'Pick a folder', JSON.stringify(fb));
  const fd = m.folderChoiceDialog(foreign);
  check('foreign dialog: Pick a folder only, never Use same folder', fd.buttons.map((b) => b.label).join('|') === 'Pick a folder', JSON.stringify(fd.buttons));
  check('foreign dialog says why in plain words', fd.body.startsWith(m.FOREIGN_REASON) && /Android doesn't let this install/.test(m.FOREIGN_REASON), fd.body);
  check('foreign dialog says not to pick the folder with the old files', /Pick a different folder, not the one that holds the old files/.test(fd.body), fd.body);
  check('a second folder answer says the torrent already has one', m.resolveErrorCopy('INVALID_STATE', m.ALREADY_HAS_FOLDER) === 'This torrent already has a folder.' && m.resolveErrorCopy('INVALID_STATE', 'busy') === 'Wait until the move or check finishes.');
  const md = m.folderChoiceDialog(missing);
  check('missing dialog keeps Use same folder and Pick a folder', md.buttons.map((b) => b.label).join('|') === 'Use same folder|Pick a folder', JSON.stringify(md.buttons));
  const lb = m.fileHealthBanner(foreign, 'longer');
  check('longer-file hold: its own title, Pick a folder only', lb.title === 'A file with the same name is already here and is bigger than this one.' && lb.buttons.map((b) => b.label).join('|') === 'Pick a folder', JSON.stringify(lb));
  check('longer-file hold keeps its title while the picker is open', m.fileHealthBanner(fPick, 'longer').title === lb.title);
  const ld = m.folderChoiceDialog(foreign, 'longer');
  check('longer-file dialog says the file is kept and to pick another folder, never Use same folder', ld.title === lb.title && /left it alone/.test(ld.body) && /Pick a different folder/.test(ld.body) && ld.buttons.map((b) => b.label).join('|') === 'Pick a folder', JSON.stringify(ld));
  check('no hold reason: the earlier-install copy', m.fileHealthBanner(foreign, null).title === 'Files from an earlier install are in this folder.');
  check('no dialog while a picker or a call owns the screen', m.folderChoiceDialog(fPick) === null && m.folderChoiceDialog(working) === null);
  check('the machine has no Use same folder event for foreign files', !/USE_SAME|sameFailed/.test(require('fs').readFileSync(require('path').join(__dirname, '../components/detail/fileHealthMachine.ts'), 'utf8')));
  const page = require('fs').readFileSync(require('path').join(__dirname, '../app/torrent/[id].tsx'), 'utf8');
  check('the page shows the sheet for files that differ or are another app\'s, and the dialog for the rest', /existingSheet/.test(page) && /differSheet\(mismatchNames, 4, snap\.keptAside \?\? \[\]\)/.test(page) && /filesHereSheet\(snap\.existing\)/.test(page) && /const choice = choiceOpen && !existingSheet/.test(page));
  check('a torrent mid-add opens the sheet its check raises', /checkInvite/.test(page) && /checkingFiles/.test(page));
  check('Pick a folder opens the picker at the torrent folder', /\.pickFolder\(detail\?\.snapshot\.outputFolder \?\? null\)/.test(page));

  // Files that were there before the add and match nothing (the check has ended, nothing was written).
  const mismatch = { kind: 'mismatch', indices: [] };
  row('idle + files_mismatch needs a choice', idle, { type: 'SYNC', health: 'files_mismatch', missing: [] }, 'mismatch', []);
  row('mismatch + Skip them calls skip_mismatch', mismatch, { type: 'SKIP_MISMATCH' }, 'working', [{ type: 'call', action: 'skip_mismatch', indices: [], dir: '' }]);
  row('mismatch + Replace calls replace_mismatch', mismatch, { type: 'REPLACE_MISMATCH' }, 'working', [{ type: 'call', action: 'replace_mismatch', indices: [], dir: '' }]);
  row('mismatch + New folder opens the picker', mismatch, { type: 'PICK_FOLDER' }, 'picking', [{ type: 'pickFolder' }]);
  row('mismatch + AGAIN does nothing', mismatch, { type: 'AGAIN' }, 'mismatch', []);
  const mPick = { kind: 'picking', indices: [], back: 'mismatch', action: 'folder' };
  row('mismatch picker backed out: the question is back', mPick, { type: 'FOLDER_CANCELLED' }, 'mismatch', []);
  row('mismatch tag cleared: back to idle', mismatch, { type: 'SYNC', health: null, missing: [] }, 'idle', []);
  const mErr = step({ kind: 'working', indices: [], back: 'mismatch', action: 'skip_mismatch' }, { type: 'RESULT_ERR', code: 'INVALID_STATE', message: '' });
  check('a failed answer brings the mismatch question back', mErr.kind === 'mismatch', JSON.stringify(mErr.state));
  const mb = m.fileHealthBanner(mismatch, null, 2);
  check('mismatch banner: count and the three answers, Skip them first', mb.title === '2 files are different' && mb.buttons.map((b) => b.label).join('|') === 'Skip them|Replace|New folder' && mb.buttons[0].variant === 'primary', JSON.stringify(mb));
  check('mismatch banner stays while the picker is open', m.fileHealthBanner(mPick, null, 2) !== null);

  // The "files already here" sheets and the checking page (components/detail/existingFiles.ts).
  const ex = await import('../components/detail/existingFiles.ts');
  const labelsOf = (s) => s.buttons.map((b) => b.label).join('|');
  const GBn = 1024 ** 3;
  const here = ex.filesHereSheet({ files: 5, bytes: 4.2 * GBn, ofBytes: 21.4 * GBn }, true);
  check('sheet 1: title, size line, Continue first', here.title === '5 files already here' && here.line.text === '4.2 GB of 21.4 GB' && labelsOf(here) === 'Continue|New folder|Not now' && here.buttons[0].variant === 'primary', JSON.stringify(here));
  check('sheet 1 says Android will ask for the folder, and that differing files are never changed unasked', /Android will ask you to open this folder/.test(here.details) && /never changed without asking/.test(here.details));
  check('sheet 1 has no jargon', !/provider|hash|piece|SAF/i.test(JSON.stringify(here)));
  check('sheet 1: one file is singular', ex.filesHereSheet({ files: 1, bytes: 1, ofBytes: 2 }, true).title === '1 file already here');
  const noTake = ex.filesHereSheet({ files: 5, bytes: 4.2 * GBn, ofBytes: 21.4 * GBn });
  check('Continue is offered: another app\'s files can be taken over', ex.TAKE_OVER_READY === true && labelsOf(noTake) === 'Continue|New folder|Not now', JSON.stringify(noTake));
  const noAccess = ex.filesHereSheet({ files: 5, bytes: 4.2 * GBn, ofBytes: 21.4 * GBn }, false);
  check('without a way to take them over, no Continue button leads nowhere', labelsOf(noAccess) === 'New folder|Not now' && /can't open them/.test(noAccess.details), JSON.stringify(noAccess));
  // Continue on the torrent page: the picker until a folder that holds the torrent's is allowed, Cancel while it copies,
  // and the "can't use" sheet when the copy stopped.
  check('Continue runs the take-over, opening the picker where the engine says', /id === 'continue'\) void continueTakeOver\(\)/.test(page) && /takeOverFiles\(id, null\)/.test(page) && /pickFolder\(res\.pickAt/.test(page) && /takeOverFiles\(id, picked\.uri\)/.test(page));
  check('a stopped take-over shows the "can\'t use" sheet with its reason', /takeFailed\s*\n?\s*\? cantUseSheet\(/.test(page));
  const fileSheet = require('fs').readFileSync(require('path').join(__dirname, '../components/detail/ExistingFilesSheet.tsx'), 'utf8');
  check('another app\'s shorter file: Continue takes it over through the allowed folder', /e\.own \? answer\('continue'\) : continueOther\(\)/.test(fileSheet) && /takeOverDownload\(d\.id, d\.folder, picked\.uri\)/.test(fileSheet));
  check('the checking list offers Cancel only while files are taken over', /onCancel=\{snap\.takingOver \? cancelTakeOver : undefined\}/.test(page));
  check('no sheet and no folder question cover the checking list while files are taken over', /const existingSheet = !choiceOpen \|\| snap\.takingOver/.test(page) && /const choice = choiceOpen && !existingSheet && !snap\.takingOver \?/.test(page));
  const differ = ex.differSheet(['S01E03.mkv', 'S01E03.srt']);
  check('sheet 4: names with a cross, Skip them primary, Replace danger, New folder', differ.title === '2 files are different' && differ.rows.length === 2 && differ.rows.every((r) => r.state === 'different') && labelsOf(differ) === 'Skip them|Replace|New folder' && differ.buttons[1].variant === 'danger', JSON.stringify(differ));
  const many = ex.differSheet(['a', 'b', 'c', 'd', 'e', 'f']);
  check('sheet 4 lists four names and counts the rest', many.rows.length === 5 && many.rows[4].label === 'and 2 more' && many.title === '6 files are different', JSON.stringify(many.rows));
  check('sheet 4: one file is singular', ex.differSheet(['a']).title === '1 file is different');
  check('sheet 4 has no line unless a copy was put aside', ex.differSheet(['a']).line === undefined);
  const aside = ex.differSheet(['A.mkv'], 4, ['A (1).mkv']);
  check('sheet 4 says where Maglev\'s copy went when a file came back at its name', aside.line.icon === 'info' && aside.line.text === "Maglev's copy is saved as A (1).mkv", JSON.stringify(aside.line));
  const cant = ex.cantUseSheet({ kind: 'space', moreBytes: 3.1 * GBn });
  check('sheet 5: one reason, New folder first', cant.title === "Can't use these files" && cant.line.text === 'Not enough space · 3.1 GB more' && labelsOf(cant) === 'New folder|Not now', JSON.stringify(cant));
  check('sheet 5 other reasons', ex.cantUseSheet({ kind: 'access' }).line.text === 'No access to this folder' && ex.cantUseSheet({ kind: 'removed' }).line.text === 'Storage was removed');
  const dl = (existing, name = 'report.pdf') => ({ id: 'd1', name, folder: '/x', existing });
  const fdone = ex.downloadSheet(dl({ kind: 'finished', own: false, checked: true, size: 12.4 * 1024 ** 2 }));
  check('sheet 6A: Keep file first when checked', fdone.title === 'Already downloaded' && fdone.line.icon === 'check' && labelsOf(fdone) === 'Keep file|Download again|Not now' && /samples of it match/.test(fdone.details), JSON.stringify(fdone));
  const fdone2 = ex.downloadSheet(dl({ kind: 'finished', own: false, checked: false, size: 5 }));
  check('sheet 7B: an unchecked file leads with Download again', fdone2.title === 'Same name already here' && fdone2.line.icon === 'info' && labelsOf(fdone2) === 'Download again|Keep file|Not now' && /can't check it/.test(fdone2.details), JSON.stringify(fdone2));
  const fpart = ex.downloadSheet(dl({ kind: 'part', own: true, tracks: [{ role: 'file', done: 40, total: 100 }] }));
  check('sheet 6B: one bar, Continue first', fpart.title === 'Part already here' && fpart.rows[0].percent === 40 && fpart.rows[0].state === 'bar' && labelsOf(fpart) === 'Continue|Start over|Not now', JSON.stringify(fpart));
  const vparts = ex.downloadSheet(dl({ kind: 'part', own: true, tracks: [{ role: 'video', done: 100, total: 100 }, { role: 'audio', done: 40, total: 100 }] }));
  check('sheet 7A: picture done, sound with a bar', vparts.rows[0].label === 'Picture' && vparts.rows[0].state === 'done' && vparts.rows[1].label === 'Sound' && vparts.rows[1].percent === 40);
  const vown = ex.downloadSheet(dl({ kind: 'finished', own: true, checked: true, height: 1080, durationSecs: 596, size: 1024 }, 'v.mp4'));
  check('a checked video reads "v.mp4 · 1080p · 1.0 KB"', /^v\.mp4 · 1080p/.test(vown.line.text) && /Same length and picture size/.test(vown.details));
  check('no sheet for a download with nothing there', ex.downloadSheet({ id: 'd', name: 'a', folder: '/x' }) === null);
  const allSheets = JSON.stringify([here, noTake, differ, cant, fdone, fdone2, fpart, vparts, vown]);
  check('no sheet says provider, hash, piece or SAF', !/provider|\bhash|piece|\bSAF\b/i.test(allSheets));

  const tfiles = [
    { index: 0, path: 'S/E01.mkv', length: 100 },
    { index: 1, path: 'S/E02.mkv', length: 100 },
    { index: 2, path: 'S/E03.mkv', length: 100 },
    { index: 3, path: 'S/E04.mkv', length: 100 },
    { index: 4, path: 'S/E05.mkv', length: 100 },
  ];
  const pg = ex.checkingPage(tfiles, [0, 1, 2], 150, 500);
  check('checking page: passed, in progress, waiting', JSON.stringify(pg.rows.map((r) => r.state)) === '["ready","checking","waiting"]' && pg.rows[1].fraction === 0.5 && pg.notHere === 2, JSON.stringify(pg));
  check('checking page bar text', pg.bar.text === '150 B of 500 B checked' && pg.bar.fraction === 0.3, pg.bar.text);
  check('checking page names are the last path part', pg.rows[0].name === 'E01.mkv');
  const pg2 = ex.checkingPage(tfiles, [0, 1], 500, 500, [1]);
  check('checking page: a file with a different verdict shows a cross', pg2.rows[1].state === 'different' && pg2.rows[0].state === 'ready');

  // State labels
  const labels = {
    files_missing: 'Needs your choice',
    files_foreign: 'Needs your choice',
    files_mismatch: 'Needs your choice',
    files_changed: 'Files changed',
    storage_full: 'Storage full',
    storage_unavailable: 'SD card removed',
    no_peers: 'No one sharing',
  };
  for (const [tag, label] of Object.entries(labels)) check(`label for ${tag}`, m.healthLabel(tag) === label, m.healthLabel(tag));
  check('no label for other tags', m.healthLabel('user') === undefined && m.healthLabel(null) === undefined);

  // Elapsed time and the "Looking for peers" line while a magnet resolves
  check('elapsed seconds', m.formatElapsed(45) === '45s');
  check('elapsed minutes', m.formatElapsed(185) === '3m 05s', m.formatElapsed(185));
  check('elapsed hours', m.formatElapsed(3720) === '1h 02m', m.formatElapsed(3720));
  check('resolving line', m.resolvingLine(7, 12) === 'Looking for peers · 7 found · 12s');

  check('stuck magnet: line and banner after two minutes', m.resolvingLine(null, 130).startsWith('No one has sent the file list') && m.stuckMagnetBanner({ secs: 119 }) === null && m.stuckMagnetBanner({ secs: 120, pageUrl: 'https://a.test/p', torrentUrl: 'https://a.test/t.torrent' }).buttons.map((b) => b.id).join() === 'tryTorrent,openPage' && m.stuckMagnetBanner({ secs: 200 }).buttons.length === 0);

  // Magnet
  const mag = buildMagnet('abc', 'My File', ['udp://t1.example:80/announce', 'http://t2.example/a?x=1&y=2', 'udp://t1.example:80/announce']);
  check('magnet has xt and dn', mag.startsWith('magnet:?xt=urn:btih:abc&dn=My%20File'), mag);
  check('magnet has one tr per distinct tracker, encoded', (mag.match(/&tr=/g) || []).length === 2 && mag.includes(`&tr=${encodeURIComponent('http://t2.example/a?x=1&y=2')}`), mag);
  check('magnet without trackers has no tr', !buildMagnet('abc', 'n').includes('tr='));

  // Pending need
  const GB = 1024 ** 3;
  check(
    'pendingNeed sums unfinished torrents',
    adm.pendingNeedOf([
      { finished: false, includedBytes: 10 * GB, downloadedBytes: 4 * GB },
      { finished: false, includedBytes: 2 * GB, downloadedBytes: 2 * GB },
      { finished: true, includedBytes: 50 * GB, downloadedBytes: 50 * GB },
      { finished: false, includedBytes: 1 * GB, downloadedBytes: 3 * GB },
    ], []) === 6 * GB,
  );
  check('pendingNeed counts a torrent with unknown included bytes as 0', adm.pendingNeedOf([{ finished: false, downloadedBytes: 5 }], []) === 0);
  check('one-tap Fits adds', adm.oneTapDecision('Fits') === 'add');
  check('one-tap Tight adds with a notice', adm.oneTapDecision('Tight') === 'addWithNotice');
  check('one-tap DoesntFit opens the file sheet', adm.oneTapDecision('DoesntFit') === 'openSheet');

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nfile-health-ui tests passed');
}
main();
