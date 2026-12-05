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
check('entry screen is titled "Add a link"', /<Screen title="Add a link"/.test(inputBlock));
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

// Link recognised: the line under the Add a link field, from the link alone.
(async () => {
  const { recognisedLink } = await import('../utils/linkRecognised.ts');
  check('recognised: a YouTube watch link', recognisedLink('https://www.youtube.com/watch?v=abc123') === 'YouTube video');
  check('recognised: an Instagram post', recognisedLink('https://www.instagram.com/p/C1a2b3c4d5/') === 'Instagram post');
  check('recognised: a JioSaavn song', recognisedLink('https://www.jiosaavn.com/song/kesariya/ABC123') === 'JioSaavn song');
  check('recognised: any other site names its host', recognisedLink('https://releases.ubuntu.com/24.04/a.iso') === 'Link to releases.ubuntu.com');
  check('recognised: a link without a scheme still counts', recognisedLink('youtu.be/dQw4w9WgXcQ') === 'YouTube video');
  check('recognised: a channel page is just a link to the site', recognisedLink('https://www.youtube.com/@someone') === 'Link to youtube.com');
  check('recognised: empty, text and magnets say nothing', recognisedLink('') === null && recognisedLink('hello world') === null && recognisedLink('magnet:?xt=urn:btih:abc') === null && recognisedLink('foo') === null);
  check('recognised: Add a link shows it as the field help', /help=\{recognised \? recognisedCopy\.line\(recognised\) : undefined\}/.test(fs.readFileSync('app/add-download.tsx', 'utf8')));
  check('recognised: Type a link (add-torrent) shows it too, with the kinds list when nothing is recognised', /help=\{recognised \? recognisedCopy\.line\(recognised\) : '/.test(read('app/add-torrent.tsx')));
  check('Back during the button settle is not followed by a jump to Transfers', /await settleMorph\(\);\s*if \(leftRef\.current\) return;/.test(read('app/add-download.tsx')) && /await settleMorph\(\);\s*if \(leftRef\.current\) return;/.test(read('app/download-options.tsx')));
})().then(() => { if (failed) process.exit(1); });

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall add-flow checks passed');
