#!/usr/bin/env node
/**
 * Turns a checkout of Maglev into a rehearsal build that updates from a throwaway fork instead of Kaos599/Maglev,
 * so the whole update path (old app, signed manifest, pull, window) can be tried end to end without touching the
 * real releases. handbook/updater-rehearsal.md has the full procedure.
 *
 * It edits source files in place, so it works on any tree, including an old tag such as v1.1.2 that predates this
 * script: run it from a newer checkout with --root pointing at the old one. Every edit is a known line; if one is
 * missing the script stops and changes nothing, so a tree it doesn't understand is never half retargeted.
 *
 * What changes:
 *   - every update URL (utils/update, update/ReleasePicker.kt, update/UpdatePicker.kt) names the fork, and
 *     UpdatePicker.REPO_ID is the fork's repository id and UpdatePicker.REPO_SLUG its owner and name;
 *   - update/UpdateKeys.kt pins the rehearsal update keys (when the tree has the file);
 *   - update/ReleaseSigner.kt pins only the rehearsal signing certificate;
 *   - the app id becomes com.maglev.rehearsal ("Maglev Rehearsal"), so it installs next to the real app, never over
 *     it; the updater's package checks and the workflows' package checks follow;
 *   - a marker file, .rehearsal.json, records all of it.
 *
 * Fail-closed in both directions:
 *   - it refuses to retarget at Kaos599/Maglev or its repository id, inside GitHub Actions, or in a clone whose
 *     origin is Kaos599/Maglev;
 *   - `--refuse-in-release` is the release workflow's first check: in Kaos599/Maglev it fails when the marker exists
 *     or when any of the lines above differs from the real values, whoever changed them.
 *
 * Usage:
 *   node scripts/rehearsal-retarget.js --root <dir> --repo <owner>/<name> --repo-id <id> \
 *       --cert-sha256 <64 hex> --update-keys <main spki>,<backup spki> [--dry-run]
 *   node scripts/rehearsal-retarget.js --refuse-in-release
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REAL_REPO = 'Kaos599/Maglev';
const REAL_REPO_ID = '1441873455';
const REAL_CERT = 'c8e15bd47fb39fb2248d8b501a677e61be564d52ba535e31a1608564e35df3c4';
const REAL_APP_ID = 'com.maglev';
const SUFFIX = '.rehearsal';
const REHEARSAL_APP_ID = REAL_APP_ID + SUFFIX;
const MARKER = '.rehearsal.json';
const PLUGIN = 'plugins/withRehearsal.js';

const UPDATE_DIR = 'modules/maglev-engine/android/src/main/java/com/maglev/engine/update';
const F = {
  checkTs: 'utils/update/check.ts',
  indexTs: 'utils/update/index.ts',
  releasePicker: `${UPDATE_DIR}/ReleasePicker.kt`,
  updatePicker: `${UPDATE_DIR}/UpdatePicker.kt`,
  updateKeys: `${UPDATE_DIR}/UpdateKeys.kt`,
  releaseSigner: `${UPDATE_DIR}/ReleaseSigner.kt`,
  appUpdater: `${UPDATE_DIR}/AppUpdater.kt`,
  manifestJs: 'scripts/update-manifest.js',
  ciYml: '.github/workflows/ci.yml',
  releaseYml: '.github/workflows/release-apk.yml',
  appJson: 'app.json',
};

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) fail(`unexpected argument ${a}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (root, f) => fs.existsSync(path.join(root, f));

// ---------------------------------------------------------------------------------------------------------------
// The release workflow's guard

/** Lines that must hold their real values in Kaos599/Maglev. Each returns a problem or null. */
function realValueProblems(root) {
  const p = [];
  if (exists(root, MARKER)) p.push(`${MARKER} exists: this tree was retargeted at a rehearsal fork`);
  if (exists(root, PLUGIN)) p.push(`${PLUGIN} exists: this tree builds com.maglev.rehearsal`);
  const app = JSON.parse(read(root, F.appJson)).expo;
  if (app.android.package !== REAL_APP_ID) p.push(`app.json package is ${app.android.package}`);
  if ((app.plugins || []).some((x) => (Array.isArray(x) ? x[0] : x) === `./${PLUGIN}`)) p.push(`app.json loads ${PLUGIN}`);
  if (exists(root, F.updatePicker) && !new RegExp(`const val REPO_ID = ${REAL_REPO_ID}L\\b`).test(read(root, F.updatePicker))) {
    p.push(`UpdatePicker.REPO_ID is not ${REAL_REPO_ID}`);
  }
  // The github.com fallback builds its addresses from this slug, so it must name the real repository too.
  if (exists(root, F.updatePicker) && !read(root, F.updatePicker).includes(`const val REPO_SLUG = "${REAL_REPO}"`)) {
    p.push(`UpdatePicker.REPO_SLUG is not ${REAL_REPO}`);
  }
  for (const f of [F.checkTs, F.releasePicker]) {
    if (!read(root, f).includes(`api.github.com/repos/${REAL_REPO}/releases`)) p.push(`${f} does not read ${REAL_REPO}'s releases`);
  }
  // The manual path's releases page and the "installed by Maglev itself" check, which retargeting also edits.
  const index = read(root, F.indexTs);
  if (!index.includes(`github.com/${REAL_REPO}/releases`)) p.push(`${F.indexTs} does not link ${REAL_REPO}'s releases`);
  if (!index.includes(`installer !== '${REAL_APP_ID}'`)) p.push(`${F.indexTs} does not check for the ${REAL_APP_ID} installer`);
  if (!read(root, F.releaseSigner).includes(`"${REAL_CERT}"`)) p.push('ReleaseSigner.kt does not pin the release certificate');
  if (!read(root, F.appUpdater).includes(`private const val PACKAGE = "${REAL_APP_ID}"`)) p.push(`AppUpdater.PACKAGE is not ${REAL_APP_ID}`);
  return p;
}

function refuseInRelease() {
  const root = path.join(__dirname, '..');
  const repo = process.env.GITHUB_REPOSITORY || '';
  const repoId = process.env.GITHUB_REPOSITORY_ID || '';
  const real = repo === REAL_REPO || repoId === REAL_REPO_ID || (!repo && !repoId);
  const problems = realValueProblems(root);
  if (!real) {
    // A rehearsal fork releases its own retargeted tree on purpose.
    console.log(`${repo} is not ${REAL_REPO}: rehearsal releases are allowed here${problems.length ? ` (${problems.length} rehearsal changes found)` : ''}.`);
    return;
  }
  if (problems.length) fail(`not releasing a rehearsal build from ${REAL_REPO}: ${problems.join('; ')}`);
  console.log(`Not a rehearsal build: the updater points at ${REAL_REPO} (${REAL_REPO_ID}) and pins the release certificate.`);
}

// ---------------------------------------------------------------------------------------------------------------
// Retargeting

function originUrl(root) {
  try {
    return execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/**
 * Applies `edits` ([{ file, find: RegExp (global), replace, optional }]) to the tree in memory. Every edit of a file
 * that exists must match at least once; `optional` only allows the whole file to be absent.
 */
function plan(root, edits) {
  const files = new Map();
  const log = [];
  for (const e of edits) {
    if (!exists(root, e.file)) {
      if (e.optional) {
        log.push(`skip   ${e.file} (not in this tree)`);
        continue;
      }
      fail(`${e.file} is missing; this tree is not one the rehearsal knows`);
    }
    const before = files.has(e.file) ? files.get(e.file) : read(root, e.file);
    let n = 0;
    const after = before.replace(e.find, (...m) => {
      n++;
      if (typeof e.replace === 'function') return e.replace(...m);
      // A callback turns off String.replace's own $1/$& handling, so expand them here; without this a replacement
      // such as `$1com.maglev.rehearsal$2` was written into the workflows literally.
      return e.replace.replace(/\$(\d|&)/g, (tok, k) => (k === '&' ? m[0] : m[Number(k)] ?? tok));
    });
    if (n === 0) fail(`${e.file}: found nothing matching ${e.find}; this tree is not one the rehearsal knows`);
    files.set(e.file, after);
    log.push(`edit   ${e.file}: ${e.what} (${n}x)`);
  }
  return { files, log };
}

const PLUGIN_SOURCE = `// Rehearsal builds only (scripts/rehearsal-retarget.js): installs as com.maglev.rehearsal, "Maglev Rehearsal", next
// to the real app. The Kotlin namespace stays com.maglev; everything that names the package at run time reads
// context.packageName or \${applicationId}.
const MARKER = 'maglev-rehearsal-build';

function withRehearsal(config) {
  const { withAppBuildGradle } = require('expo/config-plugins');
  if (!String(config.name || '').endsWith(' Rehearsal')) config.name = \`\${config.name || 'Maglev'} Rehearsal\`;
  return withAppBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes(MARKER)) {
      c.modResults.contents += \`\\n// \${MARKER}\\nandroid {\\n    defaultConfig {\\n        applicationIdSuffix "${SUFFIX}"\\n    }\\n}\\n\`;
    }
    return c;
  });
}

module.exports = withRehearsal;
`;

function retarget(opts) {
  const root = path.resolve(typeof opts.root === 'string' ? opts.root : '.');
  const repo = String(opts.repo || '');
  const repoId = String(opts['repo-id'] || '');
  const cert = String(opts['cert-sha256'] || '').toLowerCase();
  const keys = String(opts['update-keys'] || '').split(',').map((k) => k.trim()).filter(Boolean);

  if (process.env.GITHUB_ACTIONS) fail('retargeting runs on your own computer, never in GitHub Actions');
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) fail('--repo must be <owner>/<name> of the rehearsal fork');
  if (repo.toLowerCase() === REAL_REPO.toLowerCase()) fail(`--repo is ${REAL_REPO}; a rehearsal never points at the real repository`);
  if (!/^\d+$/.test(repoId)) fail('--repo-id must be the fork\'s numeric id (gh api repos/<owner>/<name> --jq .id)');
  if (repoId === REAL_REPO_ID) fail(`--repo-id is ${REAL_REPO}'s id`);
  if (!/^[0-9a-f]{64}$/.test(cert)) fail('--cert-sha256 must be the rehearsal signing certificate\'s SHA-256, 64 hex digits');
  if (cert === REAL_CERT) fail('--cert-sha256 is the real release certificate; make a throwaway keystore for the rehearsal');
  if (keys.length !== 2 || keys[0] === keys[1] || keys.some((k) => !/^[A-Za-z0-9+/]+={0,2}$/.test(k))) {
    fail('--update-keys must be two different base64 SPKI public keys, main first, comma separated');
  }
  // GitHub matches owner and name in any case, so a clone of github.com/kaos599/maglev is the real repository too.
  // Anchored at the end of the URL: a rehearsal repository under the same owner (Kaos599/Maglev-rehearsal) is allowed.
  const realOrigin = new RegExp(`[/:]${REAL_REPO.replace('/', '\\/')}(\\.git)?\\/?$`, 'i');
  if (realOrigin.test(originUrl(root).trim())) fail(`${root}'s origin is ${REAL_REPO}; retarget only a clone of the rehearsal fork`);
  if (exists(root, MARKER)) fail(`${root} is already retargeted (${MARKER})`);

  const repoUrls = { find: new RegExp(REAL_REPO.replace('/', '\\/'), 'g'), replace: repo, what: `${REAL_REPO} → ${repo}` };
  const edits = [
    { file: F.checkTs, ...repoUrls },
    { file: F.indexTs, ...repoUrls },
    { file: F.indexTs, find: /installer !== 'com\.maglev'/g, replace: `installer !== '${REHEARSAL_APP_ID}'`, what: 'installer is Maglev itself' },
    { file: F.releasePicker, ...repoUrls },
    { file: F.updatePicker, ...repoUrls, optional: true, legacySlug: true },
    // Owner and name for the github.com fallback's addresses and release pages; REPO_ID alone covers only the API.
    { file: F.updatePicker, find: new RegExp(`const val REPO_SLUG = "${REAL_REPO.replace('/', '\\/')}"`, 'g'), replace: `const val REPO_SLUG = "${repo}"`, what: `REPO_SLUG → ${repo}`, optional: true },
    { file: F.updatePicker, find: new RegExp(`const val REPO_ID = ${REAL_REPO_ID}L`, 'g'), replace: `const val REPO_ID = ${repoId}L`, what: `REPO_ID → ${repoId}`, optional: true },
    {
      file: F.updateKeys,
      find: /(const val (MAIN|BACKUP)_SPKI_B64 = )(PLACEHOLDER|"[^"\n]*")/g,
      replace: (whole, lead, which) => `${lead}"${which === 'MAIN' ? keys[0] : keys[1]}"`,
      what: 'rehearsal update keys',
      optional: true,
    },
    {
      file: F.releaseSigner,
      find: /(val RELEASE_CERTS: Set<String> = setOf\()[^)]*(\))/g,
      replace: (whole, open, close) => `${open}\n        "${cert}",\n    ${close}`,
      what: 'rehearsal signing certificate',
    },
    { file: F.appUpdater, find: /private const val PACKAGE = "com\.maglev"/g, replace: `private const val PACKAGE = "${REHEARSAL_APP_ID}"`, what: 'package check' },
    { file: F.manifestJs, find: /'com\.maglev'/g, replace: `'${REHEARSAL_APP_ID}'`, what: 'manifest package check', optional: true },
    { file: F.manifestJs, find: /not com\.maglev`/g, replace: `not ${REHEARSAL_APP_ID}\``, what: 'manifest package message', optional: true },
    { file: F.ciYml, find: /^(\s*WANT_PKG=)com\.maglev$/gm, replace: `$1${REHEARSAL_APP_ID}`, what: 'CI package check', optional: true },
    { file: F.ciYml, find: /("\$PKG" = )com\.maglev( \])/g, replace: `$1${REHEARSAL_APP_ID}$2`, what: 'CI package checks', optional: true },
    { file: F.ciYml, find: /expected com\.maglev"/g, replace: `expected ${REHEARSAL_APP_ID}"`, what: 'CI package messages', optional: true },
    { file: F.releaseYml, find: /("\$PKG" != )com\.maglev( \])/g, replace: `$1${REHEARSAL_APP_ID}$2`, what: 'reuse package check', optional: true },
  ];
  // A tree from before the github.com fallback has the owner and name written out in its URLs, not in REPO_SLUG.
  const picker = exists(root, F.updatePicker) ? read(root, F.updatePicker) : '';
  const hasSlug = /const val REPO_SLUG = /.test(picker);
  for (const e of edits.filter((x) => x.file === F.updatePicker)) {
    if (e.legacySlug ? hasSlug : /REPO_SLUG/.test(e.what || '') && !hasSlug) e.skip = true;
  }
  // The CI package checks only exist from the PR-build split on; when ci.yml has none, it checks no package at all.
  const ci = exists(root, F.ciYml) ? read(root, F.ciYml) : '';
  const ciEdits = edits.filter((e) => e.file === F.ciYml);
  if (!/WANT_PKG=com\.maglev$/m.test(ci)) for (const e of ciEdits) e.skip = true;
  const rel = exists(root, F.releaseYml) ? read(root, F.releaseYml) : '';
  if (!/"\$PKG" != com\.maglev \]/.test(rel)) for (const e of edits.filter((x) => x.file === F.releaseYml)) e.skip = true;
  const man = exists(root, F.manifestJs) ? read(root, F.manifestJs) : '';
  if (!man.includes("'com.maglev'")) for (const e of edits.filter((x) => x.file === F.manifestJs)) e.skip = true;

  const { files, log } = plan(root, edits.filter((e) => !e.skip));

  const app = JSON.parse(read(root, F.appJson));
  app.expo.plugins = [...(app.expo.plugins || []), `./${PLUGIN}`];
  files.set(F.appJson, `${JSON.stringify(app, null, 2)}\n`);
  log.push(`edit   ${F.appJson}: load ./${PLUGIN}`);
  files.set(PLUGIN, PLUGIN_SOURCE);
  log.push(`write  ${PLUGIN}`);
  const marker = { repo, repoId: Number(repoId), appId: REHEARSAL_APP_ID, certSha256: cert, updateKeys: keys };
  files.set(MARKER, `${JSON.stringify(marker, null, 2)}\n`);
  log.push(`write  ${MARKER}`);

  for (const line of log) console.log(line);
  if (opts['dry-run']) {
    console.log('Dry run: nothing written.');
    return;
  }
  for (const [f, text] of files) fs.writeFileSync(path.join(root, f), text);
  console.log(`Retargeted ${root} at ${repo} (${repoId}). Commit it only to the rehearsal fork.`);
}

const opts = args(process.argv.slice(2));
if (opts['refuse-in-release']) refuseInRelease();
else retarget(opts);
