#!/usr/bin/env node
// Sort downloads into subfolders by type (#225 Steps 2–6):
// config sanitization, live apply, backup/restore, preview wiring, row/detail fallback copy, Rust & Kotlin contracts.
// Needs Node 22.18+ (imports TypeScript sources directly via type stripping).
process.removeAllListeners('warning');

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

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

async function main() {
  const {
    DEFAULT_SORT_BY_TYPE,
    DEFAULT_SORT_FOLDERS,
    SORT_CATEGORY_IDS,
    cleanSortFolderName,
    sanitizeSortByType,
    validateSortFolderRename,
  } = await import('../modules/maglev-engine/src/sortFolders.ts');
  const { DEFAULT_SETTINGS } = await import('../modules/maglev-engine/src/MaglevSettings.types.ts');
  const { migrateSettings } = await import('../modules/maglev-engine/src/MaglevSettingsStore.ts');
  const { toNativeConfig, restartReasons } = await import('../modules/maglev-engine/src/toNativeConfig.ts');
  const { stripDeviceBound } = await import('../utils/backup/format.ts');
  const { buildBackup } = await import('../utils/backup/export.ts');
  const { parseBackup } = await import('../utils/backup/migrate.ts');
  const { restoreBackup } = await import('../utils/backup/import.ts');
  const {
    buildSavePreview,
    categoryIdForFolder,
    largestSelectedFileName,
    rootFolderLeaf,
  } = await import('../utils/sortDestination.ts');
  const { downloadStatus } = await import('../utils/downloadCopy.ts');
  const { torrentStatus } = await import('../components/transfers/model.ts');
  const { backupCopy, sortByTypeCopy } = await import('../constants/copy.ts');

  console.log('1. Folder sanitization & rename validation');
  check('default sortByType is off with 7 defaults', DEFAULT_SORT_BY_TYPE.enabled === false && SORT_CATEGORY_IDS.length === 7);
  check('cleanSortFolderName strips slashes, dots, control chars', cleanSortFolderName(' ../.hidden:Films* ') === 'hiddenFilms');
  check('validateSortFolderRename rejects empty', validateSortFolderRename('videos', '   ', DEFAULT_SORT_FOLDERS).reason === 'empty');
  const collide = validateSortFolderRename('videos', 'music', DEFAULT_SORT_FOLDERS);
  check('validateSortFolderRename rejects case-insensitive collision', !collide.ok && collide.reason === 'taken' && collide.takenBy === 'music');
  const renameOk = validateSortFolderRename('videos', 'Films', DEFAULT_SORT_FOLDERS);
  check('validateSortFolderRename accepts valid unique name', renameOk.ok && renameOk.name === 'Films');

  console.log('2. Settings migration, toNativeConfig & live apply');
  const sDefault = migrateSettings({});
  check('migrateSettings defaults sortByType off', sDefault.storage.sortByType.enabled === false && sDefault.storage.sortByType.folders.videos === 'Videos');
  const sDup = migrateSettings({
    storage: {
      sortByType: {
        enabled: true,
        folders: { videos: 'Music', music: 'Music', documents: '', archives: 'Archives', apps: 'Apps', images: 'Images', other: 'Other' },
      },
    },
  });
  check(
    'migrateSettings resets colliding/empty names without losing distinct folders',
    sDup.storage.sortByType.enabled === true &&
      sDup.storage.sortByType.folders.videos === 'Videos' &&
      sDup.storage.sortByType.folders.music === 'Music' &&
      sDup.storage.sortByType.folders.documents === 'Documents',
  );
  const sCustom = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  sCustom.storage.sortByType = { enabled: true, folders: { ...DEFAULT_SORT_FOLDERS, videos: 'Films' } };
  const n1 = toNativeConfig(DEFAULT_SETTINGS);
  const n2 = toNativeConfig(sCustom);
  check('toNativeConfig maps sort_by_type', n2.sort_by_type.enabled === true && n2.sort_by_type.folders.videos === 'Films');
  check('sort_by_type changes apply live with zero restartReasons', restartReasons(n1, n2).length === 0);

  console.log('3. Backup & restore round-trip');
  const stripped = stripDeviceBound(sCustom);
  check('stripDeviceBound keeps sortByType across phones', stripped.storage.sortByType.enabled === true && stripped.storage.sortByType.folders.videos === 'Films');
  const baseExport = async (settings) =>
    buildBackup({
      appVersion: '1.3.0',
      now: () => 1700000000,
      settings,
      readPref: () => null,
      torrents: [],
      downloads: [],
      torrentData: async () => null,
    });
  const pre14 = await baseExport(DEFAULT_SETTINGS);
  delete pre14.settings.storage.sortByType;
  const parsedOld = parseBackup(JSON.stringify(pre14));
  check('pre-1.4 backup gets default sortByType without reset notice', parsedOld.ok && !parsedOld.backup.resetSortFolders && parsedOld.backup.settings.storage.sortByType.enabled === false);

  const badBackup = await baseExport(sCustom);
  badBackup.settings.storage.sortByType.folders.music = 'films';
  const parsedBad = parseBackup(JSON.stringify(badBackup));
  check('bad backup resets colliding folder and records resetSortFolders', parsedBad.ok && parsedBad.backup.resetSortFolders?.includes('music') && parsedBad.backup.settings.storage.sortByType.folders.music === 'Music');
  let restoredSettings = null;
  const restoreRes = await restoreBackup(parsedBad.backup, new Set(['settings']), {
    currentSettings: DEFAULT_SETTINGS,
    applySettings: (s) => { restoredSettings = s; },
    applyPref: () => {},
    folderExists: async () => true,
    addTorrent: async () => ({ ok: true, id: '1' }),
    addDownload: async () => ({ ok: true, id: '1' }),
    startTorrent: async () => {},
    startDownload: async () => {},
  });
  check('restoreResult carries resetSortFolders and approved copy', restoreRes.resetSortFolders.length === 1 && backupCopy.sortFoldersReset(['Music']).includes('Music went back to its default'));
  check('restored settings applied sortByType safely', restoredSettings?.storage.sortByType.folders.music === 'Music' && restoredSettings?.storage.sortByType.folders.videos === 'Films');

  console.log('4. Preview & fallback UI helpers');
  const stUnusable = {
    path: '/storage/emulated/0/Download/Maglev',
    fallback: false,
    safLost: false,
    typeFolders: [{ id: 'videos', name: 'Films', usable: false }],
  };
  const pSorted = buildSavePreview({
    sortEnabled: true,
    customFolderLabel: null,
    isStagingRoot: false,
    previewFolder: 'Videos',
    storageStatus: null,
    rootDisplay: '/storage/emulated/0/Download/Maglev',
  });
  check('Add download preview shows Download/Maglev/Videos + Sorted by type', pSorted.destination === 'Download/Maglev/Videos' && pSorted.note === sortByTypeCopy.preview.sortedByType);

  const pPicked = buildSavePreview({
    sortEnabled: true,
    customFolderLabel: '/storage/emulated/0/Movies/Custom',
    previewFolder: 'Videos',
    storageStatus: null,
    rootDisplay: '/storage/emulated/0/Download/Maglev',
  });
  check('Custom folder wins and says picked as-is', pPicked.destination === 'Movies/Custom' && pPicked.note === sortByTypeCopy.preview.pickedAsIs);

  const pStaging = buildSavePreview({
    sortEnabled: true,
    customFolderLabel: null,
    isStagingRoot: true,
    previewFolder: 'Videos',
    storageStatus: null,
    rootDisplay: 'PickedFolder',
  });
  check('Staging root shows Copied here when finished', pStaging.destination === 'PickedFolder/Videos' && pStaging.note === sortByTypeCopy.preview.sortedCopiedWhenDone);

  const pTorrent = buildSavePreview({
    sortEnabled: true,
    customFolderLabel: null,
    previewFolder: 'Videos',
    storageStatus: null,
    rootDisplay: '/storage/emulated/0/Download/Maglev',
    torrentSubfolder: 'Night.Shift.S01',
    largestFileName: 'ep01.mkv',
  });
  check('Torrent preview shows subfolder + largest file note', pTorrent.destination === 'Download/Maglev/Videos/Night.Shift.S01' && pTorrent.note === 'Sorted by type. The largest file you ticked decides: ep01.mkv.');

  const pUnknown = buildSavePreview({
    sortEnabled: true,
    customFolderLabel: null,
    previewFolder: null,
    storageStatus: null,
    rootDisplay: '/storage/emulated/0/Download/Maglev',
  });
  check('Unknown type shows Picked when it starts', pUnknown.destination === 'Download/Maglev' && pUnknown.note === sortByTypeCopy.preview.pickedWhenItStarts);

  const pUnusable = buildSavePreview({
    sortEnabled: true,
    customFolderLabel: null,
    previewFolder: 'Films',
    storageStatus: stUnusable,
    rootDisplay: '/storage/emulated/0/Download/Maglev',
  });
  check('Known unusable folder falls back cleanly on Add screen', pUnusable.unusableFallback && pUnusable.destination === 'Download/Maglev' && pUnusable.note === "The Films folder can't be used, so this goes to Maglev.");

  check('categoryIdForFolder reverse maps custom folder names', categoryIdForFolder({ ...DEFAULT_SORT_FOLDERS, videos: 'Films' }, 'Films') === 'videos');
  check('largestSelectedFileName breaks ties toward first file', largestSelectedFileName([{ path: 'a.mp4', length: 10 }, { path: 'b.mp3', length: 10 }], new Set([0, 1]), (i) => i) === 'a.mp4');
  check('rootFolderLeaf extracts leaf name', rootFolderLeaf('/storage/emulated/0/Download/Maglev') === 'Maglev');

  console.log('5. Transfer row status & copy');
  const dlRow = downloadStatus(
    {
      id: 'd1',
      urlDisplay: 'https://example.com/a.mp4',
      name: 'a.mp4',
      state: 'finished',
      pausedBy: null,
      size: 1024,
      downloaded: 1024,
      downBps: 0,
      eta: -1,
      segmentsActive: 0,
      downLimitBps: 0,
      resumable: true,
      folder: '/storage/emulated/0/Download/Maglev',
      addedAt: 0,
      error: null,
      notice: null,
      stalled: false,
      sortedInto: 'Videos',
      sortFallback: true,
    },
    undefined,
    {},
    { rootName: 'Maglev' },
  );
  check('Finished link download fallback status shows Saved to root', dlRow.lead === 'Done · Saved to the Maglev folder');
  const torRow = torrentStatus(
    {
      state: 'COMPLETED',
      pausedBy: null,
      error: null,
      downloadSpeedBytes: 0,
      uploadSpeedBytes: 0,
      downloadedBytes: 1024,
      totalSizeBytes: 1024,
      includedBytes: 1024,
      progressPercent: 100,
      etaSeconds: -1,
      moveProgress: null,
      resolvingSecs: null,
      peersTotal: 0,
      sortFallback: true,
    },
    '—',
    {},
    { rootName: 'Maglev' },
  );
  check('Completed torrent fallback status shows Saved to root', torRow.lead === 'Done · Saved to the Maglev folder');

  console.log('6. Layer & UI wiring');
  const configRs = read('native/maglev-core/src/config.rs');
  const relocateRs = read('native/maglev-core/src/relocate.rs');
  const engineRs = read('native/maglev-core/src/engine.rs');
  const driverRs = read('native/maglev-core/src/http_dl/driver.rs');
  const hostKt = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt');
  const safKt = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/storage/SafStorageManager.kt');
  const storageScreen = read('app/settings/storage.tsx');
  const renameSheet = read('components/settings/RenameTypeFolderSheet.tsx');
  const saveToRow = read('components/browser/SaveToRow.tsx');
  const dlDetail = read('app/download/[id].tsx');
  const torDetail = read('app/torrent/[id].tsx');

  check('Rust config defines SortByTypeConfig + sort_by_type', /pub sort_by_type: SortByTypeConfig/.test(configRs));
  check('Rust relocate handles non-ENOSPC fallback cleanly', /pub fn resolve_type_subfolder/.test(relocateRs) && /raw_os_error\(\), Some\(28\) \| Some\(122\)/.test(relocateRs));
  check('Rust engine fixes torrent sort folder before add', /resolve_type_subfolder/.test(engineRs) && /sorted_into/.test(engineRs));
  check('Rust driver fixes HTTP sort folder at add or first probe', /finalize_pending_sort/.test(driverRs) && /sorted_into/.test(driverRs));
  check('Kotlin EngineHost probes typeFolders + handles SAF sortInto', /probeTypeFolders/.test(hostKt) && /prepareSubfolderInTree/.test(safKt) && /fellBackToRoot/.test(safKt));
  check('Settings > Storage renders Sort by type toggle, Type folders, unwritable banner & Rename sheet', /sortByTypeCopy\.toggle/.test(storageScreen) && /RenameTypeFolderSheet/.test(storageScreen) && /validateSortFolderRename/.test(renameSheet));
  check('SaveToRow uses pickFolder (never pickDownloadFolder) for one download', /pickFolder\(\)/.test(saveToRow) && !/pickDownloadFolder/.test(saveToRow));
  check('Detail screens render fallback Banner from sortByTypeCopy', /sortByTypeCopy\.detailBanner\.title/.test(dlDetail) && /sortByTypeCopy\.detailBanner\.title/.test(torDetail));
  check('fileKind.ts untouched check: no sortByType imports inside fileKind.ts', !/sortByType|sortFolders/.test(read('utils/fileKind.ts')));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
