#!/usr/bin/env node
/**
 * Builds, signs and verifies `maglev-update.json`, the signed manifest every release carries.
 *
 * The updater from the stepping stone on reads this file instead of trusting GitHub: which APK each ABI gets, its
 * SHA-256 and size, the minSdk, and the list of every release we ever pulled. Every field comes from the built APKs
 * (aapt2) and from GitHub's release list, never from the tag. The signature is ECDSA P-256 over the file's exact
 * bytes, base64 of the DER signature, in `maglev-update.json.sig`; the app checks it with SHA256withECDSA against
 * the public keys it pins.
 *
 * Usage:
 *   node scripts/update-manifest.js build --tag <tag> --apks <dir> --out <file> [--requires-from <base code>] [--pulled <json file>]
 *   node scripts/update-manifest.js sign --manifest <file> --out <sig file>
 *       The private key is read from the MAGLEV_UPDATE_KEY environment variable (PEM), never from a file argument.
 *       While the main key signs, a backup other than the one earlier releases pin is refused unless
 *       ALLOW_BACKUP_CHANGE=1 is set for that run.
 *   node scripts/update-manifest.js verify --manifest <file> --sig <file> [--tag <tag>] [--apks <dir>]
 *   node scripts/update-manifest.js check-release --tag <tag> --manifest <file> --sig <file> [--public]
 *       Compares what GitHub serves for the release with the local files. --public downloads the manifest the way a
 *       phone does, from the release's download URL with no token (only works once the release is published).
 *   node scripts/update-manifest.js pulled [--tags] [--matches <manifest>]
 *       The cumulative pulled list as JSON, or one tag per line with --tags. --matches fails when a release was
 *       pulled that the manifest's signed list doesn't hold (a pull that finished after the manifest was built).
 *   node scripts/update-manifest.js public-key <pem file>
 *       Prints the base64 SPKI of a key, the value to paste into UpdateKeys.kt.
 *   node scripts/update-manifest.js keys [--require]
 *       The keys UpdateKeys.kt pins. --require fails when this checkout holds the new updater (UpdatePicker.kt) but
 *       pins fewer than two real keys: such a build could never verify an update.
 *
 *   node scripts/update-manifest.js check-key
 *       Fails unless MAGLEV_UPDATE_KEY (env, PEM) is one of the keys UpdateKeys.kt pins. Prints PASS or FAIL and the
 *       public fingerprint only.
 *
 * Public keys come only from this checkout's UpdateKeys.kt, the file the app is built from.
 * GitHub calls use GH_TOKEN or GITHUB_TOKEN. aapt2 comes from AAPT2 or the newest $ANDROID_HOME/build-tools.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const R = require('./lib/releases');
const { parseLikeStone } = require('./lib/stone-manifest');

/** What the stone's parser would get wrong about this manifest, compared with what the release meant. */
function stoneReads(bytes, m) {
  const got = parseLikeStone(bytes);
  if (!got) return ['it rejects the whole file'];
  const p = [];
  if (got.tag !== m.tag) p.push(`tag ${got.tag}`);
  if (got.versionCode !== m.versionCode) p.push(`versionCode ${got.versionCode}`);
  if (got.minSdk !== m.minSdk) p.push(`minSdk ${got.minSdk}`);
  if (got.requiresFromVersionCode !== (m.requiresFromVersionCode || 0)) p.push(`requiresFromVersionCode ${got.requiresFromVersionCode}`);
  for (const a of m.assets) {
    const s = got.assets.find((x) => x.name === a.name);
    if (!s) p.push(`it drops ${a.name}`);
    else if (s.abi !== a.abi || s.versionCode !== a.versionCode || s.sha256 !== a.sha256 || s.size !== a.size) p.push(`it reads ${a.name} differently`);
  }
  const pulled = new Set(got.pulled.map((e) => e.versionCode));
  for (const e of m.pulled || []) if (!pulled.has(e.versionCode)) p.push(`it drops the pull of ${e.tag}`);
  return p;
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

function need(opts, key) {
  if (typeof opts[key] !== 'string' || !opts[key]) fail(`--${key} is required`);
  return opts[key];
}

function aapt2() {
  if (process.env.AAPT2) return process.env.AAPT2;
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!home) fail('set ANDROID_HOME or AAPT2 so the APKs can be read');
  const tools = path.join(home, 'build-tools');
  const versions = fs.existsSync(tools) ? fs.readdirSync(tools).filter((v) => fs.existsSync(path.join(tools, v, 'aapt2'))) : [];
  if (versions.length === 0) fail(`no aapt2 under ${tools}`);
  versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return path.join(tools, versions[versions.length - 1], 'aapt2');
}

/** Package, versionCode, versionName, minSdk and native ABIs, read from the APK itself. */
function readApk(tool, file) {
  const out = execFileSync(tool, ['dump', 'badging', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const pkg = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m.exec(out);
  const min = /^(?:sdkVersion|minSdkVersion):'(\d+)'/m.exec(out);
  const native = /^native-code:((?: '[^']+')+)/m.exec(out);
  if (!pkg || !min) fail(`${path.basename(file)}: aapt2 gave no package line or minSdk`);
  const abis = native ? [...native[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
  return { packageName: pkg[1], versionCode: Number(pkg[2]), versionName: pkg[3], minSdk: Number(min[1]), abis };
}

async function build(opts) {
  const tag = need(opts, 'tag');
  const dir = need(opts, 'apks');
  const outFile = need(opts, 'out');
  const requires = opts['requires-from'] === undefined ? 0 : Number(opts['requires-from']);
  if (!Number.isInteger(requires) || requires < 0) fail('--requires-from must be a base versionCode (0 or more)');

  const prefix = `Maglev-${tag}-`;
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.apk'));
  if (files.length === 0) fail(`no ${prefix}*.apk in ${dir}`);
  const tool = aapt2();
  const assets = [];
  let versionName = null;
  let base = null;
  let minSdk = null;
  for (const name of files) {
    const file = path.join(dir, name);
    const apk = readApk(tool, file);
    const abi = apk.abis.length === 1 ? apk.abis[0] : 'universal';
    if (apk.packageName !== 'com.maglev') fail(`${name} is ${apk.packageName}, not com.maglev`);
    if (name !== `${prefix}${abi}.apk`) fail(`${name} holds native code for ${apk.abis.join(', ') || 'no ABI'}, so it should be named ${prefix}${abi}.apk`);
    const known = R.ABIS.find((a) => a.abi === abi);
    if (known && apk.versionCode % 10 !== known.digit) fail(`${name} has versionCode ${apk.versionCode}; ${abi} APKs end in ${known.digit}`);
    const b = Math.floor(apk.versionCode / 10);
    if (base !== null && b !== base) fail(`${name} has base code ${b}, the other APKs ${base}`);
    if (versionName !== null && apk.versionName !== versionName) fail(`${name} has versionName ${apk.versionName}, the other APKs ${versionName}`);
    // One minSdk for the whole release: the app filters releases by the manifest's top-level value.
    if (minSdk !== null && apk.minSdk !== minSdk) fail(`${name} has minSdk ${apk.minSdk}, the other APKs ${minSdk}`);
    base = b;
    versionName = apk.versionName;
    minSdk = apk.minSdk;
    assets.push({ abi, name, versionCode: apk.versionCode, sha256: R.sha256File(file), size: fs.statSync(file).size });
  }
  const order = (a) => {
    const i = R.ABIS.findIndex((x) => x.abi === a.abi);
    return i < 0 ? R.ABIS.length : i;
  };
  assets.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  const plainBase = R.baseCodeFromTag(tag);
  if (plainBase !== null && plainBase !== base) fail(`${tag} means base code ${plainBase}, but the APKs carry ${base}`);
  if (requires > base) fail(`--requires-from ${requires} is above this release's own base code ${base}`);

  let pulledEntries;
  if (typeof opts.pulled === 'string') {
    pulledEntries = JSON.parse(fs.readFileSync(opts.pulled, 'utf8'));
  } else {
    const state = await R.loadState({ log: (l) => console.log(l) });
    pulledEntries = [...state.pulled.entries()].map(([versionCode, t]) => ({ versionCode, tag: t }));
  }
  pulledEntries = [...pulledEntries].sort((a, b) => a.versionCode - b.versionCode);
  // A pulled version stays pulled on every phone for good, so it can never be released again.
  if (pulledEntries.some((e) => e.versionCode === base)) fail(`base code ${base} was pulled before; release a new version`);
  if (pulledEntries.length !== new Set(pulledEntries.map((e) => e.versionCode)).size) fail('the pulled list has a versionCode twice');

  const manifest = {
    schema: R.SCHEMA,
    tag,
    versionName,
    versionCode: base,
    publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    minSdk,
    requiresFromVersionCode: requires,
    assets,
    pulled: pulledEntries.map((e) => ({ versionCode: e.versionCode, tag: e.tag })),
  };
  const problems = R.manifestProblems(manifest);
  if (problems.length) fail(`the manifest would be invalid: ${problems.join('; ')}`);
  fs.writeFileSync(outFile, R.serializeManifest(manifest));
  console.log(`Wrote ${outFile}: ${tag}, base code ${base}, minSdk ${minSdk}, ${assets.length} APKs, ${manifest.pulled.length} pulled`);
  for (const a of assets) console.log(`  ${a.name}  ${a.versionCode}  ${a.size} bytes  ${a.sha256}`);
  for (const e of manifest.pulled) console.log(`  pulled: ${e.tag} (${e.versionCode})`);
}

/** A short, stable name for a public key in messages: the first 16 hex digits of the SHA-256 of its SPKI DER. */
function fingerprint(spkiB64) {
  return `sha256:${crypto.createHash('sha256').update(Buffer.from(spkiB64, 'base64')).digest('hex').slice(0, 16)}`;
}

function sign(opts) {
  const manifestFile = need(opts, 'manifest');
  const outFile = need(opts, 'out');
  const pem = process.env.MAGLEV_UPDATE_KEY;
  if (!pem || !pem.trim()) fail('MAGLEV_UPDATE_KEY is empty: add the update key to the release-signing environment (handbook/maintaining.md, Update key)');
  const problem = R.keysProblem();
  if (problem) fail(problem);
  const { keys, source } = R.pinnedKeys();
  if (keys.length === 0) fail(`${R.UPDATE_KEYS_KT} pins no update key, so nothing could check this signature`);
  let spki;
  try {
    spki = R.spkiOf(pem);
  } catch {
    fail('MAGLEV_UPDATE_KEY is not a PEM private key');
  }
  // A manifest signed with a key the app doesn't pin is skipped by every phone, so refuse it here.
  if (!keys.includes(spki)) fail(`MAGLEV_UPDATE_KEY's public half is not one of the keys from ${source}`);
  // Every app from the stepping stone on must be able to verify it too, or phones on that version stop updating.
  const missing = R.tagsNotPinning(spki);
  if (missing.length) fail(`MAGLEV_UPDATE_KEY's public half is not pinned by ${missing.join(', ')}; phones on those versions could never verify this release. Sign with a key every one of them pins.`);
  // While the main key signs, the backup must be the one every earlier release pins too, or losing the main key
  // would leave some of them with no key that still signs. ALLOW_BACKUP_CHANGE=1 lets one release change it on
  // purpose (the old backup is lost or leaked); phones on the earlier releases keep the old backup as their spare.
  if (spki === keys[0] && keys.length > 1) {
    const drift = R.tagsWithOtherBackup(spki, keys[1]);
    if (drift.length) {
      const olds = [...new Set(R.updaterTags().filter((t) => drift.includes(t.tag)).map((t) => t.keys[1]))];
      const what = `${R.UPDATE_KEYS_KT} pins the backup key ${fingerprint(keys[1])}, but ${drift.join(', ')} pin ${olds.map(fingerprint).join(', ')}`;
      const allow = process.env.ALLOW_BACKUP_CHANGE;
      if (allow !== '1' && allow !== 'true') {
        fail(`${what}. Once the main key is lost, no key could sign for phones on both. Keep the backup every release pins, or set ALLOW_BACKUP_CHANGE=1 for this one release if the change is on purpose.`);
      }
      const bar = '!'.repeat(78);
      console.log(`::warning::${what}. Signing anyway because ALLOW_BACKUP_CHANGE is set.`);
      console.log(`${bar}\n!! BACKUP KEY CHANGED: ${what}.\n!! Phones on those releases keep the old backup as their only spare: if the main key is lost before they\n!! update past them, nothing can sign an update they verify. Remove ALLOW_BACKUP_CHANGE after this release.\n${bar}`);
    }
  }
  const bytes = fs.readFileSync(manifestFile);
  const sig = R.signBytes(bytes, pem);
  if (!R.verifyBytes(bytes, sig, [spki])) fail('the new signature does not verify');
  fs.writeFileSync(outFile, sig);
  console.log(`Signed ${manifestFile} with the key ${spki === keys[0] ? 'listed first (main)' : 'listed later (backup)'} from ${source}`);
}

function verifyLocal(manifestFile, sigFile, tag, dir) {
  const bytes = fs.readFileSync(manifestFile);
  const { keys, source } = R.pinnedKeys();
  if (keys.length === 0) fail(`${R.UPDATE_KEYS_KT} pins no update key`);
  const signer = R.verifyBytes(bytes, fs.readFileSync(sigFile, 'utf8'), keys);
  if (signer) {
    const missing = R.tagsNotPinning(signer);
    if (missing.length) fail(`${manifestFile} is signed with a key ${missing.join(', ')} do not pin`);
  }
  if (!R.verifyBytes(bytes, fs.readFileSync(sigFile, 'utf8'), keys)) fail(`${manifestFile}: the signature does not verify with the keys from ${source}`);
  const m = JSON.parse(bytes.toString('utf8'));
  const problems = R.manifestProblems(m);
  if (problems.length) fail(`${manifestFile}: ${problems.join('; ')}`);
  // The stepping stone's parser can never be changed on the phones that run it, so every manifest must still read
  // the same way through its rules.
  const stoneProblems = stoneReads(bytes, m);
  if (stoneProblems.length) fail(`${manifestFile}: the stepping stone's parser would read it differently: ${stoneProblems.join('; ')}`);
  if (tag && m.tag !== tag) fail(`${manifestFile} is for ${m.tag}, not ${tag}`);
  if (dir) {
    for (const a of m.assets) {
      const file = path.join(dir, a.name);
      if (!fs.existsSync(file)) fail(`${a.name} is in the manifest but not in ${dir}`);
      if (fs.statSync(file).size !== a.size) fail(`${a.name} is ${fs.statSync(file).size} bytes, the manifest says ${a.size}`);
      if (R.sha256File(file) !== a.sha256) fail(`${a.name} does not match the manifest's SHA-256`);
    }
    const listed = new Set(m.assets.map((a) => a.name));
    const extra = fs.readdirSync(dir).filter((f) => f.endsWith('.apk') && !listed.has(f));
    if (extra.length) fail(`APKs not in the manifest: ${extra.join(', ')}`);
  }
  console.log(`${manifestFile} verifies with the keys from ${source}: ${m.tag}, ${m.assets.length} APKs${dir ? ', every APK matches' : ''}`);
  return m;
}

async function checkRelease(opts) {
  const tag = need(opts, 'tag');
  const manifestFile = need(opts, 'manifest');
  const sigFile = need(opts, 'sig');
  const m = verifyLocal(manifestFile, sigFile, tag, null);
  const local = fs.readFileSync(manifestFile);
  const releases = await R.listReleases();
  const release = releases.find((r) => r.tag_name === tag);
  if (!release) fail(`GitHub has no release ${tag}`);
  const byName = new Map((release.assets || []).map((a) => [a.name, a]));
  for (const a of m.assets) {
    const up = byName.get(a.name);
    if (!up) fail(`${a.name} is not attached to ${tag}`);
    if (up.size !== a.size) fail(`${a.name} on GitHub is ${up.size} bytes, the manifest says ${a.size}`);
    if (up.digest !== `sha256:${a.sha256}`) fail(`${a.name} on GitHub has digest ${up.digest || 'none'}, the manifest says sha256:${a.sha256}`);
  }
  for (const name of [R.MANIFEST_FILE, R.SIG_FILE]) if (!byName.has(name)) fail(`${name} is not attached to ${tag}`);
  let served;
  let sig;
  if (opts.public) {
    // The way a phone reads it: the download URL, no token.
    const get = async (name) => {
      const res = await fetch(`https://github.com/${R.REPO}/releases/download/${encodeURIComponent(tag)}/${name}`, { redirect: 'follow' });
      if (!res.ok) fail(`downloading ${name} without a token answered ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    };
    served = await get(R.MANIFEST_FILE);
    sig = (await get(R.SIG_FILE)).toString('utf8');
  } else {
    served = await R.downloadAsset(byName.get(R.MANIFEST_FILE));
    sig = (await R.downloadAsset(byName.get(R.SIG_FILE))).toString('utf8');
  }
  if (!served.equals(local)) fail(`the ${R.MANIFEST_FILE} GitHub serves for ${tag} is not the one built here`);
  if (!R.verifyBytes(served, sig, R.pinnedKeys().keys)) fail(`the ${R.MANIFEST_FILE} GitHub serves for ${tag} does not verify`);
  console.log(`${tag}: GitHub serves the signed manifest${opts.public ? ' to anyone' : ''}, and every APK's digest and size match it.`);
}

async function main() {
  const opts = args(process.argv.slice(2));
  const cmd = opts._[0];
  // check-release verifies the manifest locally first, which runs the same key guards.
  if (cmd === 'sign' || cmd === 'verify' || cmd === 'check-release') {
    // The key guards ignore a tag that was never published; if the list can't be read they count every tag instead.
    try {
      await R.loadPublishedTags();
    } catch (e) {
      console.log(`::warning::could not list the published releases (${e.message}); the key guards count every v* tag`);
    }
  }
  switch (cmd) {
    case 'build':
      return build(opts);
    case 'sign':
      return sign(opts);
    case 'verify':
      verifyLocal(need(opts, 'manifest'), need(opts, 'sig'), typeof opts.tag === 'string' ? opts.tag : null, typeof opts.apks === 'string' ? opts.apks : null);
      return undefined;
    case 'check-release':
      return checkRelease(opts);
    case 'pulled': {
      const state = await R.loadState({ log: (l) => console.error(l) });
      const list = [...state.pulled.entries()].map(([versionCode, tag]) => ({ versionCode, tag })).sort((a, b) => a.versionCode - b.versionCode);
      if (typeof opts.matches === 'string') {
        const m = JSON.parse(fs.readFileSync(opts.matches, 'utf8'));
        const signed = new Set((m.pulled || []).map((e) => e.versionCode));
        const late = list.filter((e) => e.versionCode !== m.versionCode && !signed.has(e.versionCode));
        if (late.length) fail(`${late.map((e) => e.tag).join(', ')} was pulled after ${opts.matches} was built, so its signed pulled list misses it. Run the release again to rebuild the manifest.`);
        console.error(`${opts.matches} lists every release pulled so far.`);
        return undefined;
      }
      if (opts.tags) for (const e of list) console.log(e.tag);
      else console.log(JSON.stringify(list, null, 2));
      return undefined;
    }
    case 'public-key': {
      const file = opts._[1];
      if (!file) fail('usage: update-manifest.js public-key <pem file>');
      console.log(R.spkiOf(fs.readFileSync(file, 'utf8')));
      return undefined;
    }
    case 'keys': {
      if (opts.require) {
        const problem = R.keysProblem();
        if (problem) fail(problem);
      }
      const { keys, source } = R.pinnedKeys();
      console.log(`source: ${source}`);
      for (const k of keys) console.log(k);
      return undefined;
    }
    case 'check-key': {
      // Early, cheap proof that MAGLEV_UPDATE_KEY is the key the app pins, before anything is built. Prints only
      // PASS or FAIL and the public fingerprint, never the key.
      const pem = process.env.MAGLEV_UPDATE_KEY;
      if (!pem || !pem.trim()) fail('FAIL: MAGLEV_UPDATE_KEY is empty: add the update key to the release-signing environment');
      let spki;
      try {
        spki = R.spkiOf(pem);
      } catch {
        fail('FAIL: MAGLEV_UPDATE_KEY is not a PEM private key');
      }
      const { keys, source } = R.pinnedKeys();
      if (!keys.includes(spki)) fail(`FAIL: the public half of MAGLEV_UPDATE_KEY (${fingerprint(spki)}) is not one of the keys from ${source}`);
      console.log(`PASS: MAGLEV_UPDATE_KEY is the ${spki === keys[0] ? 'main' : 'backup'} key pinned in ${source} (${fingerprint(spki)})`);
      return undefined;
    }
    default:
      fail('usage: update-manifest.js build|sign|verify|check-release|pulled|public-key|keys|check-key (see the comment at the top)');
  }
  return undefined;
}

main().catch((e) => fail(e && e.message ? e.message : String(e)));
