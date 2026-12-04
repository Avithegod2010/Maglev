#!/usr/bin/env node
// Feature 5: parts per link download. The pref (1, 2, 4 or 8, default 4) lives in utils/prefs/linkDownloads.ts,
// PartsSection renders it on Settings > Downloads, and add-download passes `segments` with every plain-file add.
// Streams (HLS/DASH) go through StreamSheet and get no parts control.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

const fs = require('fs');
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
  check('allowed values are 1, 2, 4, 8, 16', JSON.stringify([...P.PART_CHOICES]) === '[1,2,4,8,16]', JSON.stringify(P.PART_CHOICES));
  check('default is 8', P.DEFAULT_DOWNLOAD_PARTS === 8);
  check('fresh install reads 8', P.getLinkDownloadPrefs().downloadParts === 8);
  check('normalize keeps 1, 2, 4, 8 and 16', [1, 2, 4, 8, 16].every((n) => P.normalizeDownloadParts(n) === n));
  check('normalize rejects 3 and falls back to 8', P.normalizeDownloadParts(3) === 8);
  check('normalize rejects 17 and falls back to 8', P.normalizeDownloadParts(17) === 8);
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
  check('offers the PART_CHOICES values (1, 2, 4, 8, 16)', /PART_CHOICES\.map/.test(parts) && /PART_CHOICES/.test(read('utils/prefs/linkDownloads.ts')));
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
  check('the setting is pushed to Kotlin for adds with no JS', /setDownloadParts\(getLinkDownloadPrefs\(\)\.downloadParts\)/.test(read('context/SettingsContext.tsx')));
  const host = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt');
  check('Kotlin gives every add with no count the setting (Quick card, playlists, feeds)', /!opts\.containsKey\("segments"\)[\s\S]{0,120}QuickSharePrefs\.downloadParts\(c\)/.test(host));
  check('Kotlin reads 8 before the app has pushed one', /DEFAULT_DOWNLOAD_PARTS = 8/.test(read('modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickSharePrefs.kt')));
  check('the mock engine accepts 16 and refuses 17', /o\.segments > 16/.test(read('modules/maglev-engine/src/MaglevMockDownloads.ts')));
  const idx = await import('../utils/settingsIndex.ts');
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
