#!/usr/bin/env node
/**
 * Release guards for every updater we ever shipped. None of them can be changed after the fact, so every release has
 * to stay within what they read.
 *
 * - 0.23 to 1.0 read only GitHub's latest release and only a v<major>.<minor> tag.
 * - 1.1 to 1.1.2 read the 20 newest releases an unauthenticated list shows and only v<major>.<minor>[.<patch>].
 *   The rolling `beta` prerelease always takes one of those places, so 19 are left.
 * - Every one of them refuses an APK over its MAX_BYTES (150 MB) and none checks minSdk, so a release they can see
 *   must stay at minSdk 24 and under the cap. These are absolute limits, never a comparison with the last release.
 *
 * The reach check loads each legacy tag's own utils/update/check.ts, exactly as it shipped, and asks it whether it
 * would offer the new release to a phone of every ABI. A tag those updaters can't read (a future scheme such as
 * v3.0.0-a26) must stay invisible to all of them instead.
 *
 * Usage:
 *   node scripts/check-updater-reach.js <tag> [--manifest <maglev-update.json>] [--size <bytes>] [--min-sdk <n>]
 *   node scripts/check-updater-reach.js --simulate <tag> [--size <bytes>] [--min-sdk <n>]
 *       The same check for a release that doesn't exist yet (CI runs it on pull requests that touch the updater).
 *   node scripts/check-updater-reach.js make-latest <tag>
 *       Prints true only for a plain v<major>.<minor> tag, false for anything else.
 *   node scripts/check-updater-reach.js window [--manifest <file>] [--assume-pulled <tag>] [--drafts <file>] [--undrafts <file>]
 *       1.1.2's window, as GitHub serves it now, or with a release about to be published or pulled, and with a
 *       plan from plan-drafts or plan-undrafts applied.
 *   node scripts/check-updater-reach.js latest [--expect <tag>] [--print-intended [--assume-pulled <tag>] [--drafts <file>] [--undrafts <file>]]
 *       Fails unless GET /releases/latest returns the newest v<major>.<minor> that 0.23 to 1.0 can install.
 *       --print-intended prints "<release id> <tag>" of that release instead, with a pull or a plan applied when
 *       asked, and fails when there is none.
 *   node scripts/check-updater-reach.js plan-drafts
 *       "<release id> <tag>" per line: superseded releases to draft. Fails, before anything is drafted, when the
 *       drafting would leave no release for the latest mark or break 1.1.2's window.
 *   node scripts/check-updater-reach.js plan-undrafts --assume-pulled <tag>
 *       "<release id> <tag>" per line: drafts that pulling <tag> makes needed again.
 *   node scripts/check-updater-reach.js leftover-draft <tag>
 *       Passes when the draft of <tag> is one a failed release run left behind, and fails when drafting made it
 *       because a newer release supersedes it: publishing that one again would take the latest mark back.
 *   node scripts/check-updater-reach.js pull-check <tag> [--replacement <tag>]
 *       Refuses a pull "pull a release" must not make.
 *   ALLOW_UNREACHABLE=1 releases anyway when only the reach check fails; the absolute limits have no override.
 *
 * Needs the git tags (fetch-depth 0) and, for the reach check, the `typescript` package. The stepping stone, once
 * released, is named by UPDATER_STONE_TAG: tags from the stone on carry the new updater and are not legacy.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const R = require('./lib/releases');

const CHECK_FILE = 'utils/update/check.ts';
const STONE = process.env.UPDATER_STONE_TAG || '';

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
      else {
        out[a.slice(2)] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

function hasFile(tag, file) {
  try {
    R.git(['cat-file', '-e', `${tag}:${file}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tags whose updater is a legacy one: plain release tags that ship utils/update/check.ts, below the stepping stone
 * once there is one, and below `newTag` when it is plain. Oldest first.
 */
function legacyTags(newTag) {
  const want = R.parsePlainTag(newTag);
  const stone = R.parsePlainTag(STONE);
  return R.git(['tag', '--list', 'v*'])
    .split('\n')
    .map((tag) => ({ tag: tag.trim(), v: R.parsePlainTag(tag.trim()) }))
    .filter((t) => t.v && (!want || R.compareVersions(t.v, want) < 0) && (!stone || R.compareVersions(t.v, stone) < 0))
    .sort((a, b) => R.compareVersions(a.v, b.v))
    .map((t) => t.tag)
    .filter((tag) => hasFile(tag, CHECK_FILE));
}

function loadTs() {
  try {
    return require('typescript');
  } catch {
    throw new Error('the typescript package is not installed (npm install, or set NODE_PATH to a folder that has it)');
  }
}

/**
 * Runs a .ts file from a tag in a fresh VM context and returns its exports. Relative imports load from the same tag;
 * package imports get an empty object, because the update check is meant to be pure and the guard only needs its
 * parsing functions. node:vm is not a security boundary, but the code comes from our own signed-off tag.
 */
function loadFromTag(ts, tag, file, cache = new Map()) {
  if (cache.has(file)) return cache.get(file).exports;
  const source = R.git(['show', `${tag}:${file}`]);
  const js = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  cache.set(file, module);
  const requireFromTag = (spec) => {
    if (!spec.startsWith('.')) return {};
    const base = path.posix.join(path.posix.dirname(file), spec);
    for (const candidate of [base, `${base}.ts`, `${base}/index.ts`]) {
      if (hasFile(tag, candidate)) return loadFromTag(ts, tag, candidate, cache);
    }
    throw new Error(`${file} imports ${spec}, which ${tag} doesn't have`);
  };
  const context = vm.createContext({ module, exports: module.exports, require: requireFromTag, console, setTimeout, clearTimeout, AbortController, URL });
  new vm.Script(js, { filename: `${tag}:${file}` }).runInContext(context, { timeout: 5000 });
  return module.exports;
}

/** The release as GitHub's API would describe it, with the real sizes when they are known. */
function fakeRelease(tag, sizes) {
  return {
    tag_name: tag,
    html_url: `https://github.com/${R.REPO}/releases/tag/${tag}`,
    body: '',
    draft: false,
    prerelease: false,
    assets: R.ABIS.map(({ abi }) => ({
      name: `Maglev-${tag}-${abi}.apk`,
      browser_download_url: `https://github.com/${R.REPO}/releases/download/${tag}/Maglev-${tag}-${abi}.apk`,
      digest: `sha256:${'0'.repeat(64)}`,
      size: sizes[abi] || 1,
    })),
  };
}

/** Why apps on `installedTag` would not be offered `newTag`, or null when they would be. */
function reasonUnreachable(old, installedTag, newTag, sizes) {
  if (typeof old.parseRelease !== 'function') return `its ${CHECK_FILE} has no parseRelease to check against`;
  if (typeof old.parseTag === 'function' && old.parseTag(newTag) === null) return `its updater can't read the tag ${newTag}`;
  const version = installedTag.slice(1);
  if (typeof old.isNewer === 'function' && !old.isNewer(newTag, version)) return `its updater doesn't count ${newTag} as newer than ${version}`;
  const code = R.baseCodeAtTag(installedTag);
  const release = fakeRelease(newTag, sizes);
  for (const { abi, digit } of R.ABIS) {
    const installed = { version, versionCode: code * 10 + digit };
    // From 1.1 on the app scans a list of releases; older apps read one release.
    const info = typeof old.pickRelease === 'function' ? old.pickRelease([release], installed) : old.parseRelease(release, installed);
    if (!info || info.tag !== newTag) return `its updater offers no ${abi} APK for ${newTag}`;
  }
  return null;
}

function requireFullHistory() {
  // A shallow clone has no earlier tags, which would look like a first release and pass without checking anything.
  if (R.git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    console.error('::error::This clone is shallow, so the earlier release tags are missing. Check out with fetch-depth: 0.');
    process.exit(1);
  }
}

/** What the guard knows about the new release's APKs: from the signed manifest, from flags, or nothing. */
function releaseFacts(opts) {
  if (typeof opts.manifest === 'string') {
    const m = JSON.parse(fs.readFileSync(opts.manifest, 'utf8'));
    const sizes = {};
    for (const a of m.assets) sizes[a.abi] = a.size;
    return { minSdk: m.minSdk, sizes, names: m.assets.map((a) => a.name), versionCodes: m.assets.map((a) => a.versionCode), tag: m.tag, requires: m.requiresFromVersionCode || 0 };
  }
  const size = opts.size === undefined ? null : Number(opts.size);
  const minSdk = opts['min-sdk'] === undefined ? null : Number(opts['min-sdk']);
  if (size !== null && !(size > 0)) throw new Error('--size must be a number of bytes');
  if (minSdk !== null && !(minSdk > 0)) throw new Error('--min-sdk must be an API level');
  const sizes = {};
  if (size !== null) for (const { abi } of R.ABIS) sizes[abi] = size;
  return { minSdk, sizes, names: null, versionCodes: null, tag: null, requires: 0 };
}

/** Earlier releases' highest possible APK code: base * 10 + 9 for every v* tag except this one. */
function highestEarlierCode(newTag) {
  let max = 0;
  let from = null;
  for (const tag of R.git(['tag', '--list', 'v*']).split('\n').map((t) => t.trim()).filter(Boolean)) {
    if (tag === newTag) continue;
    const base = R.baseCodeAtTag(tag);
    if (base && base * 10 + 9 > max) {
      max = base * 10 + 9;
      from = tag;
    }
  }
  return { max, from };
}

function reach(newTag, opts) {
  const simulate = opts.simulate === true;
  if (!newTag) {
    console.error('Usage: node scripts/check-updater-reach.js [--simulate] <tag> [--manifest <file>] [--size <bytes>] [--min-sdk <n>]');
    process.exit(1);
  }
  requireFullHistory();
  const facts = releaseFacts(opts);
  if (facts.tag && facts.tag !== newTag) throw new Error(`the manifest is for ${facts.tag}, not ${newTag}`);
  const plain = R.parsePlainTag(newTag) !== null;
  const latest = R.isLatestShape(newTag);
  const legacy = legacyTags(newTag);
  const limits = [];
  const failures = [];
  const passes = [];
  const warnings = [];

  // Absolute limits on what the new release ships. No override: a breach strands phones for good.
  if (facts.versionCodes) {
    const { max, from } = highestEarlierCode(newTag);
    const low = Math.min(...facts.versionCodes);
    if (low <= max) limits.push(`APK versionCode ${low} is not above every earlier release's (${from} allows up to ${max}).`);
    else passes.push(`Every APK's versionCode is above every earlier release's (highest possible before: ${max}, from ${from}).`);
  }
  if (plain) {
    const cap = R.legacyMaxBytes(legacy);
    if (facts.minSdk !== null && facts.minSdk > R.LEGACY_MIN_SDK) {
      limits.push(`${newTag} needs minSdk ${facts.minSdk}. Updaters 0.23 to 1.1.2 can see it but don't check minSdk, so phones below it would download it every day and fail. Keep minSdk at ${R.LEGACY_MIN_SDK} or use a tag they can't read.`);
    }
    if (facts.requires > 0) {
      limits.push(`${newTag} sets requiresFromVersionCode ${facts.requires}. Updaters 0.23 to 1.1.2 can see it but never read the manifest, so they would install it straight away. A later stepping stone needs a tag they can't read.`);
    }
    if (facts.names) {
      for (const { abi } of R.ABIS) {
        if (!facts.names.includes(`Maglev-${newTag}-${abi}.apk`)) limits.push(`Maglev-${newTag}-${abi}.apk is missing; updaters 0.23 to 1.1.2 look for it by name.`);
      }
    }
    for (const [abi, size] of Object.entries(facts.sizes)) {
      if (size > cap) limits.push(`Maglev-${newTag}-${abi}.apk is ${size} bytes; updaters 0.23 to 1.1.2 refuse anything over ${cap}. Make it smaller or use a tag they can't read.`);
      else if (size > cap * 0.9) warnings.push(`Maglev-${newTag}-${abi}.apk is ${size} bytes, over 90% of the ${cap}-byte cap in updaters 0.23 to 1.1.2.`);
    }
    if (Object.keys(facts.sizes).length) passes.push(`Every APK is within ${cap} bytes, the smallest cap among ${legacy.length} legacy updaters.`);
    if (facts.minSdk !== null && facts.minSdk <= R.LEGACY_MIN_SDK) passes.push(`minSdk ${facts.minSdk} is within the legacy limit (${R.LEGACY_MIN_SDK}).`);
  }

  let ts;
  const load = (tag) => {
    ts = ts || loadTs();
    return loadFromTag(ts, tag, CHECK_FILE);
  };
  const prev = legacy[legacy.length - 1];
  let listReaders = 0;
  let latestOnly = 0;
  for (const tag of legacy) {
    let old;
    try {
      old = load(tag);
    } catch (e) {
      failures.push(`Apps on ${tag}: the guard couldn't load their updater (${e && e.message ? e.message : e}).`);
      continue;
    }
    const readsList = typeof old.pickRelease === 'function';
    if (readsList) listReaders++;
    else latestOnly++;
    const reason = reasonUnreachable(old, tag, newTag, facts.sizes);
    if (!plain) {
      // A tag old updaters can't read must stay that way: if one of them could see it, its limits would apply.
      if (!reason) failures.push(`Apps on ${tag} can read ${newTag}, so it would be legacy-visible. Use a tag none of 0.23 to 1.1.2 reads.`);
      continue;
    }
    // A latest-only reader sees a release only when it holds the latest mark, which a patch tag never gets.
    if (!readsList && !latest && tag !== prev) continue;
    if (reason) {
      failures.push(readsList || tag === prev ? `Apps on ${tag} won't see ${newTag} in their updater: ${reason}.` : `Apps on ${tag} won't see ${newTag} in their updater: they read only the latest release, and ${reason}.`);
    }
  }
  if (legacy.length === 0) passes.push(`No legacy release tag before ${newTag}, so no installed legacy updater to check.`);
  else if (!plain) passes.push(`${newTag} is not a tag 0.23 to 1.1.2 read: none of ${legacy.length} legacy updaters can see it, and it gets no latest mark.`);
  else {
    passes.push(`Apps on all ${listReaders} list-reading versions up to ${prev} will see ${newTag} (checked ${R.ABIS.map((a) => a.abi).join(', ')}).`);
    passes.push(latest ? `${newTag} will be the latest release; all ${latestOnly} versions that read only the latest release were checked.` : `${newTag} has a patch number, so it's published without the latest mark. Apps that read only the latest release keep seeing the last <major>.<minor> release.`);
  }
  if (simulate) passes.unshift(`Simulated release ${newTag}.`);

  for (const w of warnings) console.log(`::warning::${w}`);
  if (limits.length) {
    for (const m of limits) console.error(`::error::${m}`);
    console.error('These are absolute limits for every release 0.23 to 1.1.2 can see; ALLOW_UNREACHABLE does not lift them.');
    process.exit(1);
  }
  if (failures.length === 0) {
    for (const line of passes) console.log(line);
    return;
  }
  const allow = process.env.ALLOW_UNREACHABLE;
  if ((allow === '1' || allow === 'true') && plain) {
    const bar = '!'.repeat(78);
    for (const message of failures) console.log(`::warning::${message} Released anyway because ALLOW_UNREACHABLE is set.`);
    console.log(`${bar}\n!! RELEASING ANYWAY.\n${failures.map((m) => `!! ${m}`).join('\n')}\n!! Those apps have to update by hand or wait for a release they can read.\n${bar}`);
    return;
  }
  for (const message of failures) console.error(`::error::${message}`);
  console.error(`${failures.join('\n')}\nPick a tag those versions understand, or run the release workflow by hand with "allow_unreachable" set if this is on purpose.`);
  process.exit(1);
}

/** The legacy download cap from every legacy tag in this checkout. */
function cap() {
  return R.legacyMaxBytes(legacyTags(null));
}

/** "<release id> <tag>" lines from plan-drafts or plan-undrafts, as release ids. */
function planIds(file) {
  return new Set(
    fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter(Boolean)
      .map(Number),
  );
}

/** The stepping stone's base code, or null before there is one. */
function stoneCode() {
  return STONE ? R.baseCodeAtTag(STONE) : null;
}

/** Applies a pull to the loaded state: the prerelease flag, and the release's code in the pulled list. */
function applyPull(state, tag) {
  const r = state.releases.find((x) => x.tag_name === tag);
  if (!r) throw new Error(`no release ${tag}`);
  r.prerelease = true;
  const code = R.baseCodeOf(r);
  if (code) state.pulled.set(code, r.tag_name);
  return r;
}

/** State as GitHub serves it, optionally with a release about to be published or pulled, and a plan applied. */
async function stateWith(opts, log = (l) => console.log(l)) {
  const state = await R.loadState({ log });
  if (typeof opts.manifest === 'string') {
    const m = JSON.parse(fs.readFileSync(opts.manifest, 'utf8'));
    state.releases = state.releases.filter((r) => r.tag_name !== m.tag);
    state.releases.unshift({
      tag_name: m.tag,
      draft: false,
      prerelease: false,
      assets: m.assets.map((a) => ({ name: a.name, size: a.size, digest: `sha256:${a.sha256}` })),
      verified: m,
    });
  }
  if (typeof opts['assume-pulled'] === 'string') applyPull(state, opts['assume-pulled']);
  for (const [flag, draft] of [['drafts', true], ['undrafts', false]]) {
    if (opts[flag] === undefined) continue;
    if (typeof opts[flag] !== 'string') throw new Error(`--${flag} needs the plan file`);
    const ids = planIds(opts[flag]);
    for (const r of state.releases) if (ids.has(r.id)) r.draft = draft;
  }
  return state;
}

async function windowCmd(opts) {
  requireFullHistory();
  const state = await stateWith(opts);
  const result = R.windowCheck(state, cap());
  if (!result.ok) {
    console.error(`::error::1.1.2's window: ${result.message}.`);
    process.exit(1);
  }
  console.log(`1.1.2's window holds: ${result.message}.`);
}

async function latestCmd(opts) {
  requireFullHistory();
  for (const flag of ['assume-pulled', 'drafts', 'undrafts']) {
    if (opts[flag] !== undefined && !opts['print-intended']) throw new Error(`--${flag} goes with --print-intended`);
  }
  // --print-intended is read by the workflows, so its log lines go to stderr.
  const log = opts['print-intended'] ? (l) => console.error(l) : (l) => console.log(l);
  const state = await stateWith({ 'assume-pulled': opts['assume-pulled'], drafts: opts.drafts, undrafts: opts.undrafts }, log);
  const intended = R.intendedLatest(state, cap());
  if (!intended) {
    const after = typeof opts['assume-pulled'] === 'string' ? ` once ${opts['assume-pulled']} is pulled` : '';
    console.error(`::error::No published v<major>.<minor> release would be installable by 0.23 to 1.0${after}, so none could hold the latest mark and GitHub would pick one they may not read.`);
    process.exit(1);
  }
  if (opts['print-intended']) {
    console.log(`${intended.id} ${intended.tag_name}`);
    return;
  }
  if (typeof opts.expect === 'string' && opts.expect !== intended.tag_name) {
    console.error(`::error::Expected ${opts.expect} to be the latest release, but the newest v<major>.<minor> that 0.23 to 1.0 can install is ${intended.tag_name}.`);
    process.exit(1);
  }
  const actual = await R.latestRelease();
  if (actual.tag_name !== intended.tag_name) {
    console.error(`::error::GET /releases/latest returns ${actual.tag_name}, not ${intended.tag_name}. 0.23 to 1.0 read only that release. Mark ${intended.tag_name} as latest (make_latest=true), never from the web UI for a tag that isn't v<major>.<minor>.`);
    process.exit(1);
  }
  console.log(`GET /releases/latest returns ${actual.tag_name}, the newest release 0.23 to 1.0 can install.`);
}

async function planCmd(kind, opts) {
  if (kind === 'undraft' && typeof opts['assume-pulled'] !== 'string') throw new Error('plan-undrafts needs --assume-pulled <tag>: the release about to be pulled');
  if (!STONE) {
    console.error('No stepping stone (UPDATER_STONE_TAG is unset), so nothing is drafted or brought back.');
    return;
  }
  requireFullHistory();
  const state = await R.loadState({ log: (l) => console.error(l) });
  let plan;
  if (kind === 'undraft') {
    // Planned with the pull applied, before anything changes, so the window and the latest mark can be checked with
    // both in place.
    plan = R.undraftPlan(state, STONE, R.baseCodeOf(applyPull(state, opts['assume-pulled'])));
  } else {
    plan = R.draftPlan(state, STONE);
    if (plan.length) {
      // Refuse before anything is drafted when the drafting would leave no release 0.23 to 1.0 can install for the
      // latest mark, or none from the stone on that 1.1.2 can install in its window. A release from before the stone
      // passes the plain window check but moves no phone on: drafting the stone's replacement after the stone was
      // pulled would leave 1.1.2 phones with nothing. (A pull itself may fall back to a release from before the
      // stone: that is how a broken stone is pulled.)
      for (const r of plan) r.draft = true;
      const intended = R.intendedLatest(state, cap());
      const win = R.windowCheck(state, cap(), stoneCode());
      for (const r of plan) r.draft = false;
      const what = `drafting ${plan.map((r) => r.tag_name).join(', ')}`;
      if (!intended) throw new Error(`${what} would leave no v<major>.<minor> release 0.23 to 1.0 can install for the latest mark`);
      if (!win.ok) throw new Error(`${what} would break 1.1.2's window: ${win.message}`);
    }
  }
  for (const r of plan) console.log(`${r.id} ${r.tag_name}`);
}

async function leftoverDraft(tag) {
  if (!tag) throw new Error('usage: leftover-draft <tag>');
  const state = await R.loadState({ log: (l) => console.log(l) });
  const r = state.releases.find((x) => x.tag_name === tag);
  if (!r || !r.draft) throw new Error(`${tag} is not a draft`);
  const by = R.supersededBy(state, r);
  if (by) throw new Error(`${tag} is a draft because ${by.tag_name} supersedes it. Publishing it again would take the latest mark from newer releases. Release a new version instead.`);
  console.log(`${tag} is a draft no newer release supersedes: a failed run left it, and it can be replaced.`);
}

async function pullCheck(tag, opts) {
  if (!tag) throw new Error('usage: pull-check <tag> [--replacement <tag>]');
  if (tag === R.BETA_TAG) throw new Error('beta is not a version and is never pulled');
  const state = await R.loadState({ log: (l) => console.log(l) });
  const r = state.releases.find((x) => x.tag_name === tag);
  if (!r) throw new Error(`no release ${tag}`);
  if (r.draft) throw new Error(`${tag} is a draft; there is nothing to pull`);
  if (R.isPulled(state, r)) throw new Error(`${tag} is already pulled`);
  if (R.baseCodeOf(r) === null) throw new Error(`${tag} is not a versioned release (no manifest and not a v<major>.<minor>[.<patch>] tag)`);
  const others = state.releases.filter((o) => o !== r && !o.draft && !o.prerelease && o.tag_name !== R.BETA_TAG && !R.isPulled(state, o));
  // Newer, and installable by every phone that can install this one: no newer Android, no later stepping stone.
  const newerForSameAndroid = others.find((o) => (R.baseCodeOf(o) || 0) > R.baseCodeOf(r) && R.servesEveryPhoneOf(o, r));
  const reasons = [];
  // The latest mark must have somewhere to go: GitHub moves it on its own when its holder is pulled.
  const r0 = r.prerelease;
  r.prerelease = true;
  const code = R.baseCodeOf(r);
  const hadCode = state.pulled.has(code);
  state.pulled.set(code, tag);
  requireFullHistory();
  const intendedAfter = R.intendedLatest(state, cap());
  r.prerelease = r0;
  if (!hadCode) state.pulled.delete(code);
  if (!intendedAfter) throw new Error(`after pulling ${tag}, no v<major>.<minor> release 0.23 to 1.0 can install would be left for the latest mark. Release a fixed v<major>.<minor> first, then pull.`);
  if (STONE && tag === STONE) reasons.push(`${tag} is the stepping stone`);
  if (!newerForSameAndroid) reasons.push(`${tag} is the newest release for Android at minSdk ${R.minSdkOf(r)}`);
  if (reasons.length === 0) {
    console.log(`${tag} can be pulled: ${newerForSameAndroid.tag_name} is newer and needs no newer Android.`);
    return;
  }
  const rep = typeof opts.replacement === 'string' && opts.replacement ? others.find((o) => o.tag_name === opts.replacement) : null;
  if (!rep) throw new Error(`${reasons.join(', and ')}. Name a replacement: a published, normal, unpulled release that needs no newer Android.`);
  if (R.minSdkOf(rep) > R.minSdkOf(r)) throw new Error(`the replacement ${rep.tag_name} needs minSdk ${R.minSdkOf(rep)}, above ${tag}'s ${R.minSdkOf(r)}`);
  if (R.requiresOf(rep) > R.requiresOf(r)) throw new Error(`the replacement ${rep.tag_name} needs phones on base code ${R.requiresOf(rep)} or later, so phones that ${tag} serves could not install it`);
  console.log(`${tag} can be pulled with ${rep.tag_name} as its replacement (${reasons.join(', and ')}).`);
}

async function main() {
  const opts = args(process.argv.slice(2));
  const [cmd, tag] = opts._;
  if (cmd === 'make-latest') {
    if (!tag) {
      console.error('Usage: node scripts/check-updater-reach.js make-latest <tag>');
      process.exit(1);
    }
    console.log(R.isLatestShape(tag) ? 'true' : 'false');
    return;
  }
  if (cmd === 'window') return windowCmd(opts);
  if (cmd === 'latest') return latestCmd(opts);
  if (cmd === 'plan-drafts') return planCmd('draft', opts);
  if (cmd === 'plan-undrafts') return planCmd('undraft', opts);
  if (cmd === 'leftover-draft') return leftoverDraft(tag);
  if (cmd === 'pull-check') return pullCheck(tag, opts);
  if (opts.simulate !== undefined && typeof opts.simulate === 'string') {
    opts._.unshift(opts.simulate);
    opts.simulate = true;
  }
  return reach(opts._[0], opts);
}

main().catch((e) => {
  console.error(`::error::${e && e.message ? e.message : e}`);
  process.exit(1);
});
