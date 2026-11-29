#!/usr/bin/env node
// Admission vectors. The same fixture drives the Kotlin port.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  const { admit, pendingNeedOf } = await import('../utils/admission.ts');
  const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'admission-vectors.json'), 'utf8'));
  check('at least 10 vectors', vectors.length >= 10, String(vectors.length));
  for (const v of vectors) {
    // A vector gives either a ready pendingNeed or the torrents and link downloads it is computed from.
    let pendingNeed = v.pendingNeed;
    if (pendingNeed === undefined) {
      const downloads = v.downloads.map((d) => ({
        state: d.state,
        size: d.size,
        downloaded: d.downloaded,
        error: d.errorCode ? { code: d.errorCode, httpStatus: d.httpStatus } : null,
        stream: d.stream ? {} : null,
      }));
      pendingNeed = pendingNeedOf(v.torrents, downloads);
      check(`${v.name}: pendingNeed is ${v.expectPendingNeed}`, pendingNeed === v.expectPendingNeed, String(pendingNeed));
    }
    const out = admit({
      freeBytes: v.freeBytes,
      pendingNeed,
      stagingFactor: v.stagingFactor,
      selectionBytes: v.selectionBytes,
    });
    check(`${v.name} -> ${v.expect}`, out.result === v.expect, `got ${out.result}, need ${out.need}, budget ${out.budget}`);
  }
  const one = admit({ freeBytes: 10 * 1024 ** 3, pendingNeed: 0, stagingFactor: 1, selectionBytes: 1024 ** 3 });
  check('budget is free - pending - 200 MB', one.budget === 10 * 1024 ** 3 - 200 * 1024 ** 2, String(one.budget));
  check('leftAfter is budget - need', one.leftAfter === one.budget - one.need, String(one.leftAfter));

  // Add-preview caption: the numbers must add up for a reader.
  const { admissionCaption } = await import('../utils/admissionCopy.ts');
  const MB = 1024 ** 2;
  const tight = admit({ freeBytes: 2252 * MB, pendingNeed: 1400 * MB, stagingFactor: 1, selectionBytes: 11 * MB });
  const cap = admissionCaption(tight, 1400 * MB);
  check('tight with pending downloads says "after your other downloads finish"', /free after your other downloads finish/.test(cap || ''), String(cap));
  check('tight caption names the pending need and the 200 MB margin', /1\.4 GB still to come/.test(cap || '') && /200 MB kept spare/.test(cap || ''), String(cap));
  const tightAlone = admit({ freeBytes: 1000 * MB, pendingNeed: 0, stagingFactor: 1, selectionBytes: 100 * MB });
  check('tight without pending downloads does not mention them', !/other downloads/.test(admissionCaption(tightAlone, 0) || ''));
  // Doesn't fit: one number, the space to free, never a "free" figure (Maglev keeps part of the phone's free space,
  // so a "free" figure disagrees with Android's Settings). Seen on a phone: "Needs 123 MB, 242 MB free" refused a
  // 123 MB torrent, because the shown figure left out what the other downloads still needed.
  const no = admit({ freeBytes: 500 * MB, pendingNeed: 100 * MB, stagingFactor: 1, selectionBytes: 900 * MB });
  check('doesnt fit says how much to free and why', admissionCaption(no, 100 * MB) === 'Free up 700 MB to download this. Your other downloads are using the rest.', String(admissionCaption(no, 100 * MB)));
  const { noSpaceBody, shortfallBytes } = await import('../utils/admissionCopy.ts');
  const held = admit({ freeBytes: 2765 * MB, pendingNeed: 1400 * MB, stagingFactor: 1, selectionBytes: 1500 * MB });
  const heldBody = noSpaceBody(held, 1400 * MB);
  check('no-space body with other downloads: space to free, then the reason', heldBody === 'Free up 335 MB to download this. Your other downloads are using the rest.', heldBody);
  check('freeing the shortfall makes it fit', admit({ freeBytes: 2765 * MB + shortfallBytes(held), pendingNeed: 1400 * MB, stagingFactor: 1, selectionBytes: 1500 * MB }).result !== 'DoesntFit');
  const alone = admit({ freeBytes: 1000 * MB, pendingNeed: 0, stagingFactor: 1, selectionBytes: 900 * MB });
  const aloneBody = noSpaceBody(alone, 0);
  check('no-space body alone: only the space to free', aloneBody === 'Free up 100 MB to download this.', aloneBody);
  const hair = admit({ freeBytes: 1000 * MB, pendingNeed: 0, stagingFactor: 1, selectionBytes: 800 * MB + 1 });
  check('the shortfall rounds up to a whole MB', shortfallBytes(hair) === MB, String(shortfallBytes(hair)));
  check('no "free" figure in a no-space line', !/ free\b/.test(heldBody + aloneBody));
  // The app judges space with the storage rule's reserve, as the share card does (seen on a phone: the card asked
  // to free 4.4 GB and Add torrent 3.6 GB for the same torrent, 824 MiB apart).
  const { admissionFree } = await import('../utils/admission.ts');
  const GiB = 1024 * MB;
  check('admissionFree takes off the reserve admission does not keep (1 GiB cap less 200 MB)', admissionFree({ freeBytes: 3 * GiB, totalBytes: 231 * GiB }) === 3 * GiB - (GiB - 200 * MB));
  check('admissionFree on a small volume uses the 500 MiB floor', admissionFree({ freeBytes: 2 * GiB, totalBytes: 16 * GiB }) === 2 * GiB - 300 * MB);
  check('admissionFree never goes negative', admissionFree({ freeBytes: 500 * MB, totalBytes: 231 * GiB }) === 0);
  check('admissionFree uses the smaller of folder and SAF target', admissionFree({ freeBytes: 5 * GiB, targetFreeBytes: 2 * GiB, totalBytes: 16 * GiB }) === 2 * GiB - 300 * MB);
  for (const f of ['app/add-torrent.tsx', 'app/(tabs)/search.tsx', 'utils/useDownloadAdmission.ts', 'utils/assistant/toolRunner.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(`${f}: admission gets admissionFree, not the raw free space`, /admissionFree\(/.test(src) && !/admit\(\{\s*freeBytes: Math\.min\(/.test(src) && (!f.includes('toolRunner') || /admit\(\{ freeBytes: s\.usableBytes/.test(src)));
  }
  const feed = fs.readFileSync(path.join(__dirname, '..', 'modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt'), 'utf8');
  check('feed admission takes off the storage reserve too', /StorageGuard\.shareCardFree\(free, /.test(feed));
  const hook = fs.readFileSync(path.join(__dirname, '..', 'utils', 'useDownloadAdmission.ts'), 'utf8');
  check('the admission hook returns the no-space body', /noSpaceBody\(/.test(hook));
  for (const f of ['app/add-download.tsx', 'components/browser/FoundDownload.tsx', 'components/browser/StreamSheet.tsx', 'components/browser/BatchSheet.tsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    check(`${f}: the space banner uses the hook's body, not the generic line`, /body=\{noSpace\}/.test(src) && !/notEnoughSpace\.body/.test(src));
  }
  // Admission counts link downloads: every caller must hand pendingNeedOf the downloads as well as the torrents.
  for (const f of ['app/add-torrent.tsx', 'app/(tabs)/search.tsx', 'components/transfers/lowSpace.ts', 'utils/useDownloadAdmission.ts', 'utils/assistant/toolRunner.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const calls = [...src.matchAll(/pendingNeedOf\(([\s\S]*?)\)\s*;?\s*$/gm)];
    const real = src.split('\n').filter((l) => /pendingNeedOf\(/.test(l) && !/^\s*(import|\/\/|\*)/.test(l));
    check(`${f}: calls pendingNeedOf`, real.length > 0 && calls.length > 0);
    check(`${f}: pendingNeedOf gets the downloads`, /pendingNeedOf\([^;]*downloads[^;]*\)/.test(src.replace(/\n/g, ' ')), f);
  }
  const lowSpaceSrc = fs.readFileSync(path.join(__dirname, '..', 'components', 'transfers', 'lowSpace.ts'), 'utf8');
  check('lowSpaceWarning takes the downloads', /lowSpaceWarning\([^)]*downloads/.test(lowSpaceSrc.replace(/\n/g, ' ')));
  const idxSrc = fs.readFileSync(path.join(__dirname, '..', 'app', '(tabs)', 'index.tsx'), 'utf8');
  check('Transfers tab passes the downloads to lowSpaceWarning', /lowSpaceWarning\([^;]*downloads[^;]*\)/.test(idxSrc.replace(/\n/g, ' ')));
  check('fits has no caption', admissionCaption(admit({ freeBytes: 50 * 1024 ** 3, pendingNeed: 0, stagingFactor: 1, selectionBytes: MB }), 0) === null);

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nadmission tests passed');
}
main();
