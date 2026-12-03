#!/usr/bin/env node
/**
 * Add-torrent file filter contract: case-insensitive path matching,
 * visible-scoped All/None selection preserving hidden picks, and screen wiring.
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${detail !== undefined ? ` (${JSON.stringify(detail)})` : ''}`);
  }
}

async function main() {
  const {
    filterTorrentFiles,
    selectVisibleFiles,
    deselectVisibleFiles,
    visibleSelectionFlags,
  } = await import(pathToFileURL(path.join(root, 'components/add/fileFilter.ts')).href);

  const files = [
    { index: 0, path: 'Show/Season 01/Episode 01.mkv', length: 1_000 },
    { index: 1, path: 'Show/Season 01/Episode 02.mkv', length: 2_000 },
    { index: 2, path: 'Show/Season 01/Episode 05.mkv', length: 3_000 },
    { index: 3, path: 'Show/Extras/Poster.jpg', length: 400 },
    { index: 4, path: 'Show/Subs/Episode 02.srt', length: 50 },
  ];

  console.log('fileFilter helpers');
  check('empty query returns exact array reference', filterTorrentFiles(files, '') === files);
  check('whitespace query returns exact array reference', filterTorrentFiles(files, '   \t ') === files);

  const ep2 = filterTorrentFiles(files, 'EPISODE 02');
  check(
    'case-insensitive filename match',
    ep2.length === 2 && ep2[0].index === 1 && ep2[1].index === 4,
    ep2.map((f) => f.index),
  );

  const extras = filterTorrentFiles(files, '  extras/ ');
  check('matches folder/subfolder and trims whitespace', extras.length === 1 && extras[0].index === 3);

  const ext = filterTorrentFiles(files, '.srt');
  check('matches extension substring', ext.length === 1 && ext[0].index === 4);

  const none = filterTorrentFiles(files, 'nonexistent');
  check('no match returns empty array', none.length === 0);

  // Issue #419 user workflow: None -> search "episode 02" -> All -> search "episode 05" -> All -> clear filter.
  let selected = new Set(files.map((f) => f.index));
  selected = deselectVisibleFiles(selected, filterTorrentFiles(files, ''));
  check('None on full list clears all selections', selected.size === 0);

  const visEp2 = filterTorrentFiles(files, 'episode 02');
  selected = selectVisibleFiles(selected, visEp2);
  check('All on first filter selects matching files only', selected.size === 2 && selected.has(1) && selected.has(4));

  const visEp5 = filterTorrentFiles(files, 'episode 05');
  selected = selectVisibleFiles(selected, visEp5);
  check(
    'All on second filter keeps first filter selections',
    selected.size === 3 && selected.has(1) && selected.has(2) && selected.has(4) && !selected.has(0) && !selected.has(3),
  );

  selected = deselectVisibleFiles(selected, filterTorrentFiles(files, '.srt'));
  check(
    'None while filtered removes only visible files and keeps hidden ones',
    selected.size === 2 && selected.has(1) && selected.has(2) && !selected.has(4),
  );

  check(
    'visibleSelectionFlags when all visible selected',
    JSON.stringify(visibleSelectionFlags(selected, filterTorrentFiles(files, 'Season 01/Episode 02'))) ===
      JSON.stringify({ allVisibleSelected: true, anyVisibleSelected: true }),
  );
  check(
    'visibleSelectionFlags when none visible selected',
    JSON.stringify(visibleSelectionFlags(selected, filterTorrentFiles(files, 'Extras'))) ===
      JSON.stringify({ allVisibleSelected: false, anyVisibleSelected: false }),
  );
  check(
    'visibleSelectionFlags when partially selected',
    JSON.stringify(visibleSelectionFlags(selected, filterTorrentFiles(files, 'Season 01'))) ===
      JSON.stringify({ allVisibleSelected: false, anyVisibleSelected: true }),
  );
  check(
    'visibleSelectionFlags when visible list is empty disables both All and None',
    JSON.stringify(visibleSelectionFlags(selected, [])) ===
      JSON.stringify({ allVisibleSelected: true, anyVisibleSelected: false }),
  );

  // 20,000-file performance test.
  const large = Array.from({ length: 20_000 }, (_, i) => ({
    index: i,
    path: `Archive/Part ${String(Math.floor(i / 100)).padStart(3, '0')}/Track_${i}.flac`,
    length: 1024,
  }));
  const t0 = Date.now();
  const hit = filterTorrentFiles(large, 'track_19999');
  const elapsed = Date.now() - t0;
  check(`20,000-file filter completes in < 250 ms (${elapsed} ms)`, elapsed < 250 && hit.length === 1 && hit[0].index === 19_999);

  console.log('\nadd-torrent screen wiring');
  const addTorrent = read('app/add-torrent.tsx');
  const copy = read('constants/copy.ts');

  check(
    'search TextField configured for multi-file torrents',
    /meta\.files\.length\s*>\s*1[\s\S]{0,200}<TextField\b[\s\S]{0,250}leadingIcon="search"[\s\S]{0,200}clearable[\s\S]{0,200}mono/.test(
      addTorrent,
    ),
  );
  check(
    'FlatList renders filtered visibleFiles and keeps taps while keyboard is open',
    /data=\{visibleFiles\}/.test(addTorrent) && /keyboardShouldPersistTaps="handled"/.test(addTorrent),
  );
  check(
    'scoped selection helpers and empty state wired',
    /filterTorrentFiles/.test(addTorrent) &&
      /selectVisibleFiles/.test(addTorrent) &&
      /deselectVisibleFiles/.test(addTorrent) &&
      /visibleSelectionFlags/.test(addTorrent) &&
      /empty\.addTorrent\.noMatchingFiles/.test(addTorrent) &&
      /noMatchingFiles:\s*\{\s*title:\s*'No files match'/.test(copy),
  );
  check('fileQuery resets when metadata clears or resolves', (addTorrent.match(/setFileQuery\(''\)/g) || []).length >= 3);

  console.log(failed === 0 ? '\nadd-file-filter: all checks passed' : `\nadd-file-filter: ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
