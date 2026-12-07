#!/usr/bin/env node
// Browser found-files list: sizes, Clear, per-item remove, reset on navigation, and the size probe's limits.
// Needs Node 22.18+ (runs TypeScript source directly).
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
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const mk = (id, over = {}) => ({
  id, url: `https://cdn.test/${id}.mp4`, kind: 'video', mime: 'video/mp4', ext: 'mp4', name: `${id}.mp4`,
  size: null, width: null, height: null, source: 'network', stream: null, pageUrl: 'https://site.test/a', pageTitle: 'A', ...over,
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const f = await import('../components/browser/foundFilter.ts');
  const s = await import('../utils/foundSize.ts');
  const d = await import('../components/browser/defaultName.ts');
  const { formatBytes } = await import('../constants/format.ts');

  console.log('size label');
  check('exact size uses the shared formatter', f.foundSizeLabel({ size: 5 * 1024 * 1024 }) === formatBytes(5 * 1024 * 1024));
  check('unknown shows an em dash', f.foundSizeLabel({ size: null }) === '—' && f.foundSizeLabel({}) === '—');
  check('zero or junk is unknown, never "0 B"', f.foundSizeLabel({ size: 0 }) === '—' && f.foundSizeLabel({ size: NaN }) === '—' && f.foundSizeLabel({ size: -4 }) === '—');
  check('estimate gets a tilde', f.foundSizeLabel({ size: 1.2 * 1024 ** 3, estimate: true }) === '~' + formatBytes(1.2 * 1024 ** 3));
  check('an unknown estimate is still an em dash', f.foundSizeLabel({ size: null, estimate: true }) === '—');
  check('quality and type', f.foundDetail(mk('a', { height: 1080 })) === '1080p' && f.foundDetail(mk('b')) === 'MP4' && f.foundDetail(mk('c', { stream: 'hls', ext: 'm3u8' })) === 'HLS');
  check('no type, no quality: nothing invented', f.foundDetail(mk('d', { ext: null, mime: null, name: 'file' })) === null);
  {
    const src = read('components/browser/FoundTray.tsx');
    check('tray shows size through foundSizeLabel, not its own math', /foundSizeLabel\(/.test(src) && !/item\.size != null \? formatBytes/.test(src));
  }

  console.log('clear and remove');
  const items = [mk('a'), mk('b'), mk('c')];
  check('clearFound empties the list', Array.isArray(f.clearFound()) && f.clearFound().length === 0);
  check('removeFound drops one id', f.removeFound(items, 'b').map((i) => i.id).join() === 'a,c');
  check('removeFound leaves the input alone', items.length === 3);
  check('removeFound with an unknown id changes nothing', f.removeFound(items, 'zz').length === 3);
  {
    const master = mk('m', { url: 'https://cdn.test/v/master.m3u8', stream: 'hls', ext: 'm3u8' });
    const variant = mk('v', { url: 'https://cdn.test/v/720/index.m3u8', stream: 'hls', ext: 'm3u8' });
    const all = [master, variant];
    check('premise: the variant is hidden behind its master', f.hideVariantPlaylists(all).length === 1);
    check('removing a master does not surface its variants', f.removeFound(all, 'm').length === 0);
  }
  console.log('playlists found by type');
  {
    const sniff = (id, url, over = {}) => mk(id, {
      url, name: url.split('?')[0].split('/').pop(), kind: 'video', mime: 'application/vnd.apple.mpegurl', ext: 'm3u8', stream: 'hls',
      source: 'stream-sniff', pageUrl: 'https://animex.test/watch/dandadan-1', pageTitle: 'Dandadan Episode 1 - AnimeX', ...over,
    });
    const megaMaster = sniff('mm', 'https://s-91.megavid.test/i/a/b/s/deeznuts.txt');
    const megaVariant = sniff('mv', 'https://s-91.megavid.test/i/a/b/s/1080p/nut-1.txt');
    const opaque = sniff('cx', 'https://cdnx.test/uwu/v1.FuVKDycOKxSMSkIRF6xJFDEISycpGjupGjVOKSgsQxuSKkV');
    const merged = f.mergeFound([], [megaMaster, megaVariant, opaque]);
    check('a fake-extension playlist is named from the page title', merged[0].name === 'Dandadan Episode 1 - AnimeX', merged[0].name);
    check('an opaque v1.<token> playlist is named from the page title', merged[2].name === 'Dandadan Episode 1 - AnimeX', merged[2].name);
    check('master and variant on one player show as one video', f.hideVariantPlaylists(merged).map((i) => i.id).join() === 'mm,cx');
    {
      const tok = sniff;
      const renew = f.mergeFound([], [tok('a', 'https://cdnx.test/uwu/v1.AAAAAAAA'), tok('b', 'https://cdnx.test/uwu/v1.BBBBBBBB'), tok('c', 'https://cdnx.test/s/x.txt?t=1'), tok('d', 'https://cdnx.test/s/x.txt?t=2')]);
      check('a renewed playlist address folds into one row with the newest address', f.hideVariantPlaylists(renew).map((i) => i.id).join() === 'b,d');
      check('removing the renewed row does not bring the old address back', f.removeFound(renew, 'b').every((i) => i.id !== 'a'));
      const apart = f.mergeFound([], [tok('a', 'https://cdnx.test/video-a/TOKENAAAAAAA'), tok('b', 'https://cdnx.test/video-b/TOKENBBBBBBB')]);
      check('different paths on one CDN stay two videos', f.hideVariantPlaylists(apart).length === 2);
      const two = f.mergeFound([], [tok('a', 'https://cdnx.test/v1.AAAAAAAA'), tok('b', 'https://cdnx.test/v1.BBBBBBBB', { pageUrl: 'https://animex.test/watch/other', pageTitle: 'Other Show' })]);
      check('another page keeps its own row', f.hideVariantPlaylists(two).length === 2);
      const named = [mk('p', { url: 'https://cdn.test/a.m3u8', stream: 'hls', ext: 'm3u8', name: 'a.m3u8' }), mk('q', { url: 'https://cdn.test2/a.m3u8', stream: 'hls', ext: 'm3u8', name: 'a.m3u8' })];
      check('playlists with their own name on other hosts stay', f.hideVariantPlaylists(named).length === 2);
    }
    check('a real playlist name is kept', f.mergeFound([], [sniff('r', 'https://cdn.test/v/master.m3u8')])[0].name === 'master.m3u8');
    check('no usable title falls back to the site, not the token', f.mergeFound([], [sniff('t', 'https://cdnx.test/uwu/v1.abc', { pageTitle: 'https://animex.test/watch/dandadan-1' })])[0].name === 'animex.test');
    check('files are never renamed', f.mergeFound([], [mk('plain')])[0].name === 'plain.mp4');
    {
      const link = mk('cx', { url: 'https://cdnx.test/s/deeznuts.txt', kind: 'document', ext: 'txt', mime: null, name: 'deeznuts.txt', source: 'page' });
      const up = f.mergeFound([link], [sniff('cx', 'https://cdnx.test/s/deeznuts.txt')]);
      check('a playlist response turns an earlier file row into a named stream', up.length === 1 && up[0].kind === 'video' && up[0].stream === 'hls' && up[0].name === 'Dandadan Episode 1 - AnimeX');
      check('a later file hit never turns a stream back into a file', f.mergeFound(up, [link])[0].stream === 'hls');
    }
    check('the found name feeds the stream sheet default', d.preferredStreamName({ itemName: merged[0].name, itemPageUrl: merged[0].pageUrl }) === 'Dandadan Episode 1 - AnimeX');
  }
  {
    const scanKt = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/PageScan.kt');
    const viewKt = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/MaglevBrowserView.kt');
    const sniffJs = /val SCRIPT = """([\s\S]*?)"""/.exec(scanKt)?.[1] ?? '';
    check('the sniff reads resource timing, buffered, and never wraps fetch or XHR',
      /new PerformanceObserver\(/.test(sniffJs) && /buffered: true/.test(sniffJs) && /contentType/.test(sniffJs)
        && !/window\.fetch\s*=|XMLHttpRequest\.prototype/.test(sniffJs));
    check('the sniff caps what one frame sends', /n >= \$MAX_PER_FRAME/.test(sniffJs));
    check('the sniff runs in every frame of the isolated world, only where the WebView supports it',
      /JS_INJECTION_IN_FRAME_AND_WORLD/.test(viewKt) && /addJavaScriptOnEvent\(w, StreamSniff\.SCRIPT, WebViewCompat\.INJECTION_EVENT_DOCUMENT_START, rules, world\)/.test(viewKt)
        && /addWebMessageListener\(w, StreamSniff\.WORLD_OBJECT, rules, world\)/.test(viewKt));
    check('sniffed items are tagged and logged without their query', /"stream-sniff"/.test(viewKt) && /FoundClassifier\.forLog\(url\)/.test(viewKt));
  }

  {
    const tray = read('components/browser/FoundTray.tsx');
    const br = read('app/browser.tsx');
    check('tray has a Clear action wired to the screen', /onClear/.test(tray) && /onClear=\{/.test(br));
    check('tray has a per-item remove wired to the screen', /onRemove/.test(tray) && /onRemove=\{/.test(br));
    check('remove button has a 44px target', /hitSlop/.test(tray) && /44|touch\.min/.test(tray));
    check('Clear label comes from copy', /foundTray\./.test(tray) && /foundTray/.test(read('constants/copy.ts')));
  }

  console.log('navigation resets the list');
  const onA = [mk('a'), mk('b')];
  const onB = [mk('c', { pageUrl: 'https://site.test/b' })];
  check('a new document drops the old page’s files', f.pruneToPage([...onA, ...onB], 'https://site.test/b').map((i) => i.id).join() === 'c');
  check('same document keeps everything', f.pruneToPage(onA, 'https://site.test/a').length === 2);
  check('a hash change is the same document', f.pruneToPage(onA, 'https://site.test/a#part2').length === 2);
  check('a query change is a new document', f.pruneToPage(onA, 'https://site.test/a?p=2').length === 0);
  check('about:blank clears nothing mid-load', f.pruneToPage(onA, 'about:blank').length === 2 && f.pruneToPage(onA, '').length === 2);
  {
    const br = read('app/browser.tsx');
    check('the screen prunes on page change', /pruneToPage\(/.test(br));
    check('Clear survives a #fragment change', f.isNewDocument('https://site.test/a', 'https://site.test/a#t=5') === false);
    check('Clear survives the blank gap during a load', f.isNewDocument('https://site.test/a', 'about:blank') === false && f.isNewDocument('https://site.test/a', '') === false);
    check('another path or query is a new document', f.isNewDocument('https://site.test/a', 'https://site.test/b') && f.isNewDocument('https://site.test/a', 'https://site.test/a?ep=2'));
    check('the screen forgets cleared files only on a new document', /if \(movedDocument\) d\.dismissed = new Set\(\)/.test(br));
  }

  console.log('page titles');
  {
    const direct = mk('pl', { stream: 'hls', ext: 'm3u8', name: 'x.m3u8', url: 'https://mux.test/x/x.m3u8', pageUrl: 'https://mux.test/x/x.m3u8', pageTitle: '' });
    const other = mk('o', { pageUrl: 'https://old.test/ep2', pageTitle: 'Old Episode 2' });
    const filled = f.fillPageTitle([direct, other], 'https://mux.test/x/x.m3u8', 'Mux test stream');
    check('a late title names the files of that page', filled[0].pageTitle === 'Mux test stream');
    const sn = f.mergeFound([], [mk('sn', { stream: 'hls', ext: 'txt', name: 'deeznuts.txt', kind: 'video', url: 'https://cdnx.test/s/deeznuts.txt', pageUrl: 'https://animex.test/watch/1', pageTitle: '', source: 'stream-sniff' })]);
    check('a stream named after the site takes the title when it arrives', sn[0].name === 'animex.test' && f.fillPageTitle(sn, 'https://animex.test/watch/1', 'Dandadan Episode 3 - AnimeX')[0].name === 'Dandadan Episode 3 - AnimeX');
    check('a real playlist name survives a late title', f.fillPageTitle([direct], direct.pageUrl, 'Mux test stream')[0].name === 'x.m3u8');
    check('another page\'s files keep their own title', filled[1].pageTitle === 'Old Episode 2');
    check('a title never replaces a usable one', f.fillPageTitle([other], 'https://old.test/ep2', 'Something else')[0].pageTitle === 'Old Episode 2');
    check('an address-like title is not used', f.fillPageTitle([direct], direct.pageUrl, direct.pageUrl)[0].pageTitle === '');
    const same = [other];
    check('nothing to fill returns the same list', f.fillPageTitle(same, 'https://old.test/ep2', 'x y') === same);
    check('the screen fills titles when a load ends', /fillPageTitle\(/.test(read('app/browser.tsx')));
    const kt = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/MaglevBrowserView.kt');
    check('a playlist opened directly is its own page, with no inherited title', /val pageUrl = if \(mainFrame\) url else curUrl/.test(kt) && /val pageTitle = if \(mainFrame\) "" else curTitle/.test(kt));
    check('the old page\'s title is not used until the new one arrives', /curTitle = if \(titleStale\) "" else liveTitle/.test(kt));
  }

  console.log('rows that look alike');
  {
    const hls = (over) => mk('h', { stream: 'hls', ext: 'm3u8', url: 'https://cdnx.test/uwu/v1.abc', height: null, ...over });
    check('an unknown-quality stream shows its host', f.streamHostLabel(hls({})) === 'cdnx.test');
    check('a stream with a quality does not', f.streamHostLabel(hls({ height: 1080 })) === '');
    check('a file never shows a host', f.streamHostLabel(mk('m', { url: 'https://cdn.test/a.mp4' })) === '');
  }

  console.log('size probe');
  check('timeout is short and set', s.PROBE_TIMEOUT_MS > 0 && s.PROBE_TIMEOUT_MS <= 10000);
  check('concurrency is capped at a small number', s.PROBE_CONCURRENCY >= 1 && s.PROBE_CONCURRENCY <= 4);
  check('probe skips local network hosts', !s.isProbeable('http://192.168.1.4/x.mp4') && !s.isProbeable('http://localhost/x') && !s.isProbeable('http://10.0.0.2/x') && !s.isProbeable('ftp://a.test/x') && s.isProbeable('https://cdn.test/x.mp4'));

  const resp = (status, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null } });
  {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push(init.method + (init.headers.Range ? ' ' + init.headers.Range : '')); return resp(200, { 'content-length': '4096' }); };
    check('HEAD content-length', (await s.fetchContentLength('https://cdn.test/a.mp4', {}, fetchImpl)) === 4096 && calls.join() === 'HEAD');
  }
  {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push(init.method);
      return init.method === 'HEAD' ? resp(405) : resp(206, { 'content-range': 'bytes 0-0/9000', 'content-length': '1' });
    };
    check('HEAD fails, ranged GET reads the total from Content-Range', (await s.fetchContentLength('https://cdn.test/a.mp4', {}, fetchImpl)) === 9000 && calls.join() === 'HEAD,GET');
  }
  {
    const fetchImpl = async (url, init) => (init.method === 'HEAD' ? resp(405) : resp(200, { 'content-length': '777' }));
    check('a 200 to a ranged GET means no range support: never the body length of one byte', (await s.fetchContentLength('https://cdn.test/a.mp4', {}, fetchImpl)) === 777);
  }
  {
    const fetchImpl = async () => resp(200, {});
    check('no length anywhere is null, not 0', (await s.fetchContentLength('https://cdn.test/a.mp4', {}, fetchImpl)) === null);
  }
  {
    const fetchImpl = async () => resp(200, { 'content-length': '0' });
    check('zero length is unknown', (await s.fetchContentLength('https://cdn.test/a.mp4', {}, fetchImpl)) === null);
  }
  {
    const fetchImpl = async () => { throw new Error('network'); };
    check('network error is null', (await s.fetchContentLength('https://cdn.test/a.mp4', {}, fetchImpl)) === null);
  }
  {
    const fetchImpl = (url, init) => new Promise((_, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); });
    const t0 = Date.now();
    const p = s.createSizeProber({ timeoutMs: 60 });
    const v = await p.run('k', () => s.fetchContentLength('https://cdn.test/slow.mp4', {}, fetchImpl, 60));
    check('a hanging request gives up at the timeout', v === null && Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  }
  {
    let live = 0, peak = 0;
    const p = s.createSizeProber({ concurrency: 2, timeoutMs: 1000 });
    const task = async () => { live++; peak = Math.max(peak, live); await sleep(15); live--; return 10; };
    await Promise.all(Array.from({ length: 8 }, (_, i) => p.run('u' + i, task)));
    check('never more than the cap in flight', peak === 2, `peak ${peak}`);
  }
  {
    let n = 0;
    const p = s.createSizeProber({ concurrency: 2, timeoutMs: 1000 });
    const task = async () => { n++; return 42; };
    const [a, b] = await Promise.all([p.run('same', task), p.run('same', task)]);
    const c = await p.run('same', task);
    check('one request per URL, shared and cached', n === 1 && a === 42 && b === 42 && c === 42);
    check('cache is readable without a request', p.peek('same') === 42 && p.peek('other') === undefined);
  }
  {
    const p = s.createSizeProber({ concurrency: 1, timeoutMs: 1000 });
    await p.run('bad', async () => null);
    let n = 0;
    await p.run('bad', async () => { n++; return null; });
    check('an unknown answer is cached too (no hammering a server that will not say)', n === 0);
  }

  console.log('stream estimate');
  const v = (o) => ({ id: 'x', height: null, width: null, bandwidth: 0, codecs: null, estBytes: null, audio: 'muxed', ...o });
  check('largest quality estimate, flagged as an estimate', JSON.stringify(s.streamEstimate([v({ height: 480, estBytes: 100 }), v({ height: 1080, estBytes: 900 })])) === JSON.stringify({ bytes: 900, height: 1080 }));
  check('no estimate in the manifest is null', s.streamEstimate([v({ height: 480 })]) === null && s.streamEstimate([]) === null);
  {
    const src = read('components/browser/useFoundSize.ts');
    check('streams are probed through the engine, not guessed', /probeStream/.test(src) && /streamEstimate\(/.test(src));
  }

  console.log('default filenames from webpage title');
  const U = 'https://site.test/v/1';
  const title = (t, url = U) => d.usablePageTitle(t, url);
  const found = (a) => d.preferredFoundFileName({ pageUrl: U, ...a });
  check(
    'usablePageTitle drops empty and raw WebView URL titles',
    title('') === '' && title(U) === '' && title('http://site.test/v/1') === '' && title('site.test/v/1') === '' && title('about:blank', 'about:blank') === '',
  );
  check(
    'usablePageTitle drops challenge, generic, host and symbol-only titles',
    title('Just a moment...') === '' && title('Attention Required! | Cloudflare') === '' && title('Checking your browser') === ''
      && title('Loading') === '' && title('Redirecting...') === '' && title('Home') === '' && title('Download') === ''
      && title('Untitled') === '' && title('site.test') === '' && title('www.site.test') === '' && title('site') === ''
      && title('\u{1F3AC}\u{1F3AC}') === '',
  );
  check(
    'usablePageTitle cleans unsafe characters and turns a " | Site" tail into " - Site"',
    title('Live: News / Ep 4?') === 'Live_ News _ Ep 4_' && title('Mountain Dawn | Site') === 'Mountain Dawn - Site',
  );
  check(
    'stream name: the captured page title wins over the current tab, the stream title and the manifest name',
    d.preferredStreamName({ pageTitle: 'Other Tab', pageUrl: 'https://b.test/', itemPageTitle: 'Sunset', itemPageUrl: 'https://a.test/w', probeTitle: 'Dash Title', itemName: 'master.m3u8' }) === 'Sunset',
  );
  check(
    'stream name: the current tab title is used only while the tab is still on the stream page',
    d.preferredStreamName({ pageTitle: 'Live Page', pageUrl: 'https://a.test/w', itemPageTitle: 'https://a.test/w', itemPageUrl: 'https://a.test/w', itemName: 'master.m3u8' }) === 'Live Page'
      && d.preferredStreamName({ pageTitle: 'Other Tab', pageUrl: 'https://b.test/', itemPageTitle: '', itemPageUrl: 'https://a.test/w', probeTitle: 'Dash Title', itemName: 'master.m3u8' }) === 'Dash Title'
      && d.preferredStreamName({ pageTitle: 'Other Tab', pageUrl: 'https://b.test/', itemPageTitle: 'a.test/w', itemPageUrl: 'https://a.test/w', itemName: 'stream.mpd' }) === 'stream',
  );
  check(
    'placeholder names take the page title and the file extension',
    found({ pageTitle: 'Mountain Dawn 4K', itemName: 'video.mp4' }) === 'video.mp4'
      && found({ pageTitle: 'Mountain Dawn 4K', itemName: 'download.mp4' }) === 'Mountain Dawn 4K.mp4'
      && found({ pageTitle: 'Mountain Dawn 4K', probeName: '550e8400-e29b-41d4-a716-446655440000.mp4' }) === 'Mountain Dawn 4K.mp4'
      && found({ pageTitle: 'Mountain Dawn 4K', probeName: 'a1b2c3d4e5f67890a1b2c3d4e5f67890.jpg' }) === 'Mountain Dawn 4K.jpg'
      && found({ pageTitle: 'Mountain Dawn 4K', probeName: '1x1.gif' }) === 'Mountain Dawn 4K.gif',
  );
  check(
    'real names are kept: dates, numbers, versions, release names and a server name',
    ['20240501.pdf', '10432.pdf', '2024-05-01.csv', '1732800000.webp', 'Setup2024Release.exe', 'ubuntu-24.04.iso', 'video.mp4', 'image.png', 'a.zip', 'Big_Buck_Bunny_360_10s_1MB.mp4']
      .every((n) => found({ pageTitle: 'Mountain Dawn 4K', probeName: n }) === n),
  );
  check(
    'extension: no doubling, no script or numeric extension, MIME fills a missing one',
    found({ pageTitle: 'report.pdf', itemName: 'download.pdf' }) === 'report.pdf'
      && found({ pageTitle: 'Annual Report', itemName: 'download.php', mime: 'application/pdf' }) === 'Annual Report.pdf'
      && found({ pageTitle: 'Annual Report', itemName: 'file.5' }) === 'Annual Report'
      && found({ pageTitle: 'Annual Report', itemName: 'download', mime: 'application/pdf; charset=binary' }) === 'Annual Report.pdf',
  );
  check(
    'a bare name that is kept takes the type\'s extension, never a second one',
    found({ probeName: 'video', mime: 'video/mp2t' }) === 'video.ts'
      && found({ probeName: 'abc123', mime: 'video/quicktime' }) === 'abc123.mov'
      && found({ probeName: '動画', mime: 'audio/aac' }) === '動画.aac'
      && found({ probeName: 'song', mime: 'audio/wav; x=1' }) === 'song.wav'
      && found({ probeName: 'a8f3k2', mime: 'image/avif' }) === 'a8f3k2.avif'
      && found({ probeName: 'video.mp4', mime: 'video/webm' }) === 'video.mp4'
      && found({ probeName: 'video', mime: 'application/octet-stream' }) === 'video'
      && found({ probeName: 'clip', mime: 'text/plain' }) === 'clip'
      && found({ probeName: 'clip', mime: 'Text/CSV; charset=utf-8' }) === 'clip'
      && found({ probeName: 'video', itemName: 'clip.mp4' }) === 'clip.mp4',
  );
  check(
    'playlists are found by type or by the end of the path',
    d.playlistKind('application/vnd.apple.mpegurl', 'https://a.test/x') === 'hls'
      && d.playlistKind('application/x-mpegURL; charset=utf-8', null) === 'hls'
      && d.playlistKind('application/dash+xml', 'https://a.test/x') === 'dash'
      && d.playlistKind(null, 'https://a.test/hls/master.m3u8?t=1') === 'hls'
      && d.playlistKind('text/plain', 'https://a.test/v/manifest.mpd#x') === 'dash'
      && d.playlistKind('video/mp4', 'https://a.test/a.mp4') === null,
  );
  check(
    'a junk title keeps the file\'s own name',
    found({ pageTitle: 'Just a moment...', itemName: 'download.mp4' }) === 'download.mp4'
      && found({ pageTitle: 'https://site.test/v/1', probeName: 'video.mp4' }) === 'video.mp4',
  );
  check(
    'isSameUrl ignores scheme, www, query and a trailing slash only',
    d.isSameUrl('https://www.a.test/f.zip/', 'http://a.test/f.zip?x=1') && !d.isSameUrl('https://a.test/1.zip', 'https://a.test/') && !d.isSameUrl('', ''),
  );

  console.log('torrent links');
  {
    const t = await import('../components/browser/torrentLink.ts');
    check(
      'a torrent is found by address, file name or type',
      t.isTorrentDownload({ url: 'https://a.test/x.iso.torrent?k=1' })
        && t.isTorrentDownload({ url: 'https://a.test/get?id=7', name: 'Ubuntu.TORRENT' })
        && t.isTorrentDownload({ url: 'https://a.test/get?id=7', mime: 'application/x-bittorrent; charset=binary' })
        && !t.isTorrentDownload({ url: 'https://a.test/page?f=x.torrent', mime: 'text/html' })
        && !t.isTorrentDownload({ url: 'https://a.test/a.zip', name: 'a.zip', mime: 'application/zip' }),
    );
    check('a sign-in page is not taken for a torrent', t.looksLikeTorrentFile(new TextEncoder().encode('d8:announce3:abce')) && !t.looksLikeTorrentFile(new TextEncoder().encode('<html>')));
    const h = t.torrentFetchHeaders({ Cookie: 'a=1', Referer: 'https://a.test/', 'User-Agent': 'UA' });
    check('the fetch carries the page cookie, referer and agent', h.Cookie === 'a=1' && h.Referer === 'https://a.test/' && h['User-Agent'] === 'UA');
    const b = read('app/browser.tsx');
    const a = read('app/add-torrent.tsx');
    check(
      'a tapped torrent opens Add torrent, falling back to the save sheet',
      /isTorrentDownload\(t\)/.test(b) && /pathname: '\/add-torrent'/.test(b) && /if \(!path\) \{\s*setTarget\(t\)/.test(b),
    );
    check(
      'Add torrent removes the cached file and offers to keep the .torrent',
      /removeCachedTorrent\(p\)/.test(a) && /torrentLinkCopy\.saveFile/.test(a),
    );
    check('the cache handoff is not in the route (no file path ownership from a link)', !/tempFile/.test(a) && !/tempFile/.test(b));
    check('leaving the browser cancels a pending torrent read and drops its file', /pendingTorrent\.current\?\.abort\(\)/.test(b) && /ctl\.signal\.aborted/.test(b) && /removeCachedTorrent\(path\)/.test(b));
    const enc = (u8) => new Uint8Array(u8);
    const stream = (chunks) => ({ body: { getReader() { let i = 0; return { read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => { i = chunks.length; } }; } } });
    check('a body under the cap is read whole', (await t.readCappedBody(stream([enc([100, 1]), enc([2, 3])]), 8)).length === 4);
    check('a body over the cap is dropped without a length header', (await t.readCappedBody(stream([enc(5), enc(5)]), 8)) === null);
    check('a body that cannot be streamed is refused', (await t.readCappedBody({ body: null }, 8)) === null);
    check('only files inside the cache folder count', t.isInsideDir('/c/cache/a.torrent', '/c/cache/') && !t.isInsideDir('/c/cache/../x/a.torrent', '/c/cache') && !t.isInsideDir('/c/cache', '/c/cache') && !t.isInsideDir('/other/a', '/c/cache'));
  }

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nall ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
