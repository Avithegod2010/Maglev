#!/usr/bin/env node
/**
 * Add-flow wording and folder contract.
 *
 * Maglev adds torrents AND plain links, so the generic entry screen must not call itself
 * "Add torrent", the field must not hint a magnet only, add-download must let the user pick the
 * folder (DownloadOptions.folder defaults to the active target in EngineHost.addDownload), and the
 * empty Transfers screen and clipboard chip must speak about links too.
 */
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const { readRustModule } = require('./lib/rust-module');

let failed = 0;
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failed++;
}

const addTorrent = read('app', 'add-torrent.tsx');
const addDownload = read('app', 'add-download.tsx');
const empty = read('components', 'transfers', 'TeachingEmptyState.tsx');
const chip = read('components', 'transfers', 'ClipboardChip.tsx');
const copy = read('constants', 'copy.ts');
const fab = read('components', 'FloatingActionButton.tsx');

const inputStart = addTorrent.indexOf('// ---------- Input');
const inputBlock = inputStart >= 0 ? addTorrent.slice(inputStart) : addTorrent.slice(-2500);
check('entry screen is titled "Add a link"', /<Screen title=\{params\.multiple \? addMenu\.multipleTitle : 'Add a link'\}/.test(inputBlock));
check('entry screen is not titled "Add torrent"', !/<Screen title="Add torrent"/.test(inputBlock));
check('input label is "Link" and the help names videos, pages, files and torrents', /label="Link"/.test(addTorrent) && /: 'A video, web page, file, magnet or \.torrent link'\}/.test(addTorrent) && !addTorrent.includes('info hash"'));
check('placeholder is not a magnet URI', !/placeholder="magnet:/.test(addTorrent) && /placeholder="Paste a link"/.test(addTorrent));
check('Open .torrent file is kept', addTorrent.includes('Open .torrent file'));

check('add-download has a Save to row', addDownload.includes('Save to'));
check('add-download can change the folder', /maglevEngine\.pickFolder\(\)/.test(addDownload) && /Change/.test(addDownload));
check('add-download keeps 44px row', /touch\.min/.test(addDownload));

check('empty state copy mentions links and torrents', /Nothing downloading/.test(copy) && /link/i.test(copy.match(/none:\s*\{[^}]*\}/)[0]) && /torrent/i.test(copy.match(/none:\s*\{[^}]*\}/)[0]));  // 0.15: new title
// 0.15: Search and Browser are now always-shown tiles (required props), not optional quiet buttons.
check('empty state offers Search and Browser tiles', /onSearch:/.test(empty) && /onBrowse:/.test(empty) && /title="Search"/.test(empty) && /title="Browser"/.test(empty));
check('empty state tiles are wired to Search and Browser', /onPress=\{onSearch\}/.test(empty) && /onPress=\{onBrowse\}/.test(empty));
check('clipboard copy works for any link', /Add the link you copied/.test(copy) && !/Magnet link in clipboard/.test(copy));
check('clipboard chip can show the link host', /link\?:\s*string/.test(chip) && /new URL|host/i.test(chip));
check('FAB label mentions link and torrent', /Add a link or torrent/.test(fab));

// Add multiple links: the + menu row, the paste box and the review list.
const indexTabs = read('app', '(tabs)', 'index.tsx');
const links = read('app', 'add-links.tsx');
check('+ menu has Add multiple links and opens the paste box', /multipleTitle: 'Add multiple links'/.test(copy) && /onAddMultiple=\{\(\) => router\.push\(\{ pathname: '\/add-torrent', params: \{ multiple: '1' \} \}\)\}/.test(indexTabs));
check('paste box counts links, offers Review and Import a .txt file', /Import a \.txt file/.test(copy) && /linkBatchCopy\.review\(found\.length\)/.test(addTorrent) && /type: \['text\/plain'\]/.test(addTorrent) && /MAX_TEXT_BYTES/.test(addTorrent));
check('review list is a screen and routes engine-first', /name="add-links"/.test(read('app', '_layout.tsx')) && /AddLinksScreen/.test(links));
check('every addable kind can be ticked and the options sheet is there', !/ADDABLE/.test(links) && /linkQueueStart/.test(links) && /router\.dismissTo\('\/'\)/.test(links) && !/linkQueueUndo/.test(links) && /pickFolderForThisDownload/.test(links) && /mobileDataCountLine/.test(links));
check('the review list reads a shared list by id', /linkShareTake/.test(links) && /MAX_TEXT_BYTES/.test(links));
check('a second share while the review list is open replaces the list, not ignored', /if \(taken\.current === token\) return/.test(links) && !/if \(taken\.current\) return/.test(links) && /if \(taken\.current !== token\) return;/.test(links) && /\[params\.batch, params\.file\]\)/.test(links));
const queueKt = read('modules', 'maglev-engine', 'android', 'src', 'main', 'java', 'com', 'maglev', 'engine', 'videosites', 'PlaylistQueue.kt');
check('batch: an entry cut off at adding waits for Wi-Fi like a waiting one', /NETWORK_WAITS = setOf\("waiting", "adding"\)/.test(queueKt) && /optString\("result"\) in NETWORK_WAITS && BatchRules\.needsNetwork/.test(queueKt));
const hostKt = read('modules', 'maglev-engine', 'android', 'src', 'main', 'java', 'com', 'maglev', 'engine', 'EngineHost.kt');
check('batch: every .torrent source (http, https, content, file) is read once and that copy is hashed and added', /fun fetchTorrentOnce\(source: String\): Pair<String, Map<String, Any\?>\?> = localizeSource\(source\)/.test(hostKt) && /if \(!TorrentFetcher\.isWeb\(source\)\) return source to null/.test(hostKt) && /fun isWeb\(source: String\)[^\n]*http:\/\//.test(read('modules', 'maglev-engine', 'android', 'src', 'main', 'java', 'com', 'maglev', 'engine', 'util', 'TorrentFetcher.kt')) && /local != url && EngineHost\.isTempCopy\(url\)/.test(queueKt));
check('batch: a fetched .torrent link goes through the saved SOCKS5 proxy, and an unreadable proxy fails the fetch', /TorrentFetcher\.socksFrom\(config\["proxy_url"\] as\? String\)/.test(hostKt) && /savedConfig\(\) \?: return source to Json\.failure/.test(hostKt) && /if \(badProxy != null\) return source to badProxy/.test(hostKt) && /openConnection\(socks\.proxy\)/.test(read('modules', 'maglev-engine', 'android', 'src', 'main', 'java', 'com', 'maglev', 'engine', 'util', 'TorrentFetcher.kt')));
check('batch: a magnet with percent-encoded colons still yields its hash', /xt=urn\(\?::\|%3A\)btih\(\?::\|%3A\)/.test(read('modules', 'maglev-engine', 'android', 'src', 'main', 'java', 'com', 'maglev', 'engine', 'share', 'ShareClassify.kt')));
check('batch: a file link is never matched against the shortened saved link', !/url_display/.test(queueKt.slice(queueKt.indexOf('private fun claimLink'), queueKt.indexOf('private fun adoptByMark'))));
check('batch: Undo deletes a torrent\'s files only when none was on disk before the add', /deleteTorrent\(target, withFiles\)/.test(queueKt) && /torrentFilesOurs\(row: Map<String, Any\?>\?\): Boolean = row\?\.get\("files_were_there"\) == false/.test(queueKt) && /m\.files_were_there = Some\(were_there\)/.test(readRustModule('native/maglev-core/src/engine.rs')));
check('batch: Undo keeps a video file the engine only reused (kept, not fetched)', /removeDownload\(target, withFiles\)/.test(queueKt) && /downloadFilesOurs\(row: Map<String, Any\?>\?\): Boolean = row\?\.get\("kept_existing"\) != true/.test(queueKt) && /r\.kept_existing = true;/.test(readRustModule('native/maglev-core/src/http_dl/driver/existing_run.rs')) && /"kept_existing": r\.kept_existing/.test(readRustModule('native/maglev-core/src/http_dl/driver/actions.rs')));
check('result cards above the list scroll inside a capped height', /<ScrollView[^>]*maxHeight/.test(read('components', 'transfers', 'VideoWorkBanners.tsx')));
check('a finished batch line offers no Dismiss while Undo is offered', /onDismiss=\{canUndo \? undefined : \(\) => void dismiss\(q\.id\)\}/.test(read('components', 'transfers', 'VideoWorkBanners.tsx')));
check('batch results: a link that is no file and no video says so', /item\.code === 'NOT_A_FILE_NO_VIDEO'\) \? BC\.notAFile/.test(read('app', 'choose-videos.tsx')) && /"NOT_A_FILE_NO_VIDEO"/.test(queueKt));
check('review rows are at least 64 tall and never use a side stripe', /minHeight: 64/.test(links) && !/borderLeft|borderRight|borderStart/.test(links));

async function finder() {
  const { extractLinks, linkKeys, matchTransfers, MAX_LINKS } = await import('../utils/linkBatch.ts');
  const { putLinkBatch, takeLinkBatch } = await import('../utils/linkBatchHandoff.ts');
  const assert = require('assert');
  // One fixture for both parsers: LinkFinderTest.kt reads the same file.
  const vectors = JSON.parse(read('utils', 'linkBatch.fixture.json'));
  for (const v of vectors) {
    let ok = true;
    try { assert.deepStrictEqual(linkKeys(v.text), v.keys); } catch { ok = false; }
    check(`finder: ${v.label}`, ok, JSON.stringify(linkKeys(v.text)));
  }
  check('Kotlin finder test reads the shared fixture', /linkBatch\.fixture\.json/.test(read('modules', 'maglev-engine', 'android', 'src', 'test', 'java', 'com', 'maglev', 'engine', 'share', 'LinkFinderTest.kt')));
  const kinds = (t) => extractLinks(t).map((l) => l.kind).join(',');
  check('kinds', kinds('https://www.youtube.com/watch?v=x https://192.168.1.2/a.mkv https://e.com/a.torrent https://e.com/s.m3u8 https://e.com/f.zip https://e.com/r https://www.youtube.com/playlist?list=PL590L5WQmH8fJ54F369BLDSqIwcs-TCfs ftp://x/y') === 'video,own_network,torrent_file,stream,file,link,playlist,unsupported', kinds('https://www.youtube.com/watch?v=x https://192.168.1.2/a.mkv https://e.com/a.torrent https://e.com/s.m3u8 https://e.com/f.zip https://e.com/r https://www.youtube.com/playlist?list=PL590L5WQmH8fJ54F369BLDSqIwcs-TCfs ftp://x/y'));
  check('local names are listed but not ticked', kinds('http://nas/a.zip https://my.lan/b http://host.home.arpa/x http://pc.localdomain/y') === 'own_network,own_network,own_network,own_network');
  check('a trailing dot, shared and multicast addresses are local too', kinds('http://nas./a.zip http://box.local./b.zip http://100.64.1.2/c.zip http://239.1.1.1/d.zip https://example.com./e.zip') === 'own_network,own_network,own_network,own_network,file', kinds('http://nas./a.zip http://box.local./b.zip http://100.64.1.2/c.zip http://239.1.1.1/d.zip https://example.com./e.zip'));
  const v6 = 'http://[::ffff:192.168.1.1]/a.zip http://[::0001]/b.zip http://[64:ff9b::a00:1]/c.zip http://[fe80::1%25wlan0]/d.zip http://192.168.1/e.zip http://3232235777/f.zip http://0x7f.1/g.zip http://%31%39%32.168.1.1/h.zip http://[::ffff:8.8.8.8]/i.zip http://[2606:4700::1111]/j.zip http://8.8.8.8/k.zip';
  check('every spelling of a local address the URL reader accepts is local', kinds(v6) === 'own_network,own_network,own_network,own_network,own_network,own_network,own_network,own_network,file,file,file', kinds(v6));
  const parens = `https://example.com/a${')'.repeat(200000)}`;
  const tp = Date.now();
  check('a link followed by 200,000 closing brackets is trimmed quickly', linkKeys(parens)[0] === 'example.com/a' && Date.now() - tp < 500);
  check('a service picked on the paste screen goes with the list', /const via = pickedRef\.current \|\| effChoice !== 'maglev' \? effChoice : undefined/.test(addTorrent) && /params\.via/.test(links));
  check('the review never shows a raw info hash and holds magnets back when a service is saved', !/slice\(0, 12\)/.test(links) && /serviceOn && magnet/.test(links) && /TORRENT_KINDS[^\n]*'torrent_file'/.test(links) && /extractLinks\(clip\)\.length >= 2/.test(addTorrent));
  const two = extractLinks('https://a.example/x\nhttps://a.example/x?utm_source=q');
  check('a repeated link shows once with a count', two.length === 1 && two[0].times === 2);
  check('a bare hash starts unticked, a magnet ticked', extractLinks('0123456789abcdef0123456789abcdef01234567')[0].ticked === false && extractLinks('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567')[0].ticked === true);
  const f = extractLinks('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567\nhttps://example.com/a.zip\nhttps://example.com/b.zip');
  const have = matchTransfers(f, ['0123456789ABCDEF0123456789abcdef01234567'], [{ urlDisplay: 'https://example.com/a.zip' }]);
  check('Already in Transfers matches a torrent id, never a shortened display link', have.size === 1 && have.has(f[0].key) && !have.has(f[1].key));
  const fin = extractLinks('https://example.com/10Mb.dat\nhttps://example.com/other.dat');
  const finHave = matchTransfers(fin, [], [{ state: 'finished', urlDisplay: 'https://example.com/10Mb.dat' }]);
  check('a finished download marks its link Already in Transfers', finHave.size === 1 && finHave.has(fin[0].key));
  check('an unfinished download of the same link is not marked by the finished rule', matchTransfers(fin, [], [{ state: 'downloading', urlDisplay: 'https://example.com/10Mb.dat' }]).size === 0);
  const v = extractLinks('https://youtu.be/dQw4w9WgXcQ\nhttps://www.youtube.com/watch?v=other');
  const vHave = matchTransfers(v, [], [{ pageUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', urlDisplay: 'x' }]);
  check('a video page matches a saved page link', vHave.size === 1 && vHave.has(v[0].key));
  const big = Array.from({ length: 534 }, (_, i) => `https://example.com/f${i}.zip`).join('\n');
  const t0 = Date.now();
  check('534 links are found in well under a second', extractLinks(big).length === 534 && Date.now() - t0 < 500 && MAX_LINKS === 500);
  const { buildQueueEntries, isSafeShareId } = await import('../utils/linkBatch.ts');
  const entries = buildQueueEntries(extractLinks('0123456789abcdef0123456789abcdef01234567\nhttps://e.com/a.torrent\nmagnet:?xt=urn:btih:89abcdef0123456789abcdef0123456789abcdef\nhttps://www.youtube.com/watch?v=x\nhttps://e.com/s.m3u8\nhttps://e.com/f.zip\nhttps://e.com/r\nhttps://www.youtube.com/playlist?list=PL590L5WQmH8fJ54F369BLDSqIwcs-TCfs\nftp://x/y'));
  check('entries: a hash goes as a magnet, a .torrent link as a torrent', entries[0].kind === 'torrent' && entries[0].url === 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567' && entries[1].kind === 'torrent' && entries[1].url === 'https://e.com/a.torrent');
  check('entries: the other kinds go as they are and unaddable kinds are left out', entries.map((e) => e.kind).join(',') === 'torrent,torrent,torrent,video,stream,file,link');
  const many = Array.from({ length: 534 }, (_, i) => ({ url: `https://example.com/f${i}.zip`, key: `k${i}`, kind: 'file' }));
  const named = buildQueueEntries([{ url: 'https://e.com/f.zip', key: 'k', kind: 'file' }, { url: 'https://e.com/g.zip', key: 'g', kind: 'file' }], (l) => (l.key === 'k' ? '  f.zip ' : ''));
  check('entries: each carries the name the row shows, trimmed, and none when the name is empty', named[0].title === 'f.zip' && !('title' in named[1]) && buildQueueEntries([{ url: 'https://e.com/f.zip', key: 'k', kind: 'file' }], () => 'x'.repeat(500))[0].title.length === 200);
  check('entries: never more than 500', buildQueueEntries(many).length === 500);
  check('a share id may only hold letters, digits, - and _', isSafeShareId('ab_C-9') && !isSafeShareId('../x') && !isSafeShareId('a b') && !isSafeShareId('') && !isSafeShareId('a'.repeat(65)));

  const { batchUndoWindowMs, setRecommendedUndoTimeout, BATCH_UNDO_BASE_MS } = await import('../utils/undoWindow.ts');
  check('the batch Undo window is at least 8 s and follows a longer accessibility timeout', batchUndoWindowMs() >= 8000 && BATCH_UNDO_BASE_MS >= 8000 && (setRecommendedUndoTimeout(20000), batchUndoWindowMs() === 20000) && (setRecommendedUndoTimeout(null), batchUndoWindowMs() === 8000));

  // The route file is TSX, which plain node can't load, so its pattern is cut out of the source and run.
  const intent = read('app', '+native-intent.tsx');
  const pat = /const shared = (\/.*\/i)\.exec\(raw\);/.exec(intent);
  const sharedRe = pat ? eval(pat[1]) : /$^/;
  const route = (raw) => { const m = sharedRe.exec(raw); return m ? (isSafeShareId(m[1]) ? `/add-links?file=${m[1]}` : '/') : null; };
  check('native intent maps maglev://add-links?file=<id> to the review list, safe ids only', !!pat && /isSafeShareId\(shared\[1\]\)/.test(intent) && route('maglev://add-links?file=ab12_-X') === '/add-links?file=ab12_-X' && route('/add-links?file=ab12') === '/add-links?file=ab12' && route('maglev://add-links?file=..%2Fx') === '/' && route('maglev://add-links?file=a/b') === '/' && route('maglev://other?file=ab') === null);

  const { MaglevMockEngine } = await import('../modules/maglev-engine/src/MaglevMockEngine.ts');
  const eng = new MaglevMockEngine();
  const started = await eng.linkQueueStart({ title: 'Links', paused: false, quality: 'best', entries: [{ kind: 'file', url: 'https://example.com/a.zip' }, { kind: 'video', url: 'https://www.youtube.com/watch?v=x' }] });
  const listed = started.ok ? (await eng.videoWorkList()).queues.find((q) => q.id === started.id) : null;
  check('mock batch adds files, counts them and lists as a batch', started.ok && listed && listed.batch === true && listed.counts.added === 1 && listed.counts.failed === 1 && listed.entries.length === 0 && eng.downloads.snapshots().length === 1 && eng.downloads.snapshots()[0].origin === `${started.id}:e0`);
  const got = started.ok ? await eng.linkQueueGet(started.id) : null;
  check('linkQueueGet returns the entries with their kinds', got && got.ok && got.queue.entries.length === 2 && got.queue.entries[0].kind === 'file' && got.queue.entries[0].result === 'added');
  const undone = started.ok ? await eng.linkQueueUndo(started.id) : null;
  const again = started.ok ? await eng.linkQueueUndo(started.id) : null;
  const after = started.ok ? await eng.linkQueueGet(started.id) : null;
  check('mock Undo removes what the batch added, twice is fine', undone.ok && again.ok && eng.downloads.snapshots().length === 0 && after.queue.state === 'undone' && after.queue.entries[0].result === 'removed');

  const id = putLinkBatch(f);
  check('the handoff is one-time', takeLinkBatch(id) === f && takeLinkBatch(id) === null);
}

// Link recognised: the line under the Add a link field, from the link alone.
async function recognised() {
  const { recognisedLink } = await import('../utils/linkRecognised.ts');
  check('recognised: a YouTube watch link', recognisedLink('https://www.youtube.com/watch?v=abc123') === 'YouTube video');
  check('recognised: an Instagram post', recognisedLink('https://www.instagram.com/p/C1a2b3c4d5/') === 'Instagram post');
  check('recognised: a JioSaavn song', recognisedLink('https://www.jiosaavn.com/song/kesariya/ABC123') === 'JioSaavn song');
  check('recognised: any other site names its host', recognisedLink('https://releases.ubuntu.com/24.04/a.iso') === 'Link to releases.ubuntu.com');
  check('recognised: a link without a scheme still counts', recognisedLink('youtu.be/dQw4w9WgXcQ') === 'YouTube video');
  check('recognised: a channel page is just a link to the site', recognisedLink('https://www.youtube.com/@someone') === 'Link to youtube.com');
  check('recognised: empty, text and magnets say nothing', recognisedLink('') === null && recognisedLink('hello world') === null && recognisedLink('magnet:?xt=urn:btih:abc') === null && recognisedLink('foo') === null);
  check('recognised: Add a link shows it as the field help', /help=\{recognised \? recognisedCopy\.line\(recognised\) : undefined\}/.test(fs.readFileSync('app/add-download.tsx', 'utf8')));
  check('recognised: Type a link (add-torrent) shows it too, with the kinds list when nothing is recognised', /: recognised \? recognisedCopy\.line\(recognised\) : '/.test(read('app/add-torrent.tsx')) && /help=\{params\.multiple \? 'One link on each line/.test(read('app/add-torrent.tsx')));
  check('Back during the button settle is not followed by a jump to Transfers', /await settleMorph\(\);\s*if \(leftRef\.current\) return;/.test(read('app/add-download.tsx')) && /await settleMorph\(\);\s*if \(leftRef\.current\) return;/.test(read('app/download-options.tsx')));
}

finder().then(recognised).then(() => {
  if (failed) {
    console.log(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nall add-flow checks passed');
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
