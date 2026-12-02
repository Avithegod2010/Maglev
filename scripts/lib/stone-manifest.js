/**
 * The rules UpdateManifest.parse in the stepping stone reads `maglev-update.json` with, ported line by line.
 *
 * Phones on the stone keep this parser for good, so it must not follow later changes to the app's parser. The release
 * workflow reads every new manifest through it (update-manifest.js verify) and refuses one the stone would reject or
 * read differently. Change this file only to fix a place where it disagrees with the stone's own Kotlin.
 *
 * Where org.json is more lenient than JSON.parse (trailing text, unquoted names), this port refuses: stricter is safe,
 * since the release workflow only ever writes plain JSON.
 */
const SCHEMA = 1;
const MAX_VERSION_CODE = 2100000000;
const MAX_APK_BYTES = 2 * 1024 * 1024 * 1024;
const SHA_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[A-Za-z0-9._+-]{1,200}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A whole number in [min, max], or null: the stone's `whole`. */
function whole(o, key, min, max) {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.floor(v) !== v) return null;
  return v >= min && v <= max ? v : null;
}

/** A non-empty string of at most 200 characters, or null: the stone's `text`. */
function text(o, key) {
  const v = o[key];
  return typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null;
}

/** The manifest as the stone reads it, or null when the stone would skip the whole file. Never throws. */
function parseLikeStone(bytes) {
  let o;
  try {
    o = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return null;
  }
  if (!isObject(o)) return null;
  if (whole(o, 'schema', 0, 2147483647) !== SCHEMA) return null;
  const tag = text(o, 'tag');
  const versionName = text(o, 'versionName');
  const base = whole(o, 'versionCode', 1, Math.floor(MAX_VERSION_CODE / 10));
  const minSdk = whole(o, 'minSdk', 1, 1000);
  if (tag === null || versionName === null || base === null || minSdk === null) return null;
  let requires = 0;
  if (Object.prototype.hasOwnProperty.call(o, 'requiresFromVersionCode')) {
    requires = whole(o, 'requiresFromVersionCode', 0, Math.floor(MAX_VERSION_CODE / 10));
    if (requires === null) return null;
  }
  if (!Array.isArray(o.assets)) return null;
  const assets = [];
  for (const a of o.assets) {
    if (!isObject(a)) continue;
    const abi = text(a, 'abi');
    const name = text(a, 'name');
    const vc = whole(a, 'versionCode', 1, MAX_VERSION_CODE);
    const sha = typeof a.sha256 === 'string' ? a.sha256.toLowerCase() : null;
    const size = whole(a, 'size', 1, MAX_APK_BYTES - 1);
    if (abi === null || name === null || !NAME_RE.test(name) || vc === null) continue;
    if (Math.floor(vc / 10) !== base) continue;
    if (sha === null || !SHA_RE.test(sha) || size === null) continue;
    assets.push({ abi, name, versionCode: vc, sha256: sha, size });
  }
  const pulled = [];
  if (o.pulled !== undefined && o.pulled !== null) {
    if (!Array.isArray(o.pulled)) return null;
    for (const p of o.pulled) {
      if (!isObject(p)) continue;
      const vc = whole(p, 'versionCode', 1, Math.floor(MAX_VERSION_CODE / 10));
      if (vc === null) continue;
      pulled.push({ versionCode: vc, tag: text(p, 'tag') || '' });
    }
  }
  return { tag, versionName, versionCode: base, minSdk, requiresFromVersionCode: requires, assets, pulled };
}

module.exports = { parseLikeStone };
