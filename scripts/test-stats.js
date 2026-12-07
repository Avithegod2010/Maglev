#!/usr/bin/env node
// Local stats: schema, store over node:sqlite, recorder, insights, prefs, backup section.
// Needs Node 22.18+ (runs the TypeScript source directly).
process.removeAllListeners('warning');
const { DatabaseSync } = require('node:sqlite');
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function fakeDb() {
  const d = new DatabaseSync(':memory:');
  // One connection stands in for the app's exclusive one: an overlapping tx fails here as it would there.
  const self = {
    exec: async (sql) => { d.exec(sql); },
    run: async (sql, p = []) => ({ changes: Number(d.prepare(sql).run(...p).changes) }),
    all: async (sql, p = []) => d.prepare(sql).all(...p).map((r) => ({ ...r })),
    raw: d,
    tx: async (fn) => {
      d.exec('BEGIN IMMEDIATE');
      try { const r = await fn(self); d.exec('COMMIT'); return r; } catch (e) { d.exec('ROLLBACK'); throw e; }
    },
  };
  return self;
}
const T0 = Date.UTC(2026, 10, 16, 12, 0, 0); // 2026-11-16 12:00 UTC
const S = (ms) => Math.floor(ms / 1000);
const DAYMS = 86400000;

async function main() {
  const Schema = await import('../utils/stats/schema.ts');
  const Store = await import('../utils/stats/store.ts');
  const Rec = await import('../utils/stats/recorder.ts');
  const Ins = await import('../utils/stats/insights.ts');
  const Prefs = await import('../utils/stats/prefs.ts');
  const Src = await import('../utils/stats/source.ts');
  const Bk = await import('../utils/stats/backup.ts');

  // ---- schema / migrations
  const db = fakeDb();
  await Schema.migrate(db);
  await Schema.migrate(db); // idempotent
  const ver = await db.all('PRAGMA user_version');
  check('migrate sets user_version', ver[0].user_version === Schema.STATS_VERSION);
  const tables = (await db.all("SELECT name FROM sqlite_master WHERE type='table'")).map((r) => r.name);
  check('three tables exist', ['stats', 'stats_daily', 'stats_monthly'].every((t) => tables.includes(t)));

  // ---- day bucketing
  check('dayKey UTC', Rec.dayKey(Date.UTC(2026, 0, 31, 23, 30), 0) === '2026-01-31');
  check('dayKey +120 rolls to next day', Rec.dayKey(Date.UTC(2026, 0, 31, 23, 30), 120) === '2026-02-01');
  check('dayKey -300 stays previous day', Rec.dayKey(Date.UTC(2026, 0, 1, 2, 0), -300) === '2025-12-31');

  // ---- store: idempotent finished record
  const store = Store.createStatsStore(db, () => ({ keepStats: true, mobileLimitMb: null }));
  const rec = { id: 'a', kind: 'torrent', name: 'A', size: 1000, category: 'movies', source: 'x1337', activeSecs: 10, sessionBytes: 1000, uploaded: 5, bytesWifi: 900, bytesMobile: 100, addedAt: S(T0) - 100, finishedAt: S(T0), retries: 0 };
  check('first record inserted', (await store.recordFinished(rec, 0)) === true);
  check('same id again is a no-op', (await store.recordFinished({ ...rec, name: 'changed' }, 0)) === false);
  const rows = await store.listRecords();
  check('one row, original kept', rows.length === 1 && rows[0].name === 'A');
  const daily1 = await store.listDaily();
  check('daily finished counted once', daily1.length === 1 && daily1[0].finished === 1 && daily1[0].day === '2026-11-16');
  await store.addDaily('2026-11-16', { downloaded: 10, uploaded: 1, wifi: 4, mobile: 6, finished: 0, failed: 1, cancelled: 0 });
  await store.addDaily('2026-11-16', { downloaded: 5, uploaded: 0, wifi: 5, mobile: 0, finished: 0, failed: 0, cancelled: 1 });
  const d2 = (await store.listDaily())[0];
  check('daily deltas add up', d2.downloaded === 15 && d2.mobile === 6 && d2.failed === 1 && d2.cancelled === 1 && d2.finished === 1);

  // ---- retention fold
  const old = { ...rec, id: 'old1', finishedAt: S(T0) - 800 * DAYMS / 1000, addedAt: S(T0) - 801 * DAYMS / 1000, sessionBytes: 500, size: 500, retries: 1, activeSecs: 20 };
  const old2 = { ...old, id: 'old2', retries: 0, finishedAt: old.finishedAt + 60 };
  await store.recordFinished(old, 0);
  await store.recordFinished(old2, 0);
  const folded = await store.foldOld(T0);
  check('fold moved two records', folded === 2);
  const left = await store.listRecords();
  check('only the recent record remains', left.length === 1 && left[0].id === 'a');
  const monthlyRows = await store.listMonthly();
  check('folded into one month', monthlyRows.length === 1 && monthlyRows[0].finished === 2 && monthlyRows[0].downloaded === 1000 && monthlyRows[0].retried === 1 && monthlyRows[0].activeSecs === 40);
  check('fold again does nothing', (await store.foldOld(T0)) === 0);
  const rows24 = await store.listRecords();
  check('record just inside 24 months stays', rows24.length === 1);

  // ---- reset
  const dbR = fakeDb();
  await Schema.migrate(dbR);
  const stR = Store.createStatsStore(dbR, () => ({ keepStats: true, mobileLimitMb: null }));
  await stR.recordFinished(rec, 0);
  await stR.forget(null);
  check('forget empties all tables', (await stR.listRecords()).length === 0 && (await stR.listDaily()).length === 0 && (await stR.listMonthly()).length === 0);

  // ---- recorder: snapshots to items
  const tsnap = (o = {}) => ({ id: 'h1', name: 'Movie', state: 'DOWNLOADING', pausedBy: null, finished: false, progressBytes: 0, totalBytes: 1000, includedBytes: 1000, uploadedBytes: 0, addedAt: S(T0) - 50, error: null, ...o });
  const lsnap = (o = {}) => ({ id: 'd1', urlDisplay: 'https://Example.com/a/file.zip', name: 'file.zip', state: 'downloading', size: 2000, downloaded: 0, addedAt: S(T0) - 50, error: null, stream: null, ...o });
  const items0 = Rec.toItems([tsnap()], [lsnap(), lsnap({ id: 's1', stream: { kind: 'hls', segmentsDone: 0, segmentsTotal: 3 }, urlDisplay: 'https://v.test/m.m3u8' })]);
  check('items: kinds', eq(items0.map((i) => i.kind), ['torrent', 'link', 'stream']));
  check('items: missing 0.26 fields read as 0', items0[0].activeSecs === 0 && items0[0].finishedAt === 0 && items0[0].sessionBytes === 0);
  const itemsErr = Rec.toItems([tsnap({ state: 'ERROR', error: { code: 'INTERNAL', message: 'x' } })], [lsnap({ state: 'error' })]);
  check('items: error flag', itemsErr[0].errored && itemsErr[1].errored);
  const ctx = (now) => ({ now, tz: 0, origin: () => ({ source: null, category: null }) });

  const T = (o) => Rec.toItems([tsnap({ activeSecs: 0, finishedAt: 0, sessionBytes: 0, bytesWifi: 0, bytesMobile: 0, ...o })], []);
  const first = Rec.planWrites(null, T({ sessionBytes: 9999, finishedAt: 5 }), ctx(T0));
  check('first snapshot only sets a baseline', first.finished.length === 0 && first.delta.downloaded === 0 && Object.keys(first.baseline).length === 1);

  let b = first.baseline;
  const p2 = Rec.planWrites(b, T({ sessionBytes: 10000 + 500, uploadedBytes: 20, bytesWifi: 300, bytesMobile: 200, activeSecs: 4 }), ctx(T0 + 1000));
  check('deltas from baseline', p2.delta.downloaded === 501, `got ${p2.delta.downloaded}`);
  check('wifi/mobile/uploaded deltas', p2.delta.wifi === 300 && p2.delta.mobile === 200 && p2.delta.uploaded === 20);
  b = p2.baseline;
  const p3 = Rec.planWrites(b, T({ sessionBytes: 100, uploadedBytes: 5, bytesWifi: 40, bytesMobile: 60, activeSecs: 1 }), ctx(T0 + 2000));
  check('counter reset: delta is the new value, never negative', p3.delta.downloaded === 100 && p3.delta.uploaded === 5 && p3.delta.wifi === 40 && p3.delta.mobile === 60);
  check('no negative anywhere', Object.values(p3.delta).every((v) => v >= 0));
  b = p3.baseline;

  // finished edge
  const fin = T({ sessionBytes: 1000, activeSecs: 30, finishedAt: S(T0) + 5, bytesWifi: 800, bytesMobile: 200, uploadedBytes: 7 });
  const p4 = Rec.planWrites(b, fin, { ...ctx(T0 + 3000), origin: (id) => ({ source: 'tpb', category: 'tv' }) });
  check('finished record emitted on 0 to non-zero', p4.finished.length === 1 && p4.finished[0].id === 'h1' && p4.finished[0].source === 'tpb' && p4.finished[0].category === 'tv' && p4.finished[0].activeSecs === 30 && p4.finished[0].size === 1000);
  check('hasEvents set', p4.hasEvents === true);
  const p5 = Rec.planWrites(p4.baseline, fin, ctx(T0 + 4000));
  check('no second finished record for the same item', p5.finished.length === 0);
  // seeding / pause after finish never re-emits
  const p6 = Rec.planWrites(p5.baseline, T({ sessionBytes: 1000, finishedAt: S(T0) + 5, state: 'PAUSED' }), ctx(T0 + 5000));
  check('pause after finish: no record', p6.finished.length === 0);
  // already-finished item present at first baseline is not emitted
  const pOld = Rec.planWrites(Rec.planWrites(null, fin, ctx(T0)).baseline, fin, ctx(T0 + 1));
  check('item finished before stats existed is not recorded', pOld.finished.length === 0);
  // new item that arrives finished
  const pNew = Rec.planWrites({}, fin, ctx(T0));
  check('new item that arrives finished is recorded', pNew.finished.length === 1);

  // failed, retries, cancelled
  const errItem = (o) => Rec.toItems([tsnap({ state: 'ERROR', error: { code: 'INTERNAL', message: 'x' }, ...o })], []);
  const base0 = Rec.planWrites(null, T({}), ctx(T0)).baseline;
  const e1 = Rec.planWrites(base0, errItem({}), ctx(T0 + 1));
  check('failed counted when entering error', e1.delta.failed === 1 && e1.hasEvents);
  const e2 = Rec.planWrites(e1.baseline, errItem({}), ctx(T0 + 2));
  check('staying in error is not counted again', e2.delta.failed === 0);
  const e3 = Rec.planWrites(e2.baseline, T({}), ctx(T0 + 3));
  check('leaving error without finishing is a retry', e3.baseline.h1.r === 1);
  const e4 = Rec.planWrites(e3.baseline, T({ finishedAt: S(T0), sessionBytes: 10 }), ctx(T0 + 4));
  check('retry count lands on the finished record', e4.finished[0].retries === 1);
  // Only a removal the user made counts as cancelled; an item missing from one list is kept, not counted.
  const c1 = Rec.planWrites(e3.baseline, [], { ...ctx(T0 + 5), removed: new Set(['h1']) });
  check('unfinished item the user removed is cancelled', c1.delta.cancelled === 1 && !('h1' in c1.baseline));
  const c0 = Rec.planWrites(e3.baseline, [], ctx(T0 + 5));
  check('unfinished item missing from a list is not cancelled', c0.delta.cancelled === 0 && !c0.hasEvents);
  check('missing unfinished item keeps its baseline', c0.baseline.h1 && c0.baseline.h1.r === 1);
  const c0b = Rec.planWrites(c0.baseline, T({}), ctx(T0 + 6));
  check('an item that comes back is not counted twice', c0b.delta.downloaded === 0 && c0b.baseline.h1.r === 1);
  const c2 = Rec.planWrites(p4.baseline, [], ctx(T0 + 5));
  check('finished item removed is not cancelled', c2.delta.cancelled === 0);

  // throttle
  check('flush: nothing happens within a minute', Rec.shouldFlush(T0, T0 + 30000, false) === false);
  check('flush: after a minute', Rec.shouldFlush(T0, T0 + 60000, false) === true);
  check('flush: events are immediate', Rec.shouldFlush(T0, T0 + 1, true) === true);
  check('flush: first ever', Rec.shouldFlush(0, T0, false) === true);

  // recorder wiring: keepStats off writes nothing, baseline cleared
  const mkRecorder = async (keep) => {
    const dbx = fakeDb();
    await Schema.migrate(dbx);
    const st = Store.createStatsStore(dbx, () => ({ keepStats: keep, mobileLimitMb: null }));
    let now = T0;
    const r = Rec.createRecorder({
      store: st,
      prefs: () => ({ keepStats: keep, mobileLimitMb: null }),
      origin: () => ({ source: null, category: null }),
      now: () => now,
      tz: () => 0,
    });
    return { dbx, st, r, setNow: (n) => { now = n; }, getBaseline: () => st.getBaseline() };
  };
  const off = await mkRecorder(false);
  await off.r.onSnapshot([tsnap({ activeSecs: 3, sessionBytes: 5 })], []);
  off.setNow(T0 + 120000);
  await off.r.onSnapshot([tsnap({ activeSecs: 9, sessionBytes: 5000, finishedAt: S(T0), bytesWifi: 1 })], []);
  check('keepStats off: no records', (await off.st.listRecords()).length === 0);
  check('keepStats off: no daily', (await off.st.listDaily()).length === 0);
  check('keepStats off: baseline cleared', (await off.getBaseline()) === null);

  const on = await mkRecorder(true);
  await on.r.onSnapshot([tsnap({ sessionBytes: 0 })], []);
  on.setNow(T0 + 10000);
  await on.r.onSnapshot([tsnap({ sessionBytes: 700, bytesWifi: 700 })], []);
  check('throttled: no daily within a minute', (await on.st.listDaily()).length === 0);
  on.setNow(T0 + 70000);
  await on.r.onSnapshot([tsnap({ sessionBytes: 900, bytesWifi: 900 })], []);
  const dd = await on.st.listDaily();
  check('daily written after a minute, with all deltas since baseline', dd.length === 1 && dd[0].downloaded === 900 && dd[0].wifi === 900);
  on.setNow(T0 + 71000);
  await on.r.onSnapshot([tsnap({ sessionBytes: 1000, activeSecs: 20, finishedAt: S(T0) + 71, bytesWifi: 1000, uploadedBytes: 3 })], []);
  const recs = await on.st.listRecords();
  check('finish is written immediately', recs.length === 1 && recs[0].sessionBytes === 1000);
  const dd2 = (await on.st.listDaily())[0];
  check('finish flush also carries pending deltas', dd2.downloaded === 1000 && dd2.finished === 1);
  await on.r.onSnapshot([tsnap({ sessionBytes: 1000, activeSecs: 20, finishedAt: S(T0) + 71, bytesWifi: 1000, uploadedBytes: 3 })], []);
  on.setNow(T0 + 200000);
  await on.r.onSnapshot([tsnap({ sessionBytes: 1000, activeSecs: 20, finishedAt: S(T0) + 71, bytesWifi: 1000, uploadedBytes: 3 })], []);
  check('replayed snapshots do not duplicate', (await on.st.listRecords()).length === 1 && (await on.st.listDaily())[0].finished === 1);

  // ---- schema 3, the queue, the finish write, the baseline in the database
  const Media = await import('../utils/stats/media.ts');
  check('media: table by extension', ['a.MP4', 'b.mkv', 'c.mp3', 'd.opus', 'e.jpg', 'f.zip', 'g'].map((n) => Media.mediaOf(n, null)).join() === 'video,video,audio,audio,photo,file,file');
  check('media: a tagged format wins', Media.mediaOf('x.bin', '1080p') === 'video' && Media.mediaOf('x.bin', 'm4a') === 'audio' && Media.photoFormatOf('x.JPG') === 'jpeg' && Media.photoFormatOf('x.mp4') === null);

  const v2 = fakeDb();
  for (const step of Schema.MIGRATIONS.slice(0, 2).flat()) await (typeof step === 'string' ? v2.exec(step) : step(v2));
  await v2.exec('PRAGMA user_version = 2');
  const oldRow = (id, name) => v2.run('INSERT INTO stats (id, kind, name, finished_at) VALUES (?, ?, ?, 5)', [id, 'link', name]);
  await oldRow('o1', 'clip.mp4'); await oldRow('o2', 'pic.jpg'); await oldRow('o3', 'data.zip');
  await Schema.migrate(v2);
  await Schema.migrate(v2);
  const cols = (t) => v2.all(`PRAGMA table_info(${t})`).then((r) => r.map((c) => c.name));
  const statsCols = await cols('stats');
  const dayCols = await cols('stats_daily');
  check('v3 adds the row columns', ['via', 'host', 'media', 'format', 'duration_secs', 'batch', 'boost_mobile_bytes', 'no_site'].every((c) => statsCols.includes(c)));
  check('v3 adds the day columns', ['torrent_downloaded', 'blocked', 'blocked_trackers', 'cookies_hidden'].every((c) => dayCols.includes(c)));
  const t3 = (await v2.all("SELECT name FROM sqlite_master WHERE type='table'")).map((r) => r.name);
  check('v3 adds the new tables', ['stats_monthly_part', 'stats_monthly_best', 'stats_milestones', 'stats_meta'].every((t) => t3.includes(t)));
  check('v3 is the version', (await v2.all('PRAGMA user_version'))[0].user_version === 3 && Schema.STATS_VERSION === 3);
  const bf = await v2.all('SELECT id, media, format FROM stats ORDER BY id');
  check('old rows get media, photos get a format', eq(bf.map((r) => [r.media, r.format]), [['video', null], ['photo', 'jpeg'], ['file', null]]), JSON.stringify(bf));
  check('old rows keep via empty (shown as unknown)', (await v2.all('SELECT via FROM stats WHERE via IS NOT NULL')).length === 0);

  // a crash after the columns but before the version bump: the next start finishes cleanly
  const half3 = fakeDb();
  for (const step of Schema.MIGRATIONS.slice(0, 2).flat()) await (typeof step === 'string' ? half3.exec(step) : step(half3));
  await half3.exec('PRAGMA user_version = 2');
  await half3.exec('ALTER TABLE stats ADD COLUMN via TEXT');
  let threw3 = false;
  try { await Schema.migrate(half3); } catch { threw3 = true; }
  check('a half-applied v3 finishes on the next start', !threw3 && (await half3.all('PRAGMA user_version'))[0].user_version === 3);
  // a failing step rolls the whole version back, version bump included
  const bad = fakeDb();
  for (const step of Schema.MIGRATIONS.slice(0, 2).flat()) await (typeof step === 'string' ? bad.exec(step) : step(bad));
  await bad.exec('PRAGMA user_version = 2');
  const badTx = { ...bad, exec: async (q) => { if (q.includes('stats_milestones')) throw new Error('boom'); return bad.exec(q); } };
  badTx.tx = (fn) => bad.tx(() => fn(badTx));
  let failedMig = false;
  try { await Schema.migrate(badTx); } catch { failedMig = true; }
  const badCols = (await bad.all('PRAGMA table_info(stats)')).map((c) => c.name);
  check('a failed migration changes nothing', failedMig && (await bad.all('PRAGMA user_version'))[0].user_version === 2 && !badCols.includes('via'));

  // baseline moves from the old slot into stats_meta
  const bm = fakeDb();
  await Schema.migrate(bm);
  let slot = JSON.stringify({ h1: { d: 1, u: 0, w: 1, m: 0, fin: 0, err: 0, r: 0 } });
  const kv = { get: () => slot, clear: () => { slot = ''; } };
  await Schema.moveBaseline(bm, kv);
  check('baseline copied then the old slot cleared', slot === '' && (await Store.createStatsStore(bm, () => ({})).getBaseline()).h1.d === 1);
  slot = JSON.stringify({ stale: { d: 9 } });
  await Schema.moveBaseline(bm, kv);
  check('a copy that already exists is not overwritten (crash between copy and clear)', slot === '' && (await Store.createStatsStore(bm, () => ({})).getBaseline()).h1 !== undefined);
  slot = 'not json';
  const bm2 = fakeDb();
  await Schema.migrate(bm2);
  await Schema.moveBaseline(bm2, kv);
  check('a junk old baseline is cleared, not copied', slot === '' && (await Store.createStatsStore(bm2, () => ({})).getBaseline()) === null);

  // commitPlan: rows, day +1, day counts and baseline together; replay counts once; a stale generation writes nothing
  const dc = fakeDb();
  await Schema.migrate(dc);
  const sc = Store.createStatsStore(dc, () => ({ keepStats: true, mobileLimitMb: null }));
  const baseA = { x: { d: 1, u: 0, w: 1, m: 0, fin: 0, err: 0, r: 0 } };
  const planA = { gen: sc.gen(), tz: 0, finished: [{ ...rec, id: 'c1', via: 'video', host: 'example.com', media: 'video', format: '1080p', durationSecs: 60, batch: 'b1', boostMobileBytes: 7, noSite: 0 }], days: [{ day: '2026-11-16', counts: { downloaded: 5, torrentDownloaded: 3, blocked: 4 } }], baseline: baseA };
  check('commitPlan writes', (await sc.commitPlan(planA)) === true);
  const cr = (await sc.listRecords())[0];
  const d1 = (await sc.listDaily())[0];
  check('the row carries the new columns', cr.via === 'video' && cr.host === 'example.com' && cr.format === '1080p' && cr.durationSecs === 60 && cr.batch === 'b1' && cr.boostMobileBytes === 7);
  check('the day got +1, the deltas, the torrent part and the blocked count', d1.finished === 1 && d1.downloaded === 5 && (await dc.all('SELECT torrent_downloaded t, blocked b FROM stats_daily')).every((r) => r.t === 3 && r.b === 4));
  check('the baseline is in the same commit', eq(await sc.getBaseline(), baseA));
  await sc.commitPlan({ ...planA, days: [], baseline: { y: baseA.x } });
  check('replaying a finish adds its +1 once', (await sc.listDaily())[0].finished === 1 && (await sc.listRecords()).length === 1 && eq(Object.keys(await sc.getBaseline()), ['y']));
  const badPlan = { gen: sc.gen(), tz: 0, finished: [{ ...rec, id: 'c2' }, { ...rec, id: 'c3' }], days: [{ day: '2026-11-17', counts: { downloaded: 1 } }], baseline: { z: 1n } }; // the baseline cannot be written, after the rows were
  let planThrew = false;
  try { await sc.commitPlan(badPlan); } catch { planThrew = true; }
  check('a failed finish write leaves no row, no day and the old baseline', planThrew && (await sc.listRecords()).length === 1 && (await sc.listDaily()).length === 1 && eq(Object.keys(await sc.getBaseline()), ['y']));
  const g0 = sc.gen();
  sc.bumpGen();
  check('a plan from before Forget is dropped', (await sc.commitPlan({ ...planA, gen: g0, finished: [{ ...rec, id: 'c9' }] })) === false && (await sc.listRecords()).length === 1);

  // the queue: overlapping writes take turns (the fake connection refuses a second open transaction)
  const dq = fakeDb();
  await Schema.migrate(dq);
  const sq = Store.createStatsStore(dq, () => ({ keepStats: true, mobileLimitMb: null }));
  const order = [];
  await Promise.all([
    sq.addDaily('2026-11-16', { downloaded: 1 }).then(() => order.push(1)),
    sq.commitPlan({ gen: sq.gen(), tz: 0, finished: [{ ...rec, id: 'q1' }], days: [], baseline: {} }).then(() => order.push(2)),
    sq.foldOld(T0).then(() => order.push(3)),
    sq.setBaseline({ k: baseA.x }).then(() => order.push(4)),
    sq.exportSection().then((x) => order.push(x.records.length === 1 ? 5 : 'bad')),
    sq.addDaily('2026-11-16', { downloaded: 1 }).then(() => order.push(6)),
  ]);
  check('writes and reads run one at a time, in order', eq(order, [1, 2, 3, 4, 5, 6]), JSON.stringify(order));
  check('a failed queue item does not block the next', await (async () => { await sq.serial(async () => { throw new Error('x'); }).catch(() => {}); return (await sq.serial(async () => 7)) === 7; })());

  // the recorder: one finish is one commit; media from the file name; torrent bytes split out; hooks stay stubs
  const rf = await mkRecorder(true);
  await rf.r.onSnapshot([tsnap({ sessionBytes: 0, mainFile: 'show.mkv' })], [lsnap({ id: 'd7', name: 'song.mp3' })]);
  rf.setNow(T0 + 1000);
  await rf.r.onSnapshot([tsnap({ sessionBytes: 400, bytesWifi: 400, activeSecs: 5, finishedAt: S(T0) + 1, mainFile: 'show.mkv' })], [lsnap({ id: 'd7', name: 'song.mp3', sessionBytes: 100, bytesWifi: 100, activeSecs: 2, finishedAt: S(T0) + 1 })]);
  const fr = await rf.st.listRecords();
  check('finish rows carry media and the guessed via', fr.length === 2 && fr.find((r) => r.id === 'h1').media === 'video' && fr.find((r) => r.id === 'd7').media === 'audio' && fr.find((r) => r.id === 'h1').via === 'torrent' && fr.find((r) => r.id === 'd7').via === 'link' && fr.find((r) => r.id === 'd7').host === 'example.com' && fr.find((r) => r.id === 'h1').host === null, JSON.stringify(fr.map((r) => [r.id, r.via, r.host, r.media])));
  const rd = await rf.dbx.all('SELECT downloaded, torrent_downloaded t, blocked, finished FROM stats_daily');
  check('the torrent part of the day is only the torrent bytes', rd.length === 1 && rd[0].downloaded === 500 && rd[0].t === 400 && rd[0].blocked === 0 && rd[0].finished === 2, JSON.stringify(rd));
  check('the baseline lives in the database after a finish', Object.keys((await rf.getBaseline()) ?? {}).sort().join() === 'd7,h1');
  const Blk = await import('../utils/stats/blocker.ts');
  const Der = await import('../utils/stats/derive.ts');
  check('nothing blocked reads 0, an item nobody tagged is a plain link', Blk.takeBlocked() === 0 && eq(Der.deriveStats({ id: 'zz', kind: 'link', urlDisplay: '' }, {}), { via: 'link', host: null, format: null, durationSecs: null, batch: null, boostMobileBytes: 0, noSite: 0 }));

  // ---- capture: siteHost, statsTag, deriveStats
  const Site = await import('../utils/stats/site.ts');
  const Tag = await import('../utils/stats/tag.ts');
  const sh = Site.siteHost;
  check('siteHost: host only, lowercase, no userinfo, port, www or m', sh('https://User:pw@WWW.Example.com:8443/a/b?q=1') === 'example.com' && sh('http://m.youtube.com/watch?v=1') === 'youtube.com' && sh('https://www.www.x.org/') === 'www.x.org');
  check('siteHost: a trailing dot is dropped', sh('https://cdn.example.com./f') === 'cdn.example.com');
  check('siteHost: capped at 253 characters', sh('https://' + 'a'.repeat(300) + '.com/').length === 253);
  check('siteHost: private and loopback addresses are never kept', ['http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.9.9/', 'http://192.168.1.5:8080/f', 'http://127.0.0.1/', 'http://169.254.1.1/', 'http://[::1]/', 'http://[fc00::1]/', 'http://[fd12:3456::1]/', 'http://[fe80::1]/'].every((u) => sh(u) === null));
  check('siteHost: public addresses are kept', sh('http://8.8.8.8/x') === '8.8.8.8' && sh('http://172.32.0.1/') === '172.32.0.1' && sh('http://[2001:db8::1]:80/') === '2001:db8::1');
  check('siteHost: local names and names with no dot are never kept', ['http://nas.local/', 'http://box.lan/', 'http://x.home/', 'http://svc.internal/', 'http://a.localhost/', 'http://nas/', 'http://localhost:3000/'].every((u) => sh(u) === null));
  check('siteHost: no address, no host', sh('magnet:?xt=urn:btih:abc') === null && sh('') === null && sh(null) === null && sh('not a url') === null);

  check('statsTag: off attaches nothing', Tag.statsTag({ via: 'video', format: '1080p' }, false) === undefined);
  check('statsTag: long text and bad lengths are dropped', eq(Tag.statsTag({ via: 'video', format: 'x'.repeat(25), durationSec: 172801, batch: 'abcdef012345' }, true), { via: 'video', batch: 'abcdef012345' }) && eq(Tag.statsTag({ durationSec: 0 }, true), undefined) && Tag.statsTag({ durationSec: 90.4 }, true).durationSec === 90);
  check('statsTag: a site name up to 253 characters stays', Tag.statsTag({ via: 'debrid', site: 's'.repeat(253) }, true).site.length === 253 && Tag.statsTag({ site: 's'.repeat(254) }, true) === undefined);
  check('statsOption spreads nothing when off', eq(Tag.statsOption({ via: 'link' }, false), {}) && eq(Tag.statsOption({ via: 'link' }, true), { stats: { via: 'link' } }));
  check('browserTag marks private browsing as no site', eq(Tag.browserTag(true), { via: 'browser', noSite: true }) && eq(Tag.browserTag(false), { via: 'browser' }));
  check('formats: height, audio and conversions', Tag.videoFormat(1080) === '1080p' && Tag.videoFormat(null) === undefined && Tag.audioFormatOf('mp3', true, 'mp3') === 'mp3' && Tag.audioFormatOf(null, true, 'webm') === 'original' && Tag.audioFormatOf(null, false, 'm4a') === 'm4a' && Tag.audioFormatOf(null, false, 'opus') === 'opus');

  const base = { errored: false, activeSecs: 0, finishedAt: 1, sessionBytes: 0, uploaded: 0, bytesWifi: 0, bytesMobile: 0, addedAt: 0, downloading: false, size: 1, name: 'f', fileName: 'f' };
  const dsnap = (o) => ({ id: 'dd', urlDisplay: 'https://cdn.test/x/f.bin', ...o });
  const derive = (kind, snap, tsn) => { Der.rememberSnapshots(tsn ? [snap] : [], tsn ? undefined : [snap]); return Der.deriveStats({ ...base, id: snap.id, kind, urlDisplay: snap.urlDisplay ?? '' }, {}); };
  check('derive: a tagged video is video and the host is the page, never the CDN', (() => { const x = derive('link', dsnap({ pageUrl: 'https://www.youtube.com/watch?v=1', fromRead: true, stats: { via: 'video', format: '1080p', durationSec: 212, batch: 'ab12' } })); return x.via === 'video' && x.host === 'youtube.com' && x.format === '1080p' && x.durationSecs === 212 && x.batch === 'ab12' && x.noSite === 0; })());
  check('derive: noSite stores no host whatever else is known', (() => { const a = derive('link', dsnap({ pageUrl: 'https://youtube.com/watch?v=1', fromRead: true, stats: { via: 'video', noSite: true } })); const b = derive('link', dsnap({ pageUrl: 'https://news.test/a', stats: { via: 'browser', noSite: true } })); return a.host === null && a.noSite === 1 && b.via === 'browser' && b.host === null && b.noSite === 1; })());
  check('derive: a browser file takes the page host', (() => { const x = derive('link', dsnap({ pageUrl: 'https://files.example.org/get', stats: { via: 'browser' } })); return x.via === 'browser' && x.host === 'files.example.org'; })());
  check('derive: a link and a share take the host of the add address', (() => { const a = derive('link', dsnap({ stats: { via: 'link' } })); const b = derive('link', dsnap({ stats: { via: 'share' } })); return a.via === 'link' && a.host === 'cdn.test' && b.via === 'share' && b.host === 'cdn.test'; })());
  check('derive: a LAN address is never a site', derive('link', dsnap({ urlDisplay: 'http://192.168.1.9/f.zip', stats: { via: 'link' } })).host === null);
  check('derive: debrid takes the service name from the tag, else none', (() => { const a = derive('link', dsnap({ debridJobId: 'j1', stats: { via: 'debrid', site: 'TorBox' } })); const b = derive('link', dsnap({ debridJobId: 'j1' })); return a.via === 'debrid' && a.host === 'TorBox' && b.via === 'debrid' && b.host === null; })());
  check('derive: precedence debrid, video, browser, share, torrent or link', derive('link', dsnap({ debridJobId: 'j', fromRead: true, pageUrl: 'https://a.test/', stats: { via: 'share' } })).via === 'debrid' && derive('link', dsnap({ fromRead: true, pageUrl: 'https://a.test/', stats: { via: 'share' } })).via === 'video' && derive('link', dsnap({ pageUrl: 'https://a.test/', stats: { via: 'share' } })).via === 'browser' && derive('link', dsnap({ stats: { via: 'share' } })).via === 'share');
  check('derive: no tag falls back by what the snapshot says', derive('link', dsnap({ debridJobId: 'j' })).via === 'debrid' && derive('link', dsnap({ fromRead: true })).via === 'video' && derive('link', dsnap({ pageUrl: 'https://a.test/' })).via === 'browser' && derive('link', dsnap({})).via === 'link' && derive('torrent', { id: 'tt' }, true).via === 'torrent');
  check('derive: a shared magnet is share with no host', (() => { const x = derive('torrent', { id: 'tt', stats: { via: 'share' } }, true); return x.via === 'share' && x.host === null; })());
  check('derive: junk in the tag is ignored', (() => { const x = derive('link', dsnap({ stats: { via: 'nope', durationSec: 999999 } })); return x.via === 'link' && x.durationSecs === null; })());

  // ---- blocker counter: view ids, private and off gates, blocked_since
  Blk.takeBlocked();
  Blk.noteBlockedTotal('t1', 'v1', 5, false);
  Blk.noteBlockedTotal('t1', 'v1', 9, false);
  check('blocker adds only the change of a running total', Blk.takeBlocked() === 9);
  Blk.noteBlockedTotal('t1', 'v1', 12, false);
  Blk.noteBlockedTotal('t1', 'v2', 3, false);
  check('a new view id means the count restarted, so its whole total is new', Blk.takeBlocked() === 3 + 3);
  Blk.noteBlockedTotal('t1', 'v2', 10, true);
  Blk.noteBlockedTotal('t1', 'v2', 14, false);
  check('blocks made while private are never counted later', Blk.takeBlocked() === 4);
  Prefs.setStatsPrefs({ keepStats: false });
  Blk.noteBlockedTotal('t1', 'v2', 40, false);
  Prefs.setStatsPrefs({ keepStats: true });
  Blk.noteBlockedTotal('t1', 'v2', 41, false);
  check('blocks made while Stats are off are never counted later', Blk.takeBlocked() === 1);
  Blk.noteBlockedTotal('t2', 'v9', 7, false);
  Blk.noteBlockedTotal('t2', 'v9', 7, false);
  check('a repeated total adds nothing and a total that fell is ignored', Blk.takeBlocked() === 7 && (Blk.noteBlockedTotal('t2', 'v9', 2, false), Blk.takeBlocked() === 0));
  const metaMem = new Map();
  Blk.attachBlockerStore({ getMeta: async (k) => metaMem.get(k) ?? null, setMeta: async (k, v) => { metaMem.set(k, v); } });
  Blk.noteBlockedTotal('t3', 'v1', 2, false);
  Blk.takeBlocked();
  await new Promise((r) => setTimeout(r, 20));
  const since = metaMem.get('blocked_since');
  Blk.noteBlockedTotal('t3', 'v1', 5, false);
  Blk.takeBlocked();
  await new Promise((r) => setTimeout(r, 20));
  check('blocked_since is the first day a count was kept and stays', /^\d{4}-\d\d-\d\d$/.test(since) && metaMem.get('blocked_since') === since);

  // ---- origin tags
  check('originKey magnet', Src.originKey('magnet:?xt=urn:btih:' + 'AB'.repeat(20) + '&dn=x') === 'h:' + 'ab'.repeat(20));
  check('originKey url ignores query, case and slash', Src.originKey('https://EXAMPLE.com/a/b/?token=1') === Src.originKey('https://example.com/a/b'));
  const mem = new Map();
  const tags = Src.createOriginTags({ get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v) }, 3);
  tags.note('magnet:?xt=urn:btih:' + 'cd'.repeat(20), { source: 'tpb', category: 'movies' });
  tags.note('https://x.test/f.zip', { source: 'share' });
  check('tag lookup by torrent id', eq(tags.lookup('torrent', 'cd'.repeat(20), ''), { source: 'tpb', category: 'movies' }));
  check('tag lookup by link url', tags.lookup('link', 'd1', 'https://x.test/f.zip').source === 'share');
  check('unknown origin is null, not guessed', eq(tags.lookup('torrent', 'ff'.repeat(20), ''), { source: null, category: null }));
  tags.note('https://a.test/1', { source: 'feed' }); tags.note('https://a.test/2', { source: 'feed' });
  check('tags are capped, oldest dropped', tags.lookup('torrent', 'cd'.repeat(20), '').source === null);

  // ---- prefs
  check('prefs default', eq(Prefs.normalizeStatsPrefs(undefined), { keepStats: true, mobileLimitMb: null }));
  check('prefs tolerate junk', eq(Prefs.normalizeStatsPrefs({ keepStats: 'no', mobileLimitMb: -4 }), { keepStats: true, mobileLimitMb: null }));
  check('prefs keep valid', eq(Prefs.normalizeStatsPrefs({ keepStats: false, mobileLimitMb: 5000.7 }), { keepStats: false, mobileLimitMb: 5000 }));

  // ---- insights
  const empty = Ins.computeInsights({ records: [], daily: [], monthly: [], now: T0, tz: 0, mobileLimitMb: null });
  check('empty: hasData false', empty.hasData === false);
  check('empty: nulls and empties', empty.records.biggest === null && empty.records.topDay === null && empty.rhythm === null && empty.topSources.length === 0 && empty.mixByCategory.length === 0 && empty.milestones.length === 0 && empty.streak.current === 0 && empty.streak.longest === 0 && empty.avgSpeed.byNetwork.wifi === null && empty.avgSpeed.byKind.torrent === null && empty.totals.allTime.finished === 0 && empty.mobile.limitBytes === null);

  const mk = (id, o) => ({ id, kind: 'torrent', name: id, size: 1000, category: 'movies', source: 'tpb', activeSecs: 10, sessionBytes: 1000, uploaded: 0, bytesWifi: 1000, bytesMobile: 0, addedAt: 0, finishedAt: 0, retries: 0, ...o });
  // local tz +330 (India): 2026-11-15 20:00 UTC = 2026-11-16 01:30 local
  const fx = [
    mk('r1', { finishedAt: S(Date.UTC(2026, 9, 31, 20, 0)), sessionBytes: 4000, size: 4000, activeSecs: 40, kind: 'link', category: null, source: 'link' }), // Oct 31 20:00 UTC = Nov 1 01:30 local
    mk('r2', { finishedAt: S(Date.UTC(2026, 10, 1, 5, 0)), sessionBytes: 9000, size: 9000, activeSecs: 3, retries: 2, source: 'share', category: 'tv', bytesWifi: 0, bytesMobile: 9000, kind: 'stream' }),
    mk('r3', { finishedAt: S(Date.UTC(2026, 10, 15, 20, 0)), sessionBytes: 500, size: 500, activeSecs: 1 }), // too short for speed
    mk('r4', { finishedAt: S(Date.UTC(2026, 10, 16, 3, 0)), sessionBytes: 2000, size: 2000, activeSecs: 100, source: 'tpb' }),
  ];
  const daily = [
    { day: '2026-10-30', downloaded: 100, uploaded: 10, mobile: 0, wifi: 110, finished: 1, failed: 0, cancelled: 0, activeSecs: 0 },
    { day: '2026-10-31', downloaded: 300, uploaded: 0, mobile: 50, wifi: 250, finished: 1, failed: 1, cancelled: 0, activeSecs: 0 },
    { day: '2026-11-01', downloaded: 9000, uploaded: 0, mobile: 9000, wifi: 0, finished: 2, failed: 0, cancelled: 1, activeSecs: 0 },
    { day: '2026-11-15', downloaded: 500, uploaded: 5, mobile: 0, wifi: 505, finished: 1, failed: 0, cancelled: 0, activeSecs: 0 },
    { day: '2026-11-16', downloaded: 2000, uploaded: 0, mobile: 0, wifi: 2000, finished: 1, failed: 0, cancelled: 0, activeSecs: 0 },
  ];
  const monthly = [{ month: '2024-01', downloaded: 100, uploaded: 0, wifi: 100, mobile: 0, finished: 3, activeSecs: 30, retried: 1 }];
  const ins = Ins.computeInsights({ records: fx, daily, monthly, now: T0, tz: 330, mobileLimitMb: 10 });
  check('has data', ins.hasData);
  check('totals all time from daily', ins.totals.allTime.downloaded === 11900 && ins.totals.allTime.finished === 6 && ins.totals.allTime.failed === 1 && ins.totals.allTime.cancelled === 1 && ins.totals.allTime.uploaded === 15);
  check('totals this month', ins.totals.thisMonth.downloaded === 11500 && ins.totals.thisMonth.finished === 4);
  check('active secs all time includes folded months', ins.totals.allTime.activeSecs === 174, `got ${ins.totals.allTime.activeSecs}`);
  check('mobile used vs limit', ins.mobile.usedBytes === 9000 && ins.mobile.limitBytes === 10 * 1024 * 1024 && ins.mobile.fraction > 0 && ins.mobile.over === false);
  const over = Ins.computeInsights({ records: fx, daily, monthly, now: T0, tz: 330, mobileLimitMb: 0.004 });
  check('mobile over the limit flagged', over.mobile.over === true);
  check('avg speed by kind ignores items under 3 s', ins.avgSpeed.byKind.torrent === 2000 / 100 && ins.avgSpeed.byKind.link === 4000 / 40 && ins.avgSpeed.byKind.stream === 9000 / 3);
  check('avg speed by network (majority network)', ins.avgSpeed.byNetwork.mobile === 3000 && ins.avgSpeed.byNetwork.wifi === (4000 + 2000) / (40 + 100));
  check('records: biggest', ins.records.biggest.id === 'r2');
  check('records: fastest avg', ins.records.fastestAvg.id === 'r2' && ins.records.fastestAvg.bps === 3000);
  check('records: longest', ins.records.longest.id === 'r4' && ins.records.longest.activeSecs === 100);
  check('records: top day', ins.records.topDay.day === '2026-11-01' && ins.records.topDay.downloaded === 9000);
  check('reliability numbers', ins.reliability.retried === 1 + 1 && ins.reliability.firstTry === 3 + 2 && ins.reliability.failed === 1 && ins.reliability.cancelled === 1, JSON.stringify(ins.reliability));
  check('top sources by downloads, unknown excluded', eq(ins.topSources.map((s) => [s.source, s.count]), [['tpb', 2], ['share', 1], ['link', 1]]), JSON.stringify(ins.topSources));
  check('mix by category with unknown', eq(ins.mixByCategory.map((c) => [c.category, c.count]), [['movies', 2], ['tv', 1], ['unknown', 1]]), JSON.stringify(ins.mixByCategory));
  // local tz +330: r1 Sun? 2026-11-01 01:30 local is a Sunday
  check('rhythm weekday/hour in local time', ins.rhythm !== null && ins.rhythm.hours.length === 24 && ins.rhythm.weekdays.length === 7 && ins.rhythm.weekdays[0] === 2 && ins.rhythm.hours[1] === 2, JSON.stringify(ins.rhythm));
  check('rhythm busiest (ties go to the earlier one)', ins.rhythm.busiestWeekday === 0 && ins.rhythm.busiestHour === 1);
  // streak: 10-30,10-31,11-01 then gap then 11-15,11-16 (today) -> current 2, longest 3
  check('streak across month boundary', ins.streak.longest === 3 && ins.streak.current === 2, JSON.stringify(ins.streak));
  const yest = Ins.computeInsights({ records: [], daily: daily.slice(0, 4), monthly: [], now: T0, tz: 0, mobileLimitMb: null });
  check('streak survives until the day ends', yest.streak.current === 1);
  const stale = Ins.computeInsights({ records: [], daily: daily.slice(0, 3), monthly: [], now: T0, tz: 0, mobileLimitMb: null });
  check('streak ends after a missed day', stale.streak.current === 0 && stale.streak.longest === 3);
  check('timezone changes "today"', Ins.computeInsights({ records: [], daily: [{ ...daily[4], day: '2026-11-17' }], monthly: [], now: Date.UTC(2026, 10, 16, 20, 0), tz: 330, mobileLimitMb: null }).streak.current === 1);

  // milestones
  const many = [];
  for (let i = 0; i < 100; i++) many.push(mk('m' + i, { finishedAt: 1000 + i, sessionBytes: 1e10 + 1, size: 1e10 }));
  const mi = Ins.computeInsights({ records: many, daily: [], monthly: [], now: T0, tz: 0, mobileLimitMb: null });
  check('milestones: 1st, 100th, first TB', eq(mi.milestones.map((m) => m.kind), ['first', 'hundredth', 'terabyte']) && mi.milestones[0].name === 'm0' && mi.milestones[1].name === 'm99' && mi.milestones[2].name === 'm99', JSON.stringify(mi.milestones.map((m) => m.name)));
  const mf = Ins.computeInsights({ records: fx.slice(0, 2), daily: [], monthly, now: T0, tz: 0, mobileLimitMb: null });
  check('milestones: no "1st" once older records were folded', !mf.milestones.some((m) => m.kind === 'first'));

  // ---- backup section
  const sec = Bk.buildStatsSection({ records: fx, daily, monthly });
  check('section shape', sec.v === 2 && sec.records.length === 4 && sec.daily.length === 5 && sec.monthly.length === 1);
  const parsed = Bk.parseStatsSection(JSON.parse(JSON.stringify(sec)));
  check('section round trips', eq(Bk.parseStatsSection(JSON.parse(JSON.stringify(parsed))), parsed) && parsed.records.length === 4 && parsed.v === 2);
  check('junk section is dropped', Bk.parseStatsSection({ v: 1, records: [{ nope: 1 }, 5], daily: 'x' }).records.length === 0 && Bk.parseStatsSection(null) === null && Bk.parseStatsSection({ v: 99 }) === null);
  const dbB = fakeDb();
  await Schema.migrate(dbB);
  const stB = Store.createStatsStore(dbB, () => ({ keepStats: true, mobileLimitMb: null }));
  await stB.recordFinished(fx[0], 0);
  const added = await stB.importSection(sec);
  check('restore adds missing, keeps existing', added.records === 3 && (await stB.listRecords()).length === 4 && (await stB.listDaily()).length === 5);
  check('restore twice adds nothing', (await stB.importSection(sec)).records === 0);
  const back = await stB.exportSection();
  check('export section from store', back.records.length === 4 && back.v === 2);

  // ---- backup wiring (optional section, off by default)
  const BE = await import('../utils/backup/export.ts');
  const BM = await import('../utils/backup/migrate.ts');
  const BI = await import('../utils/backup/import.ts');
  const baseDeps = { appVersion: '0.26', now: () => 1, settings: (await import('../modules/maglev-engine/src/MaglevSettings.types.ts')).DEFAULT_SETTINGS, readPref: () => undefined, torrents: [], downloads: [], torrentData: async () => null };
  const without = await BE.buildBackup(baseDeps);
  check('backup has no stats unless asked', !('stats' in without) && !BE.serializeBackup(without).includes('"stats"'));
  const withStats = await BE.buildBackup({ ...baseDeps, stats: parsed });
  const reparsed = BM.parseBackup(BE.serializeBackup(withStats));
  check('backup with stats round trips', reparsed.ok && eq(reparsed.backup.stats, parsed));
  const reNo = BM.parseBackup(BE.serializeBackup(without));
  check('old backup parses without stats', reNo.ok && !('stats' in reNo.backup));
  let applied = 0;
  const rdeps = { engine: {}, folderExists: () => true, existingHashes: new Set(), existingUrls: [], currentSettings: baseDeps.settings, applySettings() {}, applyPref() {}, applyStats: async () => { applied++; } };
  await BI.restoreBackup(reparsed.backup, new Set(['settings']), rdeps);
  check('stats not restored unless ticked', applied === 0);
  await BI.restoreBackup(reparsed.backup, new Set(['stats']), rdeps);
  check('stats restored when ticked', applied === 1);

  // ---- rollup, Forget, milestones, backup v2, slice (stats revamp)
  const mkS = async () => { const d = fakeDb(); await Schema.migrate(d); return { d, s: Store.createStatsStore(d, () => ({ keepStats: true, mobileLimitMb: null })) }; };
  const Sl = await import('../utils/stats/slice.ts');
  const Ms = await import('../utils/stats/milestones.ts');
  const Pt = await import('../utils/stats/parts.ts');
  const row = (id, at, o = {}) => ({ id, kind: 'link', name: id + '.mp4', size: 1000, category: null, source: null, activeSecs: 10, sessionBytes: 1000, uploaded: 0, bytesWifi: 1000, bytesMobile: 0, addedAt: at - 30, finishedAt: at, retries: 0, via: 'video', host: 'youtube.com', media: 'video', format: '1080p', durationSecs: 600, batch: null, boostMobileBytes: 0, noSite: 0, ...o });
  const at = (y, m, d, h = 12) => S(Date.UTC(y, m - 1, d, h));
  const NOW = Date.UTC(2026, 10, 28, 12);
  {
    const { d, s: st } = await mkS();
    // month-aligned: Nov 2025 is the 12th month back and stays; Oct 2025 folds whole.
    await st.recordFinished(row('keep', at(2025, 11, 1, 1)), 0);
    await st.recordFinished(row('o1', at(2025, 10, 31, 23), { via: 'torrent', kind: 'torrent', host: null, format: null, media: 'video', batch: 'b1' }), 0);
    await st.recordFinished(row('o2', at(2025, 10, 2), { name: 'a.mp3', media: 'audio', format: 'mp3', batch: 'b1', boostMobileBytes: 400, size: 5000 }), 0);
    check('fold: whole old month only', (await st.foldOld(NOW, 0)) === 2 && (await st.listRecords()).map((r) => r.id).join() === 'keep');
    const parts = await d.all("SELECT dim, key, count, bytes, secs FROM stats_monthly_part WHERE month = '2025-10'");
    const pv = (dim, key) => parts.find((p) => p.dim === dim && p.key === key);
    check('fold: via, viat, media, albums, boost parts', pv('via', 'torrent').count === 1 && pv('viat', 'video').count === 1 && pv('media', 'audio').count === 1 && pv('albums', '').count === 1 && pv('boost', '').bytes === 400 && pv('media', 'video').secs === 600);
    check('fold: wkhr and speed parts', parts.some((p) => p.dim === 'wkhr') && pv('speed', '0').count === 2);
    const bests = await d.all("SELECT what, value FROM stats_monthly_best WHERE month = '2025-10'");
    check('fold: best kept', bests.find((b) => b.what === 'biggest').value === 5000 && bests.some((b) => b.what === 'fastest'));
    check('fold: last_fold set', (await st.getMeta('last_fold')) === '2026-11' && !(await st.foldDue(NOW, 0)) && (await st.foldDue(Date.UTC(2026, 11, 1), 0)));
    check('fold: nothing left to fold', (await st.foldOld(NOW, 0)) === 0);
  }
  {
    // 20,000 cap: rows over it fold the oldest whole month even inside the window
    const { d, s: st } = await mkS();
    d.raw.exec('BEGIN');
    const ins = d.raw.prepare("INSERT INTO stats (id, kind, finished_at, added_at, session_bytes, active_secs) VALUES (?, 'link', ?, 0, 1, 0)");
    for (let i = 0; i < 100; i++) ins.run('m' + i, at(2026, 9, 5) + i);
    for (let i = 0; i < 20000; i++) ins.run('n' + i, at(2026, 11, 5) + i);
    d.raw.exec('COMMIT');
    await st.commitPlan({ gen: st.gen(), tz: 0, now: NOW, finished: [], days: [], baseline: {} });
    const left = (await d.all('SELECT COUNT(*) AS n FROM stats'))[0].n;
    check('cap: oldest month folded after a write', left === 20000 && (await st.listMonthly())[0].month === '2026-09');
  }
  {
    // Forget: stale plans are dropped, everything goes, baseline is the items seen now
    const { s: st } = await mkS();
    await st.recordFinished(row('x', at(2026, 11, 20)), 0);
    await st.checkMilestones(NOW, 0);
    const g = st.gen();
    st.bumpGen();
    check('forget: stale plan is dropped', (await st.commitPlan({ gen: g, finished: [row('y', at(2026, 11, 21))], days: [], baseline: {} })) === false && (await st.listRecords()).length === 1);
    await st.setMeta('blocked_since', '2026-11-01');
    await st.forget(Rec.toItems([], [lsnap({ id: 'live', state: 'downloading' })]));
    check('forget: tables and meta empty', (await st.listRecords()).length === 0 && (await st.listDaily()).length === 0 && (await st.getMeta('blocked_since')) === null && (await st.getMeta('last_fold')) === null);
    check('forget: baseline lists what is running', Object.keys((await st.getBaseline()) ?? {}).join() === 'live');
    await st.forget(null);
    check('forget(null) clears the baseline', (await st.getBaseline()) === null);
  }
  {
    // recorder.forget runs on its queue and a later flush cannot bring history back
    const { s: st } = await mkS();
    let now = T0;
    const recr = Rec.createRecorder({ store: st, prefs: () => ({ keepStats: true, mobileLimitMb: null }), origin: () => ({ source: null, category: null }), now: () => now, tz: () => 0 });
    await recr.onSnapshot([], [lsnap({ id: 'f1' })]);
    now += 5000;
    await recr.onSnapshot([], [lsnap({ id: 'f1', finishedAt: S(now), sessionBytes: 2000, state: 'done' })]);
    check('recorder wrote the finish', (await st.listRecords()).length === 1);
    await recr.forget([], [lsnap({ id: 'f1', finishedAt: S(now), sessionBytes: 2000, state: 'done' })]);
    await recr.flush();
    check('recorder.forget leaves nothing and the finished item is not recounted', (await st.listRecords()).length === 0 && (await st.listDaily()).length === 0);
    now += 5000;
    await recr.onSnapshot([], [lsnap({ id: 'f1', finishedAt: S(T0 + 5000), sessionBytes: 2000, state: 'done' })]);
    check('after forget the same finished item stays out', (await st.listRecords()).length === 0);
  }
  {
    // milestones: stamped once, dates stay, derived from rows and parts
    const { s: st } = await mkS();
    await st.addDaily('2026-10-01', { downloaded: 60 * 1024 ** 3, finished: 600 });
    await st.addDaily('2026-10-02', { downloaded: 50 * 1024 ** 3, finished: 450 });
    await st.commitPlan({ gen: 0, tz: 0, now: NOW, finished: [row('k', at(2026, 11, 3), { format: '2160p', via: 'debrid', host: 'Real-Debrid' })], days: [], baseline: {} });
    const ms = Object.fromEntries((await st.listMilestones()).map((m) => [m.key, m]));
    check('milestones: gb100, dl1000, first4k, firstDebrid stamped', ['gb100', 'dl1000', 'first4k', 'firstDebrid'].every((k) => ms[k]) && !ms.tb1 && !ms.dl5000 && !ms.night50);
    check('milestones: date is the day it was reached', Rec.dayKey(ms.gb100.at * 1000, 0) === '2026-10-02' && ms.first4k.at === at(2026, 11, 3));
    await st.addDaily('2026-11-04', { downloaded: 2000 * 1024 ** 3, finished: 5000 });
    await st.checkMilestones(NOW, 0);
    const again = Object.fromEntries((await st.listMilestones()).map((m) => [m.key, m]));
    check('milestones: new ones stamped, old dates never move', again.tb1 && again.dl5000 && again.gb100.at === ms.gb100.at);
    await st.markMilestonesSeen(['gb100', 'nope']);
    check('milestones: seen flag', (await st.listMilestones()).find((m) => m.key === 'gb100').seen === 1);
    const night = Ms.checkMilestones({ daily: [], rows: [], finishes: Array.from({ length: 50 }, (_, i) => at(2026, 11, 1 + (i % 28), 2) + i), parts: [] }, new Set(), 1, 0);
    check('milestones: 50 night finishes', night.length === 1 && night[0].key === 'night50');
    const nightParts = Ms.checkMilestones({ daily: [], rows: [], finishes: [], parts: [{ dim: 'wkhr', key: String(1 * 24 + 3), count: 50 }, { dim: 'wkhr', key: String(1 * 24 + 15), count: 99 }] }, new Set(), 777, 0);
    check('milestones: night count reads folded parts', nightParts[0]?.key === 'night50' && nightParts[0].at === 777);
  }
  {
    // backup v2: round trip through a folded month, merge rules, v1, cap
    const A = await mkS();
    await A.s.recordFinished(row('a-old', at(2025, 9, 9), { size: 777 }), 0);
    await A.s.recordFinished(row('a-new', at(2026, 11, 9), { via: 'debrid', host: 'Real-Debrid' }), 0);
    await A.s.addDaily('2026-11-09', { blocked: 12, torrentDownloaded: 5 });
    await A.s.setMeta('blocked_since', '2026-11-01');
    await A.s.foldOld(NOW, 0);
    await A.s.checkMilestones(NOW, 0);
    const sec2 = Bk.parseStatsSection(JSON.parse(JSON.stringify(Bk.buildStatsSection(await A.s.exportSection()))));
    check('v2 section carries parts, best, milestones, meta', sec2.v === 2 && sec2.parts.length > 0 && sec2.best.length > 0 && sec2.milestones.length > 0 && sec2.meta.blocked_since === '2026-11-01' && sec2.records[0].via === 'debrid' && sec2.daily.some((x) => x.blocked === 12));
    const B = await mkS();
    const r1 = await B.s.importSection(sec2, { now: NOW, tz: 0 });
    const eB = await B.s.exportSection();
    check('v2 restore brings everything', r1.records === 1 && r1.monthly === 1 && r1.parts > 0 && eB.best.length === sec2.best.length && eB.meta.blocked_since === '2026-11-01');
    const before = JSON.stringify(eB);
    await B.s.importSection(sec2, { now: NOW, tz: 0 });
    check('v2 restore twice changes nothing', JSON.stringify(await B.s.exportSection()) === before);
    // a restored row older than the window folds at once, and its month is then closed to a later restore
    const old = Bk.parseStatsSection({ v: 2, records: [row('late', at(2025, 5, 5))], daily: [], monthly: [], parts: [], best: [], milestones: [] });
    await B.s.importSection(old, { now: NOW, tz: 0 });
    check('restored old rows fold at once', (await B.s.listRecords()).every((r) => r.id !== 'late') && (await B.s.listMonthly()).some((m) => m.month === '2025-05'));
    await B.s.importSection(old, { now: NOW, tz: 0 });
    check('a folded month is closed to rows', (await B.s.listRecords()).every((r) => r.id !== 'late') && (await B.s.listMonthly()).find((m) => m.month === '2025-05').finished === 1);
    // days: larger value per column; milestones: earlier date; blocked_since: earlier
    const C = await mkS();
    await C.s.addDaily('2026-11-09', { downloaded: 9999, blocked: 3, finished: 1 });
    await C.s.setMeta('blocked_since', '2026-12-01');
    await C.s.importSection({ ...sec2, milestones: [{ key: 'gb100', at: 5, seen: 1 }] }, { now: NOW, tz: 0 });
    const cd = (await C.s.listDaily()).find((x) => x.day === '2026-11-09');
    check('days merge by larger value per column', cd.downloaded === 9999 && cd.blocked === 12 && cd.torrentDownloaded === 5);
    check('earlier blocked_since wins', (await C.s.getMeta('blocked_since')) === '2026-11-01');
    check('earlier milestone date wins, seen stays', (await C.s.listMilestones()).find((m) => m.key === 'gb100')?.at === 5 && (await C.s.listMilestones()).find((m) => m.key === 'gb100').seen === 1);
    // v1 and cap and validation
    const v1 = Bk.parseStatsSection({ v: 1, records: [row('v1', at(2026, 11, 1), { via: 'bogus', host: 'x'.repeat(300), format: 'y'.repeat(20), durationSecs: 999999, batch: 'z'.repeat(30) })], daily: [], monthly: [] });
    const r0 = v1.records[0];
    check('v1 reads as v2 with empty lists', v1.v === 2 && v1.parts.length === 0 && v1.meta.blocked_since === null);
    check('record fields are validated', r0.via === null && r0.host === null && r0.format === null && r0.durationSecs === null && r0.batch === null);
    check('newer version refused', Bk.parseStatsSection({ v: 3 }) === null);
    check('past the sanity cap is refused whole', Bk.parseStatsSection({ v: 2, daily: new Array(200001).fill({ day: '2026-01-01' }) }) === null && Bk.parseStatsSection({ v: 2, daily: new Array(200000).fill(5) }) !== null);
    check('junk dims, months, milestones dropped', Bk.parseStatsSection({ v: 2, parts: [{ month: '2026-1', dim: 'via', key: '' }, { month: '2026-01', dim: 'nope', key: '' }, { month: '2026-01', dim: 'via', key: 'video', count: 1 }], best: [{ month: '2026-01', what: 'x', value: 1 }], milestones: [{ key: 'zzz', at: 1 }, { key: 'tb1', at: 1 }] }).parts.length === 1);
  }
  {
    // slice: a folded month and detail rows read as one list; All range; vs lines; cards
    const { s: st } = await mkS();
    const DN = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / 86400000);
    await st.recordFinished(row('s1', at(2025, 6, 10), { via: 'video', host: 'youtube.com', sessionBytes: 6 * 1048576, activeSecs: 3, size: 9 }), 0);
    await st.recordFinished(row('s2', at(2025, 6, 11), { via: 'torrent', kind: 'torrent', host: null, format: null, media: 'file', sessionBytes: 3 * 1048576, activeSecs: 3, size: 8 }), 0);
    await st.recordFinished(row('s3', at(2026, 11, 24), { via: 'debrid', host: 'Real-Debrid', sessionBytes: 30 * 1048576, activeSecs: 3, format: '2160p' }), 0);
    await st.recordFinished(row('s4', at(2026, 11, 25, 22), { via: null, host: null, media: 'audio', format: 'mp3', batch: 'p', durationSecs: 200, name: 'q.mp3' }), 0);
    await st.addDaily('2026-11-24', { downloaded: 30 * 1048576, blocked: 100 });
    await st.addDaily('2026-11-18', { downloaded: 10 * 1048576 });
    await st.foldOld(NOW, 0);
    const T = DN(2026, 11, 28);
    const all = await st.slice(Sl.allRange(T), 0);
    const c = Sl.cardsOf(all, { today: T, tz: 0 });
    check('slice all: rows plus folded months', all.rows.length === 2 && all.monthly.length === 1 && all.parts.via.video.count === 1 && all.parts.via.torrent.count === 1);
    check('slice all: cargo has an unknown row', c.cargoCount.rows.some((r) => r.via === '') && c.cargoCount.rows.reduce((a, r) => a + r.pct, 0) === 100);
    const month = await st.slice({ kind: 'month', start: DN(2026, 11, 1), end: DN(2026, 11, 30) }, 0);
    const cm = Sl.cardsOf(month, { today: T, tz: 0 });
    check('slice month: unknown rows left out with a note', !cm.cargoSize.rows.some((r) => r.via === '') && cm.cargoSize.olderLeftOut && cm.cargoSize.rows[0].via === 'debrid');
    check('slice month: tiles', cm.downloaded === 40 * 1048576 && cm.topPlace.via === 'debrid' && cm.blocker.blocked === 100 && cm.blocker.dataBytes === 100 * 24 * 1024 && Math.abs(cm.blocker.secs - 30) < 1e-9);
    const june = await st.slice({ kind: 'month', start: DN(2025, 6, 1), end: DN(2025, 6, 30) }, 0);
    check('slice of a folded month reads its parts and best', june.rows.length === 0 && june.monthly.length === 1 && june.best.biggest.value === 9 && june.parts.torrent[''].count === 1);
    const week = await st.slice({ kind: 'week', start: DN(2025, 6, 9), end: DN(2025, 6, 15) }, 0);
    check('a week inside a folded month has no parts', week.monthly.length === 0 && Object.keys(week.parts).length === 0);
    check('sites: debrid name tagged, torrents left out', Sl.topSites(all, 'count').every((x) => x.host !== '') && Sl.topSites(all, 'count').find((x) => x.host === 'Real-Debrid').debrid === true);
    check('saved: songs, albums, video time', c.saved.songs === 1 && c.saved.albums === 1 && c.saved.videoSecs === 1200);
    check('quality: 4K picked, mostly named', c.quality.picked4k === 1 && c.quality.mostlyVideo !== null && c.quality.audio[0].count === 1);
    check('speed: histogram and fastest', c.hist.counts.reduce((a, b) => a + b, 0) === 4 && c.fastest.value === 10 * 1048576);
    check('speed bucket edges', Pt.speedBucket(0.5 * 1048576) === 0 && Pt.speedBucket(1048576) === 1 && Pt.speedBucket(49.9 * 1048576) === 5 && Pt.speedBucket(50 * 1048576) === 6);
    check('heatmap is Monday first', c.heat.cells.length === 7 && c.heat.total === 4 && c.heat.ready === false);
    check('video buckets round down', Sl.videoBucket('2160p') === 2160 && Sl.videoBucket('540p') === 480 && Sl.videoBucket('900p') === 720 && Sl.videoBucket('1440p') === 1440 && Sl.videoBucket('mp3') === null);
    check('speed by via needs 3 timed rows', Sl.avgSpeedByVia(all).length === 0);
    const rc = Sl.recordsOf(all, T);
    check('records: tickets in order, locked ones have progress', rc.tickets.map((t) => t.key).join() === Ms.MILESTONE_KEYS.join() && rc.tickets.find((t) => t.key === 'tb1').progress.target === 1024 ** 4);
    check('all buckets: one per month', Sl.allBuckets(all, T).length >= 1);
    const Dl = await import('../utils/stats/delight.ts');
    const dmonth = Dl.vsPrevious(all.dailyAll, { kind: 'month', start: DN(2026, 11, 1), end: DN(2026, 11, 30) }, T);
    check('vs month: open range says so far', dmonth === null || /so far/.test(dmonth.text));
    const dd = [{ day: '2026-10-03', downloaded: 100 }, { day: '2026-11-03', downloaded: 50 }];
    const vm = Dl.vsPrevious(dd, { kind: 'month', start: DN(2026, 11, 1), end: DN(2026, 11, 30) }, DN(2026, 11, 10));
    check('vs month text', vm.dir === 'down' && vm.text === '50 B less than October so far');
    const vy = Dl.vsPrevious([{ day: '2025-05-03', downloaded: 10 }, { day: '2026-02-01', downloaded: 30 }], { kind: 'year', start: DN(2026, 1, 1), end: DN(2026, 12, 31) }, DN(2026, 11, 10));
    check('vs year text', vy.dir === 'up' && /than 2025 so far$/.test(vy.text));
    check('vs hidden without a previous range', Dl.vsPrevious([{ day: '2026-11-03', downloaded: 5 }], { kind: 'month', start: DN(2026, 11, 1), end: DN(2026, 11, 30) }, T) === null);
  }

  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log('\nall stats checks passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
