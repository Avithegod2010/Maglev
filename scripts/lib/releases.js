/**
 * What the release scripts know about Maglev's GitHub releases: the tag shapes old updaters read, the limits baked
 * into them, the signed `maglev-update.json` manifests, the pulled list and the rules every published state must keep.
 *
 * Used by scripts/check-updater-reach.js (legacy guards, latest mark, 1.1.2's window), scripts/update-manifest.js
 * (build, sign and verify the manifest), the "pull a release" workflow and scripts/build-fdroid-repo.sh.
 *
 * Network calls use GH_TOKEN or GITHUB_TOKEN when set. With a token GitHub also lists drafts, which no phone sees,
 * so every rule here drops drafts itself before it counts anything.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const REPO = process.env.GITHUB_REPOSITORY || 'Kaos599/Maglev';
const API = process.env.GITHUB_API_URL || 'https://api.github.com';

/** The longest a 403 from the rate limit is waited out. */
const RATE_LIMIT_MAX_WAIT_MS = 5 * 60 * 1000;

const MANIFEST_FILE = 'maglev-update.json';
const SIG_FILE = 'maglev-update.json.sig';
const SCHEMA = 1;
/** The rolling beta prerelease. It is not a version: never drafted, never latest, never pulled. */
const BETA_TAG = 'beta';
/** 1.1 to 1.1.2 read the 20 newest releases; the beta prerelease always takes one of those places. */
const LEGACY_WINDOW = 20;
const USABLE_WINDOW = LEGACY_WINDOW - 1;
/** minSdk of every release before the manifest existed, and so the lowest Android a legacy copy can be on. */
const LEGACY_MIN_SDK = 24;
/** The download cap compiled into every legacy updater (AppUpdater.kt MAX_BYTES), used when a tag can't be read. */
const DEFAULT_LEGACY_MAX_BYTES = 150 * 1024 * 1024;
/** Same digits as plugins/withAbiSplits.js: versionCode = base * 10 + digit. */
const ABIS = [
  { abi: 'arm64-v8a', digit: 4 },
  { abi: 'armeabi-v7a', digit: 1 },
  { abi: 'x86_64', digit: 3 },
  { abi: 'universal', digit: 0 },
];
const UPDATE_KEYS_KT = 'modules/maglev-engine/android/src/main/java/com/maglev/engine/update/UpdateKeys.kt';
/** The new updater's picker: a tree or tag that holds it verifies manifests with the keys in UpdateKeys.kt. */
const UPDATE_PICKER_KT = 'modules/maglev-engine/android/src/main/java/com/maglev/engine/update/UpdatePicker.kt';
const KEY_PLACEHOLDER = 'UPDATE_PUBLIC_KEY_NOT_SET';

/** v<major>.<minor> or v<major>.<minor>.<patch>, minor and patch at most 99: the only tags 0.23 to 1.1.2 read. */
function parsePlainTag(tag) {
  const m = /^v(\d+)\.(\d+)(?:\.(\d+))?$/.exec(tag || '');
  if (!m) return null;
  const v = [Number(m[1]), Number(m[2]), m[3] === undefined ? 0 : Number(m[3])];
  return v[1] <= 99 && v[2] <= 99 ? v : null;
}

/** Only v<major>.<minor> may hold the latest mark: 0.23 to 1.0 read nothing else. */
function isLatestShape(tag) {
  return /^v\d+\.\d+$/.test(tag || '') && parsePlainTag(tag) !== null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function baseCodeFromTag(tag) {
  const v = parsePlainTag(tag);
  return v ? v[0] * 10000 + v[1] * 100 + v[2] : null;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
}

/** expo.android.versionCode at a tag (the base code), or the tag's formula when git or the file can't say. */
function baseCodeAtTag(tag) {
  try {
    const app = JSON.parse(git(['show', `${tag}:app.json`]));
    const code = (app.expo || app).android.versionCode;
    if (Number.isInteger(code) && code > 0) return code;
  } catch {
    // No history here (a shallow checkout) or no app.json at that tag.
  }
  return baseCodeFromTag(tag);
}

// ---------------------------------------------------------------------------------------------------------------
// Keys

/**
 * The public update keys a manifest may be signed with, as base64 SPKI DER (ECDSA P-256), main first: only the keys
 * this checkout's UpdateKeys.kt pins, the same ones the app built from it verifies with. There is no other source on
 * purpose: a key read from anywhere else could sign a release no phone can verify.
 */
function pinnedKeys() {
  const file = path.join(ROOT, UPDATE_KEYS_KT);
  if (!fs.existsSync(file)) return { keys: [], source: 'none' };
  const keys = keysFromUpdateKeysKt(fs.readFileSync(file, 'utf8'));
  return { keys, source: keys.length ? UPDATE_KEYS_KT : 'none' };
}

/** True when this checkout holds the new updater, which verifies every manifest with the keys in UpdateKeys.kt. */
function hasNewUpdater() {
  return fs.existsSync(path.join(ROOT, UPDATE_PICKER_KT));
}

/**
 * Why this checkout can't be released with the new updater, or null. A build that carries UpdatePicker.kt but pins
 * fewer than two real keys (main and backup) would verify nothing, or nothing once the main key is lost: every phone
 * on it would be offered no update for good.
 */
function keysProblem() {
  if (!hasNewUpdater()) return null;
  const { keys } = pinnedKeys();
  if (keys.length < 2) return `${UPDATE_KEYS_KT} pins ${keys.length} real update key(s); a release with the new updater needs both the main and the backup key`;
  if (new Set(keys).size !== keys.length) return `${UPDATE_KEYS_KT} pins the same key twice; the backup must be its own key`;
  // The app skips a pinned key it can't parse, so a pasted key with a typo or the wrong curve would only show up
  // the day the main key is lost and nothing verifies with the backup.
  for (const [i, k] of keys.entries()) {
    let ok = false;
    try {
      ok = isP256(crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }));
    } catch {
      ok = false;
    }
    if (!ok) return `${UPDATE_KEYS_KT}: the ${i === 0 ? 'main' : 'backup'} key is not an ECDSA P-256 public key (base64 SPKI DER)`;
  }
  return null;
}

/** Fails in a shallow clone: it has no earlier tags, so every check over them would pass having checked nothing. */
function requireTags() {
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    throw new Error('this clone is shallow, so the earlier release tags are missing. Check out with fetch-depth: 0.');
  }
}

/**
 * Tags that have a published (non-draft) release, or null before they are known. A release run that dies before
 * publishing leaves its tag behind, and a tag no phone ever received must not count in the key guards: it would
 * block every later release. While null (offline, or a script that never loaded them) every v* tag counts, the
 * stricter reading.
 */
let publishedTags = null;

function setPublishedTags(releases) {
  publishedTags = new Set(releases.filter((r) => !r.draft).map((r) => r.tag_name));
}

async function loadPublishedTags() {
  setPublishedTags(await listReleases());
}

/**
 * Every release tag (v*) whose app verifies manifests (it holds UpdatePicker.kt), with the keys it pins. Only v* tags
 * are releases phones run: the rolling beta and the beta channel's rc/* tags build another app id and are left out,
 * and so is a tag with no published release once those are known (loadPublishedTags). Needs the tags (fetch-depth 0).
 */
function updaterTags() {
  requireTags();
  const out = [];
  for (const raw of git(['tag', '--list', 'v*']).split('\n')) {
    const tag = raw.trim();
    if (!tag) continue;
    if (publishedTags && !publishedTags.has(tag)) continue;
    let src;
    try {
      git(['cat-file', '-e', `${tag}:${UPDATE_PICKER_KT}`]);
      src = git(['show', `${tag}:${UPDATE_KEYS_KT}`]);
    } catch {
      continue;
    }
    out.push({ tag, keys: keysFromUpdateKeysKt(src) });
  }
  return out;
}

/**
 * Key continuity: the signing key must be pinned by every tag from the stepping stone on, or the phones on that tag
 * skip the new manifest and are never offered this release. Returns the tags that pin keys but not this one. A tag
 * that pins no key at all is never released (keysProblem refuses it), so it is left out rather than blocking every
 * later release.
 */
function tagsNotPinning(spki) {
  return updaterTags().filter((t) => t.keys.length > 0 && !t.keys.includes(spki)).map((t) => t.tag);
}

/**
 * Tags that pin `main` as their main key but another backup than `backup`. While the main key is in use, every
 * release must keep the same backup: if two releases pinned different backups, losing the main key would leave no key
 * that phones on both can verify. After a loss the backup signs and is the main key of no earlier tag, so this
 * returns nothing then.
 */
function tagsWithOtherBackup(main, backup) {
  return updaterTags().filter((t) => t.keys[0] === main && t.keys.length > 1 && t.keys[1] !== backup).map((t) => t.tag);
}

/**
 * The keys a published manifest may be checked with: the ones this checkout pins and every key an earlier release
 * pinned. A manifest signed with a key a later release stopped pinning was still signed by us, and its pulled list
 * must keep counting: the list never shrinks.
 */
function trustedKeys() {
  const keys = [...pinnedKeys().keys];
  for (const t of updaterTags()) for (const k of t.keys) if (!keys.includes(k)) keys.push(k);
  return keys;
}

/**
 * The real keys UpdateKeys.kt pins, main first (the order the app's `pinned()` lists them), or [] while both are the
 * placeholder. Each value must be the `PLACEHOLDER` constant or one plain string literal, on the same line or the
 * next. Anything else throws: a value this can't read would otherwise drop that key, or fall back to the environment
 * and sign with keys the app may not pin.
 */
function keysFromUpdateKeysKt(src) {
  const keys = [];
  for (const name of ['MAIN_SPKI_B64', 'BACKUP_SPKI_B64']) {
    const decls = [...src.matchAll(new RegExp(`\\bconst val ${name}\\s*=\\s*(?:(PLACEHOLDER|"([^"\\\\$]*)")(?=[ \\t]*(?:\\/\\/.*)?$))?`, 'gm'))];
    if (decls.length !== 1) throw new Error(`${UPDATE_KEYS_KT}: expected one "const val ${name}", found ${decls.length}`);
    const [whole, value, literal] = decls[0];
    if (value === undefined) {
      throw new Error(`${UPDATE_KEYS_KT}: ${name} must be PLACEHOLDER or one plain string literal, not "${src.slice(decls[0].index, decls[0].index + whole.length + 40).split('\n').join(' ')}…"`);
    }
    if (value === 'PLACEHOLDER' || literal.trim() === KEY_PLACEHOLDER) continue;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(literal.trim())) throw new Error(`${UPDATE_KEYS_KT}: ${name} is not one line of base64`);
    keys.push(literal.trim());
  }
  return keys;
}

/** base64 SPKI DER of a PEM private or public key. */
function spkiOf(pem) {
  const key = crypto.createPublicKey(pem);
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

function isP256(keyObject) {
  return keyObject.asymmetricKeyType === 'ec' && keyObject.asymmetricKeyDetails && keyObject.asymmetricKeyDetails.namedCurve === 'prime256v1';
}

/** base64 of the DER ECDSA signature over exactly `bytes`, the format the app's SHA256withECDSA check reads. */
function signBytes(bytes, privatePem) {
  const key = crypto.createPrivateKey(privatePem);
  if (!isP256(key)) throw new Error('the update key must be an ECDSA P-256 (prime256v1) private key');
  return crypto.sign('sha256', bytes, { key, dsaEncoding: 'der' }).toString('base64');
}

/** The pinned key that verifies the signature, or null. Never throws. */
function verifyBytes(bytes, sigB64, keys) {
  let sig;
  try {
    sig = Buffer.from(String(sigB64).trim(), 'base64');
  } catch {
    return null;
  }
  if (sig.length === 0) return null;
  for (const k of keys) {
    try {
      const key = crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' });
      if (isP256(key) && crypto.verify('sha256', bytes, { key, dsaEncoding: 'der' }, sig)) return k;
    } catch {
      // A malformed pinned key verifies nothing.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The manifest

/** The exact bytes that get signed and published. One layout everywhere, so a rebuild gives the same file. */
function serializeManifest(m) {
  return Buffer.from(`${JSON.stringify(m, null, 2)}\n`, 'utf8');
}

const SHA_RE = /^[0-9a-f]{64}$/;

/** Problems with a parsed manifest, the same limits the app applies when it reads one. Empty when it is fine. */
function manifestProblems(m) {
  const p = [];
  const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  if (!m || typeof m !== 'object') return ['not a JSON object'];
  if (m.schema !== SCHEMA) p.push(`schema is ${m.schema}, expected ${SCHEMA}`);
  if (typeof m.tag !== 'string' || !m.tag) p.push('no tag');
  if (typeof m.versionName !== 'string' || !m.versionName) p.push('no versionName');
  if (!whole(m.versionCode, 1, 210000000)) p.push('versionCode is not a base code');
  if (!whole(m.minSdk, 1, 1000)) p.push('no minSdk');
  if (!whole(m.requiresFromVersionCode, 0, 210000000)) p.push('requiresFromVersionCode is not a base code');
  if (typeof m.publishedAt !== 'string' || Number.isNaN(Date.parse(m.publishedAt))) p.push('publishedAt is not a date');
  if (!Array.isArray(m.assets) || m.assets.length === 0) p.push('no assets');
  for (const a of m.assets || []) {
    if (!a || typeof a !== 'object') { p.push('an asset is not an object'); continue; }
    if (!/^[A-Za-z0-9._+-]{1,200}$/.test(a.name || '')) p.push(`asset name "${a.name}" is not a plain file name`);
    if (typeof a.abi !== 'string' || !a.abi) p.push(`${a.name}: no abi`);
    if (!whole(a.versionCode, 1, 2100000000) || Math.floor(a.versionCode / 10) !== m.versionCode) p.push(`${a.name}: versionCode ${a.versionCode} is not the base code plus one ABI digit`);
    if (!SHA_RE.test(a.sha256 || '')) p.push(`${a.name}: sha256 is not 64 lowercase hex digits`);
    if (!whole(a.size, 1, 2 * 1024 * 1024 * 1024 - 1)) p.push(`${a.name}: size is not between 1 byte and 2 GiB`);
  }
  if (!Array.isArray(m.pulled)) p.push('pulled is not a list');
  for (const e of m.pulled || []) {
    if (!e || !whole(e.versionCode, 1, 210000000) || typeof e.tag !== 'string') p.push(`a pulled entry is malformed: ${JSON.stringify(e)}`);
  }
  if ((m.pulled || []).some((e) => e && e.versionCode === m.versionCode)) p.push('the release lists itself as pulled');
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub

function token() {
  return process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
}

async function request(url, accept = 'application/vnd.github+json') {
  const headers = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'maglev-release-scripts' };
  if (token()) headers.Authorization = `Bearer ${token()}`;
  let waited = false;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers, redirect: 'follow' });
    if (res.ok) return res;
    if (attempt < 3 && (res.status >= 500 || res.status === 429)) {
      await new Promise((r) => setTimeout(r, attempt * 3000));
      continue;
    }
    // The token's hourly budget ran out: wait for the reset when it is close, once, and otherwise say so plainly.
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const resetAt = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      const waitMs = resetAt - Date.now() + 2000;
      if (!waited && Number.isFinite(waitMs) && waitMs <= RATE_LIMIT_MAX_WAIT_MS) {
        waited = true;
        await new Promise((r) => setTimeout(r, Math.max(waitMs, 1000)));
        continue;
      }
      throw new Error(`GET ${url} answered 403: the GitHub API rate limit is used up and resets at ${new Date(resetAt).toISOString()}, more than 5 minutes away. Run again after that.`);
    }
    throw new Error(`GET ${url} answered ${res.status}`);
  }
}

async function apiJson(pathAndQuery) {
  return (await request(`${API}${pathAndQuery}`)).json();
}

/** Every release, in the order GitHub lists them (newest first), drafts included when the token can see them. */
async function listReleases() {
  const all = [];
  for (let page = 1; page <= 50; page++) {
    const batch = await apiJson(`/repos/${REPO}/releases?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function latestRelease() {
  return apiJson(`/repos/${REPO}/releases/latest`);
}

/**
 * An asset's bytes. A published release's file comes from its public download URL, the path phones use, which costs
 * no API quota; a draft has no public URL, so it goes through the API, which works when the token can see it.
 */
async function downloadAsset(asset, release) {
  if (release && !release.draft && asset.browser_download_url) {
    const res = await request(asset.browser_download_url, 'application/octet-stream');
    return Buffer.from(await res.arrayBuffer());
  }
  const res = await request(asset.url, 'application/octet-stream');
  return Buffer.from(await res.arrayBuffer());
}

/** Verified manifests of this run, keyed by release and asset timestamps: a re-upload gets a new key. */
const manifestCache = new Map();

/**
 * The release's verified manifest, or null with the reason. A missing manifest, a bad signature, a manifest whose
 * tag doesn't match the release, or one that breaks the format is never used for anything.
 */
async function readManifest(release, keys) {
  const file = (release.assets || []).find((a) => a.name === MANIFEST_FILE);
  const sig = (release.assets || []).find((a) => a.name === SIG_FILE);
  if (!file || !sig) return { manifest: null, why: 'no manifest' };
  if (file.size > 256 * 1024 || sig.size > 4096) return { manifest: null, why: 'manifest too large' };
  const cacheKey = `${release.id}:${file.id}:${file.updated_at}:${sig.id}:${sig.updated_at}:${keys.join(',')}`;
  if (release.id !== undefined && manifestCache.has(cacheKey)) return manifestCache.get(cacheKey);
  const result = await readManifestUncached(release, file, sig, keys);
  if (release.id !== undefined) manifestCache.set(cacheKey, result);
  return result;
}

async function readManifestUncached(release, file, sig, keys) {
  const bytes = await downloadAsset(file, release);
  const sigText = (await downloadAsset(sig, release)).toString('utf8');
  if (!verifyBytes(bytes, sigText, keys)) return { manifest: null, why: 'signature does not verify with a pinned key' };
  let m;
  try {
    m = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { manifest: null, why: 'not JSON' };
  }
  const problems = manifestProblems(m);
  if (problems.length) return { manifest: null, why: problems.join('; ') };
  if (m.tag !== release.tag_name) return { manifest: null, why: `manifest says ${m.tag}` };
  return { manifest: m, why: null };
}

/**
 * Every release with its verified manifest (or why there is none), and the cumulative pulled list:
 * the union of every verified manifest's `pulled`, plus every versioned release now marked a prerelease.
 * A prerelease counts as pulled when it has its own verified manifest, or a plain tag: the release workflow only
 * ever publishes normal releases, so the flag on a versioned release means "pull a release" set it.
 * Prereleases with other tags (the early v0.x-beta builds, the rolling beta) are not versions and are left alone.
 */
async function loadState({ keys, log = () => {} } = {}) {
  const releases = await listReleases();
  setPublishedTags(releases);
  if (!keys) keys = trustedKeys();
  const pulled = new Map();
  for (const r of releases) {
    r.verified = null;
    if (r.tag_name === BETA_TAG) continue;
    if ((r.assets || []).some((a) => a.name === MANIFEST_FILE)) {
      if (keys.length === 0) throw new Error(`${r.tag_name} carries a manifest, but no public update key is configured to check it`);
      const { manifest, why } = await readManifest(r, keys);
      r.verified = manifest;
      if (!manifest) log(`::warning::${r.tag_name}: manifest ignored (${why})`);
    }
    for (const e of (r.verified && r.verified.pulled) || []) {
      if (!pulled.has(e.versionCode)) pulled.set(e.versionCode, e.tag);
    }
  }
  for (const r of releases) {
    if (!r.prerelease || r.draft || r.tag_name === BETA_TAG) continue;
    const code = r.verified ? r.verified.versionCode : parsePlainTag(r.tag_name) ? baseCodeAtTag(r.tag_name) : null;
    if (code && !pulled.has(code)) pulled.set(code, r.tag_name);
  }
  return { releases, pulled };
}

function baseCodeOf(r) {
  return r.verified ? r.verified.versionCode : parsePlainTag(r.tag_name) ? baseCodeAtTag(r.tag_name) : null;
}

function isPulled(state, r) {
  const code = baseCodeOf(r);
  if (code !== null && state.pulled.has(code)) return true;
  return [...state.pulled.values()].includes(r.tag_name);
}

/** minSdk from the verified manifest; releases from before manifests all had 24. */
function minSdkOf(r) {
  return r.verified ? r.verified.minSdk : LEGACY_MIN_SDK;
}

/** The lowest base code a phone must be on to install the release; releases from before manifests need none. */
function requiresOf(r) {
  return r.verified ? r.verified.requiresFromVersionCode || 0 : 0;
}

/**
 * True when every phone that can install `r` can install `o` instead: `o` needs no newer Android and no newer
 * installed version (a later stepping stone's requiresFromVersionCode) than `r` does.
 */
function servesEveryPhoneOf(o, r) {
  return minSdkOf(o) <= minSdkOf(r) && requiresOf(o) <= requiresOf(r);
}

/**
 * Why a 0.23 to 1.1.2 phone could not install this release, or null when it can: plain tag, not a draft, not a
 * prerelease, not pulled, minSdk at most 24, the four APKs present with a GitHub digest and within the cap.
 */
function legacyProblem(state, r, maxBytes = DEFAULT_LEGACY_MAX_BYTES) {
  if (!parsePlainTag(r.tag_name)) return 'its tag is not v<major>.<minor>[.<patch>]';
  if (r.draft) return 'it is a draft';
  if (r.prerelease) return 'it is a prerelease';
  if (isPulled(state, r)) return 'it is pulled';
  if (minSdkOf(r) > LEGACY_MIN_SDK) return `it needs minSdk ${minSdkOf(r)}`;
  for (const { abi } of ABIS) {
    const name = `Maglev-${r.tag_name}-${abi}.apk`;
    const a = (r.assets || []).find((x) => x.name === name);
    if (!a) return `${name} is missing`;
    if (!/^sha256:[0-9a-f]{64}$/i.test(a.digest || '')) return `${name} has no GitHub digest`;
    if (a.size > maxBytes) return `${name} is ${a.size} bytes, over ${maxBytes}`;
  }
  return null;
}

/** What a phone without a token sees, in GitHub's order: no drafts. */
function publicList(state) {
  return state.releases.filter((r) => !r.draft);
}

/**
 * 1.1.2's window: of the 20 newest releases an unauthenticated list shows, the beta prerelease always takes one, so
 * 19 are left. The newest release a legacy phone can install must be among them, or phones that check rarely only
 * see releases they can't use and stay where they are.
 *
 * With `stoneCode` (the stepping stone's base code), that release must also be the stone or later: a release from
 * before the stone moves no phone onto the new updater, and phones already on it are offered nothing. Drafting asks
 * for this; a pull doesn't, since pulling a broken stone falls back to the release before it on purpose.
 */
function windowCheck(state, maxBytes, stoneCode = null) {
  const visible = publicList(state).filter((r) => r.tag_name !== BETA_TAG);
  const places = visible.slice(0, USABLE_WINDOW);
  const installable = visible.filter((r) => legacyProblem(state, r, maxBytes) === null);
  if (installable.length === 0) return { ok: false, message: 'no published release is installable by 0.23 to 1.1.2' };
  const best = installable.reduce((a, b) => (compareVersions(parsePlainTag(b.tag_name), parsePlainTag(a.tag_name)) > 0 ? b : a));
  if (stoneCode !== null && (baseCodeOf(best) || 0) < stoneCode) {
    return { ok: false, message: `the newest release 0.23 to 1.1.2 can install is ${best.tag_name}, from before the stepping stone; none from the stone on is published, normal, unpulled and within their limits` };
  }
  const at = places.indexOf(best);
  if (at < 0) {
    return {
      ok: false,
      message: `${best.tag_name}, the newest release 1.1 to 1.1.2 can install, is not among the ${USABLE_WINDOW} newest releases they read (the beta prerelease takes the 20th place)`,
    };
  }
  return { ok: true, message: `${best.tag_name} is place ${at + 1} of the ${USABLE_WINDOW} that 1.1 to 1.1.2 read (the beta prerelease takes the 20th)` };
}

/** The release that must hold the latest mark: the newest v<major>.<minor> that 0.23 to 1.0 can install. */
function intendedLatest(state, maxBytes) {
  const candidates = publicList(state).filter((r) => isLatestShape(r.tag_name) && legacyProblem(state, r, maxBytes) === null);
  if (candidates.length === 0) return null;
  return candidates.reduce((a, b) => (compareVersions(parsePlainTag(b.tag_name), parsePlainTag(a.tag_name)) > 0 ? b : a));
}

/**
 * A release is superseded for every Android when a newer, unpulled, normal, published release with a verified
 * manifest needs no newer Android and no newer installed version than it does. Only releases with a verified
 * manifest take part: their minSdk is signed. The beta prerelease is not a version, so it never supersedes anything.
 */
function supersededBy(state, r) {
  if (!r.verified) return null;
  return (
    state.releases.find(
      (o) =>
        o !== r &&
        o.verified &&
        !o.draft &&
        !o.prerelease &&
        o.tag_name !== BETA_TAG &&
        !isPulled(state, o) &&
        o.verified.versionCode > r.verified.versionCode &&
        servesEveryPhoneOf(o, r),
    ) || null
  );
}

/**
 * Releases to turn back into drafts: after the stepping stone, published, normal, verified, superseded for every
 * Android. Never the stone, never beta, never the last release for some Android (that one is not superseded).
 */
function draftPlan(state, stoneTag) {
  const stone = state.releases.find((r) => r.tag_name === stoneTag && r.verified);
  if (!stone) return [];
  return state.releases.filter(
    (r) =>
      r !== stone &&
      r.verified &&
      !r.draft &&
      !r.prerelease &&
      r.tag_name !== BETA_TAG &&
      r.verified.versionCode > stone.verified.versionCode &&
      supersededBy(state, r),
  );
}

/**
 * Drafts that drafting made and that nothing supersedes once `pulledCode` is pulled: publish them again. Only
 * releases below the pulled one: a pull can only bring back what that release superseded, and a newer draft is one a
 * failed release run left behind, which must never be published.
 */
function undraftPlan(state, stoneTag, pulledCode) {
  const stone = state.releases.find((r) => r.tag_name === stoneTag && r.verified);
  if (!stone || !pulledCode) return [];
  return state.releases.filter(
    (r) =>
      r.draft &&
      r.verified &&
      r.tag_name !== BETA_TAG &&
      !isPulled(state, r) &&
      r.verified.versionCode > stone.verified.versionCode &&
      r.verified.versionCode < pulledCode &&
      !supersededBy(state, r),
  );
}

/** The smallest download cap among the legacy updaters, read from each tag's AppUpdater.kt. */
function legacyMaxBytes(tags) {
  let min = DEFAULT_LEGACY_MAX_BYTES;
  for (const tag of tags) {
    let src = '';
    try {
      src = git(['show', `${tag}:modules/maglev-engine/android/src/main/java/com/maglev/engine/update/AppUpdater.kt`]);
    } catch {
      continue;
    }
    const m = /MAX_BYTES\s*=\s*(\d+)L?\s*\*\s*1024\s*\*\s*1024/.exec(src);
    if (!m) throw new Error(`${tag}: AppUpdater.kt has no MAX_BYTES this guard can read`);
    min = Math.min(min, Number(m[1]) * 1024 * 1024);
  }
  return min;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

module.exports = {
  ABIS,
  BETA_TAG,
  DEFAULT_LEGACY_MAX_BYTES,
  KEY_PLACEHOLDER,
  LEGACY_MIN_SDK,
  LEGACY_WINDOW,
  MANIFEST_FILE,
  REPO,
  ROOT,
  SCHEMA,
  SIG_FILE,
  UPDATE_KEYS_KT,
  UPDATE_PICKER_KT,
  USABLE_WINDOW,
  baseCodeAtTag,
  baseCodeFromTag,
  baseCodeOf,
  compareVersions,
  downloadAsset,
  draftPlan,
  git,
  hasNewUpdater,
  intendedLatest,
  keysFromUpdateKeysKt,
  isLatestShape,
  isPulled,
  keysProblem,
  latestRelease,
  legacyMaxBytes,
  legacyProblem,
  listReleases,
  loadState,
  manifestProblems,
  minSdkOf,
  parsePlainTag,
  pinnedKeys,
  publicList,
  readManifest,
  requireTags,
  requiresOf,
  serializeManifest,
  servesEveryPhoneOf,
  sha256File,
  signBytes,
  spkiOf,
  supersededBy,
  tagsNotPinning,
  tagsWithOtherBackup,
  trustedKeys,
  undraftPlan,
  updaterTags,
  loadPublishedTags,
  setPublishedTags,
  verifyBytes,
  windowCheck,
};
