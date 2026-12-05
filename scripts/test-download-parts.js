#!/usr/bin/env node
// Feature 5: parts per link download. The pref (1, 2, 4 or 8, default 4) lives in utils/prefs/linkDownloads.ts,
// PartsSection renders it on Settings > Downloads, and add-download passes `segments` with every plain-file add.
// Streams (HLS/DASH) go through StreamSheet and get no parts control.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

const fs = require('fs');
const { readRustModule } = require('./lib/rust-module');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  console.log('pref');
  const P = await import('../utils/prefs/linkDownloads.ts');
  check('allowed values are 1, 2, 4, 8, 16, 32', JSON.stringify([...P.PART_CHOICES]) === '[1,2,4,8,16,32]', JSON.stringify(P.PART_CHOICES));
  check('default is 8', P.DEFAULT_DOWNLOAD_PARTS === 8);
  check('fresh install reads 8', P.getLinkDownloadPrefs().downloadParts === 8);
  check('normalize keeps 1, 2, 4, 8, 16 and 32', [1, 2, 4, 8, 16, 32].every((n) => P.normalizeDownloadParts(n) === n));
  check('normalize rejects 3 and falls back to 8', P.normalizeDownloadParts(3) === 8);
  check('normalize rejects 17 and falls back to 8', P.normalizeDownloadParts(17) === 8);
  check('normalize rejects 33 and falls back to 8', P.normalizeDownloadParts(33) === 8);
  check('normalize rejects a string and falls back to 8', P.normalizeDownloadParts('8') === 8);
  check('normalize rejects null and falls back to 8', P.normalizeDownloadParts(null) === 8);
  check('normalize rejects 0 and falls back to 8', P.normalizeDownloadParts(0) === 8);
  check('update stores an allowed value', (P.updateLinkDownloadPrefs({ downloadParts: 16 }), P.getLinkDownloadPrefs().downloadParts === 16));
  check('update with a bad value is coerced to 8', (P.updateLinkDownloadPrefs({ downloadParts: 5 }), P.getLinkDownloadPrefs().downloadParts === 8));
  check('partsSegments carries the current setting', (P.updateLinkDownloadPrefs({ downloadParts: 2 }), P.partsSegments().segments === 2));
  // A stored explicit 4 stays 4: only an absent value takes the new default.
  const kv = await import('../utils/prefs/kv.ts');
  kv.kvSet('maglev.linkDownloads.prefs.v1', JSON.stringify({ downloadParts: 4 }));
  const Fresh = await import('../utils/prefs/linkDownloads.ts?stored-four');
  check('a stored 4 stays 4', Fresh.getLinkDownloadPrefs().downloadParts === 4);
  check('useLinkDownloadPrefs is exported', typeof P.useLinkDownloadPrefs === 'function');
  P.updateLinkDownloadPrefs({ downloadParts: 8 });

  console.log('PartsSection');
  const parts = read('components/settings/PartsSection.tsx');
  check('exports PartsSection', /export function PartsSection\(\s*\)/.test(parts));
  check('takes no props', /PartsSection\(\s*\)\s*\{/.test(parts));
  check('uses the Parts per download label', parts.includes('label="Parts per download"'));
  check('uses ChipGroup from SettingsParts', /ChipGroup/.test(parts) && /from '\.\/SettingsParts'/.test(parts));
  check('offers the PART_CHOICES values (1, 2, 4, 8, 16, 32)', /PART_CHOICES\.map/.test(parts) && /PART_CHOICES/.test(read('utils/prefs/linkDownloads.ts')));
  check('caption is the agreed copy', parts.includes('More parts can be faster. Some servers refuse many at once, and Maglev then uses one.'));
  check('caption is passed to ChipGroup', /caption=/.test(parts));
  check('writes through the pref hook updater', /useLinkDownloadPrefs\(\)/.test(parts) && /update\(\{ downloadParts: v \}\)/.test(parts));
  check('no hex colours outside constants', !/#[0-9a-fA-F]{3,8}\b/.test(parts));

  console.log('add-download');
  const add = read('app/add-download.tsx');
  check('imports the parts pref', /from '\.\.\/utils\/prefs\/linkDownloads'/.test(add));
  check('passes segments to startDownload', /startDownload\([\s\S]*?segments:/.test(add));
  check('segments comes from the effective parts value', /segments:\s*parts\b/.test(add) || /segments:\s*effectiveParts\b/.test(add));
  check('has a Parts label near the destination', /label="Parts"/.test(add));
  check('override chips come from PART_CHOICES', /\[1, 2, 4, 8\]|value: 1[\s\S]*value: 8/.test(add) || add.includes('PART_CHOICES'));
  check('stream path does not get a parts control', (() => {
    const streamStart = add.indexOf('<StreamSheet');
    const streamPart = streamStart >= 0 ? add.slice(streamStart, add.indexOf('/>', streamStart) + 2) : '';
    return streamStart >= 0 && !/segments|Parts/.test(streamPart);
  })());
  check('parts override defaults to the pref', /useLinkDownloadPrefs\(\)/.test(add));

  // 0.26: the engine splits downloads (#70), so Parts is shown and an add sends the chosen count (reality rule 6).
  console.log('parts reach the engine');
  check('no PARTS_ENABLED flag left', !('PARTS_ENABLED' in P) && !/PARTS_ENABLED/.test(add));
  check('default is 8 parts', P.DEFAULT_DOWNLOAD_PARTS === 8);
  check('add-download sends the override or the pref', /const parts: DownloadParts = partsOverride \?\? linkPrefs\.downloadParts;/.test(add) && /segments: parts/.test(add));
  check('add-download shows the Parts chips', /<ChipGroup label="Parts"/.test(add));
  check('Settings > Downloads shows PartsSection', /<PartsSection \/>/.test(read('app/settings/downloads.tsx')));
  check('main list row shows the parts count', /downloadParts === 1 \? '1 part'/.test(read('app/(tabs)/settings.tsx')));
  // Video-site and browser downloads take the same setting as link downloads.
  const opts = read('app/download-options.tsx');
  check('download options pass segments for a single file', /partsSegments\(\)/.test(opts) && /from '\.\.\/utils\/prefs\/linkDownloads'/.test(opts));
  check('download options keep joined pairs and streams without segments', /joined \? \{ parts: joined \}/.test(opts));
  check('browser found file passes segments', /\.\.\.partsSegments\(\)/.test(read('components/browser/FoundDownload.tsx')));
  // The batch helper names no count, so the Kotlin funnel below gives it the setting (it stays free of app imports).
  check('browser batch (startFound) leaves the count to Kotlin', !/segments/.test(read('components/browser/startFound.ts')));
  check('the setting is pushed to Kotlin for adds with no JS', /setDownloadParts\(p\.downloadParts\)/.test(read('context/SettingsContext.tsx')));
  const hostAll = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt');
  // Only link downloads read `segments` and `stream_chunks`, so the defaults must sit in addDownload, before its
  // native call. addTorrent hands them to the torrent engine, which ignores both.
  const addDl = hostAll.slice(hostAll.indexOf('fun addDownload('), hostAll.indexOf('NativeCore.nativeAddDownload('));
  const addTor = hostAll.slice(hostAll.indexOf('fun addTorrent('), hostAll.indexOf('NativeCore.nativeAddTorrent('));
  const host = addDl;
  check('addDownload body found before its native call', addDl.length > 0 && addDl.startsWith('fun addDownload('));
  check('addTorrent no longer gives the link-download defaults', addTor.length > 0 && !/QuickSharePrefs\.(downloadParts|streamChunks)/.test(addTor));
  check('Kotlin gives every add with no count the setting (Quick card, playlists, feeds)', /!opts\.containsKey\("segments"\)[\s\S]{0,120}QuickSharePrefs\.downloadParts\(c\)/.test(host));
  check('Kotlin reads 8 before the app has pushed one', /DEFAULT_DOWNLOAD_PARTS = 8/.test(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickSharePrefs.kt')));
  check('the mock engine accepts 32 and refuses 33', /o\.segments > 32/.test(read('modules/maglev-engine/src/MaglevMockDownloads.ts')));
  const idx = await import('../utils/settingsIndex.ts');
  check('Kotlin takes 1 to 32 parts and keeps 8 as the default', /DOWNLOAD_PARTS_RANGE = 1\.\.32/.test(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickSharePrefs.kt')));
  check('Rust takes 1 to 32 parts', /MAX_PARTS: u32 = 32/.test(read('native/maglev-core/src/http_dl/driver/segments.rs')) && /Use 1 to 32 connections/.test(readRustModule('native/maglev-core/src/http_dl/driver.rs')));

  // Video stream chunks: the stream twin of the Parts setting.
  console.log('stream chunks');
  check('stream chunk choices are 3, 6, 9, 12', JSON.stringify([...P.STREAM_CHUNK_CHOICES]) === '[3,6,9,12]');
  P.updateLinkDownloadPrefs({ downloadParts: 8, streamChunks: 6 });
  check('stream chunks default to 6', P.DEFAULT_STREAM_CHUNKS === 6 && P.getLinkDownloadPrefs().streamChunks === 6);
  check('normalize keeps 3, 6, 9 and 12', [3, 6, 9, 12].every((n) => P.normalizeStreamChunks(n) === n));
  check('normalize rejects 4, 13, 0, a string and null', [4, 13, 0, '6', null].every((v) => P.normalizeStreamChunks(v) === 6));
  check('update stores an allowed chunk count', (P.updateLinkDownloadPrefs({ streamChunks: 12 }), P.getLinkDownloadPrefs().streamChunks === 12));
  check('update with a bad chunk count is coerced to 6', (P.updateLinkDownloadPrefs({ streamChunks: 5 }), P.getLinkDownloadPrefs().streamChunks === 6));
  check('changing chunks leaves parts alone', (P.updateLinkDownloadPrefs({ downloadParts: 32, streamChunks: 9 }), P.getLinkDownloadPrefs().downloadParts === 32 && P.getLinkDownloadPrefs().streamChunks === 9));
  P.updateLinkDownloadPrefs({ downloadParts: 8, streamChunks: 6 });
  check('PartsSection offers the chunk choices with a plain label and caption', /STREAM_CHUNK_CHOICES\.map/.test(parts) && parts.includes('label="Video stream chunks at once"') && /update\(\{ streamChunks: v \}\)/.test(parts) && /uses more memory/.test(parts));
  check('both chip groups keep 44 dp targets', (parts.match(/minChipWidth=\{44\}/g) || []).length === 2);
  check('the chunk setting is pushed to Kotlin', /setStreamChunks\(p\.streamChunks\)/.test(read('context/SettingsContext.tsx')));
  check('Kotlin gives streams and joined pairs the chunk setting', /containsKey\("stream"\) \|\| opts\.containsKey\("parts"\)[\s\S]{0,160}QuickSharePrefs\.streamChunks\(c\)/.test(host));
  check('Kotlin reads 6 before the app has pushed one and takes 1 to 12', /DEFAULT_STREAM_CHUNKS = 6/.test(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickSharePrefs.kt')) && /STREAM_CHUNKS_RANGE = 1\.\.12/.test(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickSharePrefs.kt')));
  const sm = read('native/maglev-core/src/http_dl/stream/mod.rs');
  check('Rust: default 6 in flight, at most 12, 192 MiB hard cap', /DEFAULT_IN_FLIGHT: usize = 6/.test(sm) && /MAX_IN_FLIGHT: usize = 12/.test(sm) && /MAX_IN_FLIGHT_BYTES: u64 = 192 \* 1024 \* 1024/.test(sm));
  check('Rust: the byte cap scales by 16 MiB a chunk', /IN_FLIGHT_BYTES_PER_CHUNK: u64 = 16 \* 1024 \* 1024/.test(sm));
  check('settings search finds the chunk setting', idx.SETTINGS_INDEX.some((e) => e.id === 'downloads-stream-chunks' && e.title === 'Video stream chunks at once'));

  check('settings search has the Parts entry', idx.SETTINGS_INDEX.some((e) => e.id === 'downloads-parts'));

  if (failed) {
    console.log(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nall download-parts checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
