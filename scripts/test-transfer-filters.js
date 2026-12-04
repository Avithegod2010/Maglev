#!/usr/bin/env node
// Transfers filters: link downloads must show under the filter that matches their state, and be counted the same way.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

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
  const m = await import('../components/transfers/model.ts');
  const dl = (id, state) => ({ id, state });
  const t = (id, state, pausedBy = null) => ({ id, state, pausedBy });
  const downloads = [
    dl('a', 'resolving'),
    dl('b', 'queued'),
    dl('c', 'downloading'),
    dl('d', 'verifying'),
    dl('e', 'paused'),
    dl('f', 'finished'),
    dl('g', 'error'),
    dl('h', 'needs_link'),
  ];
  const ids = (f) => downloads.filter((x) => m.downloadMatchesFilter(x, f)).map((x) => x.id).join('');

  console.log('link downloads per filter');
  check('all shows every download', ids('all') === 'abcdefgh');
  check('downloading', ids('downloading') === 'abcd');
  check('paused', ids('paused') === 'e');
  check('done', ids('done') === 'f');
  check('errors includes needs_link', ids('errors') === 'gh');
  check('seeding has no downloads', ids('seeding') === '');
  check('every download is in exactly one non-all filter', downloads.every((x) => m.FILTERS.filter((f) => f.id !== 'all' && m.downloadMatchesFilter(x, f.id)).length === 1));

  console.log('counts');
  const torrents = [t('x', 'DOWNLOADING'), t('y', 'SEEDING'), t('z', 'COMPLETED')];
  const c = m.countByFilter(torrents, downloads);
  check('all adds both lists', c.all === 11);
  check('downloading adds links', c.downloading === 5);
  check('seeding counts torrents only', c.seeding === 1);
  check('paused', c.paused === 1);
  check('done includes the seeding torrent (0.14)', c.done === 3);
  check('errors', c.errors === 2);
  check('torrent-only call still works', m.countByFilter(torrents).all === 3 && m.countByFilter(torrents).done === 2);

  // ---- debrid jobs: one row per torrent, children folded in ----
  console.log('debrid rows');
  const job = (id, phase, extra = {}) => ({ id, service: 'torbox', name: `n-${id}`, phase, cloudProgress: null, noPeers: false, files: [], totalSize: null, error: null, retryAtMs: null, stillOnService: false, addedAt: 100, ...extra });
  const file = (key, size, o = {}) => ({ key, path: key, size, chosen: true, downloadId: null, ...o });
  const kid = (id, jobId, o = {}) => ({ id, debridJobId: jobId, state: 'downloading', downloaded: 0, size: 100, downBps: 0, pausedBy: null, ...o });
  const rows = (jobs, kids) => m.splitDebridChildren(jobs, kids).rows;
  const filterOf = (j, kids = []) => m.debridFilterOf({ job: j, children: kids });

  const split = m.splitDebridChildren([job('a', 'downloading'), job('b', 'cancelled')], [kid('c1', 'a'), kid('c2', 'b'), kid('c3', undefined)]);
  check('a job keeps its children out of the plain list', split.rows.length === 1 && split.rows[0].children.length === 1 && split.rows[0].children[0].id === 'c1');
  check('children of a cancelled or missing job are ordinary rows again', split.plain.map((x) => x.id).join() === 'c2,c3');

  const phases = { checking: 'downloading', adding: 'downloading', ask: 'paused', limit: 'errors', cloud: 'downloading', choose: 'paused', ready: 'downloading', sign_in: 'errors', failed: 'errors', done: 'done', downloading: 'downloading' };
  for (const [phase, chip] of Object.entries(phases)) check(`${phase} sits under ${chip}`, filterOf(job('x', phase)) === chip);
  check('downloading with every file paused sits under paused', filterOf(job('x', 'downloading'), [kid('a', 'x', { state: 'paused' })]) === 'paused');
  check('removing with every file in reads as done, else downloading', filterOf(job('x', 'removing'), [kid('a', 'x', { state: 'finished' })]) === 'done' && filterOf(job('x', 'removing'), [kid('a', 'x')]) === 'downloading');
  check('a debrid row never seeds', !m.debridMatchesFilter({ job: job('x', 'done'), children: [] }, 'seeding'));

  const dr = rows([job('p', 'downloading'), job('q', 'done'), job('r', 'failed')], [kid('k1', 'p'), kid('k2', 'p', { state: 'finished' })]);
  const cd = m.countByFilter(torrents, downloads, dr);
  check('every job counts once, its children not at all', cd.all === 11 + 3 && cd.downloading === 5 + 1 && cd.done === 3 + 1 && cd.errors === 2 + 1);
  check('finishedTransfers lists done jobs', m.finishedTransfers(torrents, downloads, dr).debrid.join() === 'q');

  const sortDesc = { key: 'recent', dir: 'desc' };
  const merged = m.mergeTransfers([], [], sortDesc, rows([job('p', 'cloud', { addedAt: 5 }), job('q', 'cloud', { addedAt: 9 })], []));
  check('keys are b:<jobId>, newest first', merged.map((i) => i.key).join() === 'b:q,b:p' && merged.every((i) => i.kind === 'debrid'));
  const bySize = m.mergeTransfers([], [], { key: 'size', dir: 'asc' }, rows([job('big', 'ready', { totalSize: 900, files: [file('f', 900)] }), job('small', 'ready', { totalSize: 10, files: [file('g', 10)] })], []));
  check('size sort reads the job', bySize.map((i) => i.row.job.id).join() === 'small,big');

  const total = m.debridTotals(job('t', 'downloading', { files: [file('a', 60), file('b', 40), file('c', 500, { chosen: false })] }), [kid('1', 't', { downloaded: 30, downBps: 10 }), kid('2', 't', { downloaded: 20, downBps: 10 })]);
  check('totals use the chosen files and sum the downloads', total.size === 100 && total.downloaded === 50 && total.downBps === 20 && total.eta === 2.5);

  const st = (j, kids = []) => m.debridStatus({ job: j, children: kids }, '3 min', {}, { nowMs: 0 });
  check('cloud says fetching with a percent and via', st(job('x', 'cloud', { cloudProgress: 0.42 })).text === 'TorBox is fetching it · 42% · via TorBox');
  check('cloud with no seeds says nobody shares it', st(job('x', 'cloud', { noPeers: true })).lead === "TorBox can't find anyone sharing this yet");
  check('a copy waiting for its owner to pick files says where to pick', st(job('x', 'cloud', { service: 'realdebrid', error: { code: 'DEBRID_CHOOSE_ON_SERVICE', message: '' } })).lead === 'Choose the files on Real-Debrid first');
  check('choose says Choose files', st(job('x', 'choose', { files: [file('a', 1), file('b', 1)] })).lead === 'Ready on TorBox · Choose files');
  check('a waiting job with no link yet says Getting a link', st(job('x', 'downloading')).lead === 'Getting a link from TorBox');
  check('a file waiting for a fresh link says so', st(job('x', 'downloading', { files: [file('a', 100)] }), [kid('1', 'x', { state: 'needs_link' })]).lead === 'Getting a fresh link from TorBox');
  const flowing = st(job('x', 'downloading', { files: [file('a', 100)] }), [kid('1', 'x', { downloaded: 25, downBps: 5e6 })]);
  check('downloading shows time left, percent and the speed', flowing.lead === '3 min left' && flowing.pct === '25%' && flowing.slot === 'speed' && /via TorBox/.test(flowing.amount));
  check('sign_in and limit read from the table', st(job('x', 'sign_in')).lead === 'Sign in to TorBox again' && st(job('x', 'limit')).lead === 'Your TorBox account is full');
  check('failed reads the error code', st(job('x', 'failed', { error: { code: 'DEBRID_PLAN', message: '' } })).lead === "Your TorBox plan doesn't allow this");
  check('a TorBox plan that apps cannot use has its own title, and the size cap its own', st(job('x', 'failed', { error: { code: 'DEBRID_PLAN_NO_APPS', message: '' } })).lead === "Your TorBox plan can't be used from apps" && st(job('x', 'failed', { error: { code: 'DEBRID_TOO_LARGE', message: '' } })).lead === 'Too big for your TorBox plan');
  check('a busy service says when it tries again', st(job('x', 'cloud', { error: { code: 'DEBRID_UNAVAILABLE', message: '' }, retryAtMs: 120_000 })).lead === "TorBox isn't answering. Trying again in 2 min.");
  check('done says Downloaded', st(job('x', 'done')).lead === 'Downloaded');
  check('the line never pulses or trails dots', ['checking', 'adding', 'cloud', 'ready', 'removing'].every((p) => !/…|\.\.\./.test(st(job('x', p)).text)));

  const acts = (j, kids = []) => m.debridActions({ job: j, children: kids }).map((a) => a.kind).join();
  check('ask offers fetch, maglev, remove', acts(job('x', 'ask')) === 'fetch,maglev,remove');
  check('limit offers try again and maglev', acts(job('x', 'limit')).startsWith('retry,maglev'));
  check('cloud offers maglev and remove', acts(job('x', 'cloud')) === 'maglev,remove');
  check('choose offers choose files and download all', acts(job('x', 'choose')).startsWith('chooseFiles,downloadAll'));
  check('downloading offers pause, then resume once every file is paused', acts(job('x', 'downloading'), [kid('1', 'x')]) === 'pause,remove' && acts(job('x', 'downloading'), [kid('1', 'x', { state: 'paused' })]) === 'resume,remove');
  check('sign_in offers sign in and maglev', acts(job('x', 'sign_in')).startsWith('signIn,maglev'));
  check('a gone torrent offers send again', acts(job('x', 'failed', { error: { code: 'DEBRID_GONE', message: '' } })) === 'resend,maglev,remove');
  check('both new plan errors still offer Download directly', ['DEBRID_PLAN_NO_APPS', 'DEBRID_TOO_LARGE'].every((c) => acts(job('x', 'failed', { error: { code: c, message: '' } })) === 'maglev,remove'));
  check('a bad magnet only offers remove', acts(job('x', 'failed', { error: { code: 'INVALID_SOURCE', message: '' } })) === 'remove');
  check('done offers open and share for one file, Open folder for several, then remove', acts(job('x', 'done'), [kid('1', 'x', { state: 'finished' })]) === 'open,share,remove' && acts(job('x', 'done'), [kid('1', 'x', { state: 'finished' }), kid('2', 'x', { state: 'finished' })]) === 'openFolder,remove');
  const btn = (j, kids = []) => m.debridRowButton({ job: j, children: kids })?.kind ?? null;
  check('a row button shows while working, when a choice is due, and when done; a stopped row has none', btn(job('x', 'downloading'), [kid('1', 'x')]) === 'pause' && btn(job('x', 'choose')) === 'chooseFiles' && btn(job('x', 'done'), [kid('1', 'x', { state: 'finished' })]) === 'open' && ['ask', 'limit', 'sign_in', 'failed', 'cloud', 'removing'].every((p) => btn(job('x', p)) === null));
  check('a finished torrent of many files offers Open folder', m.debridActions({ job: job('x', 'done'), children: [kid('1', 'x', { state: 'finished' }), kid('2', 'x', { state: 'finished' })] })[0].label === 'Open folder');
  check('every debrid status line starts with the cloud', ['checking', 'cloud', 'ask', 'done', 'failed'].every((p) => st(job('x', p)).cloud === true));
  check('an offline job reads Waiting for a connection', st(job('x', 'downloading', { files: [file('a', 100)] }), [kid('1', 'x', { state: 'paused', pausedBy: 'offline' })]).lead === 'Waiting for a connection');
  const dc = await import('../utils/debridCopy.ts');
  check('the Remove note says whether the service keeps its copy', dc.debridRemoveNote({ service: 'torbox', phase: 'cloud', addedByMaglev: false }) === 'It stays on TorBox, because it was there before you sent it.' && dc.debridRemoveNote({ service: 'torbox', phase: 'cloud', addedByMaglev: true }) === "It's also removed from TorBox." && dc.debridRemoveNote({ service: 'torbox', phase: 'cloud' }) === null);
  check('no debrid word says Maglev for the phone path', !/Download with Maglev|Use Maglev|This phone/.test(JSON.stringify([dc.debridErrorCopy('DEBRID_PLAN', 'torbox'), dc.debridActionLabel('maglev', 'torbox'), dc.debridDetailCopy.askBody('torbox')])));
  check('the 10 GB cap is named only for a Free plan', /10 GB/.test(dc.debridErrorCopy('DEBRID_TOO_LARGE', 'torbox', { freePlan: true }).body) && !/10 GB/.test(dc.debridErrorCopy('DEBRID_TOO_LARGE', 'torbox').body) && !/10 GB/.test(dc.debridErrorCopy('DEBRID_TOO_LARGE', 'torbox', { freePlan: false }).body));
  check('the no-apps body says what to do', /directly/.test(dc.debridErrorCopy('DEBRID_PLAN_NO_APPS', 'torbox').body) && /paid/.test(dc.debridErrorCopy('DEBRID_PLAN_NO_APPS', 'torbox').body));
  check('every debrid service is marked Experimental', ['torbox', 'alldebrid', 'realdebrid', 'offcloud'].every((s) => dc.isExperimentalService(s)));
  check('removing offers nothing', acts(job('x', 'removing')) === '');
  check('archives are named when a job holds them', m.debridArchiveLine(job('x', 'done', { files: [file('a.rar', 1), file('b.rar', 1), file('c.rar', 1)] })) === 'Saved as they came: 3 .rar files.');

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\ntransfer filter tests passed');
}
main();
