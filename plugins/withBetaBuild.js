// Expo config plugin: Maglev Beta, the nightly and release candidate builds, installs next to the real app.
//
// With MAGLEV_APP_VARIANT=beta at prebuild time:
//   - the application id becomes com.maglev.beta (applicationIdSuffix, as plugins/withPrBuild.js does for
//     com.maglev.pr), and the launcher shows "Maglev Beta";
//   - every launcher icon gets a small beta mark, so the two apps are never confused on the home screen;
//   - the default download folder is Download/Maglev Beta, so the two engines never write the same files;
//   - the quick settings tile says "Maglev Beta";
//   - versionCode and versionName come from MAGLEV_BETA_VERSION_CODE and MAGLEV_BETA_VERSION_NAME, which the beta
//     workflow computes. The code is time based, so it grows with every build whatever its ring; the ABI digit is
//     added on top by plugins/withAbiSplits.js as for every other build.
// Without it (local builds, F-Droid, releases, pull request builds) nothing changes.
//
// The Kotlin namespace stays com.maglev, and everything that names the package at run time reads
// context.packageName or ${applicationId} (FileProvider authority, androidx.startup, WorkManager's database,
// notification channels, which Android keeps per app), so two apps with different ids keep separate data. The
// folder name and the tile label are string resources in the engine module (res/values/maglev_variant.xml); an app
// resource with the same name overrides a library's, which is how this plugin changes them without touching Kotlin.
// Docs: https://developer.android.com/build/build-variants#change-app-id
//       https://developer.android.com/build/manage-manifests#merge-manifests (resource priority: app over library)
//       https://developer.android.com/develop/ui/views/launch/icon_design_adaptive (66 dp safe zone in 108 dp)
const fs = require('fs');
const path = require('path');

const MARKER = 'maglev-beta-build';
const SUFFIX = '.beta';
const NAME_SUFFIX = ' Beta';
const FOLDER = 'Maglev Beta';
const BADGE = 'maglev_beta_badge';

const GRADLE_BLOCK = `
// ${MARKER}
android {
    defaultConfig {
        applicationIdSuffix "${SUFFIX}"
    }
}
`;

/** True when this prebuild is a beta build. */
function isBetaBuild(env = process.env) {
  return String(env.MAGLEV_APP_VARIANT || '').trim().toLowerCase() === 'beta';
}

/** Pure transform: append the applicationIdSuffix block to app/build.gradle text. Idempotent. */
function applyBetaSuffix(src) {
  if (src.includes(MARKER)) return src;
  if (!/^android\s*\{/m.test(src)) throw new Error('withBetaBuild: could not find `android {` block in app/build.gradle');
  return (src.endsWith('\n') ? src : src + '\n') + GRADLE_BLOCK;
}

/**
 * The version a beta build carries. A beta build without them would get app.json's stable versionCode, which an
 * older nightly may already be above, so the workflow must always pass both.
 */
function betaVersion(env = process.env) {
  const code = Number(env.MAGLEV_BETA_VERSION_CODE);
  const name = String(env.MAGLEV_BETA_VERSION_NAME || '').trim();
  // The ABI digit makes it code * 10 + digit, which must stay under Android's limit of 2100000000.
  if (!Number.isInteger(code) || code < 1 || code * 10 + 9 > 2100000000) {
    throw new Error(`withBetaBuild: MAGLEV_BETA_VERSION_CODE must be a whole number from 1 to 209999999, got "${env.MAGLEV_BETA_VERSION_CODE ?? ''}"`);
  }
  if (!/^\d+\.\d+(\.\d+)?-(nightly|rc)\.[0-9A-Za-z.+-]+$/.test(name)) {
    throw new Error(`withBetaBuild: MAGLEV_BETA_VERSION_NAME must look like 1.2-nightly.20261201.0+abc1234 or 1.2-rc.1+abc1234, got "${name}"`);
  }
  return { code, name };
}

// The mark: a pink tile with a pixel "β", in the top right of the 108 dp icon, inside the 66 dp circle every
// launcher mask keeps (its far corner, at 74,28, is 32.8 dp from the centre), and above the train. Pixel art.
const GLYPH = [
  '.###.',
  '#...#',
  '#..#.',
  '#.##.',
  '#...#',
  '#...#',
  '####.',
  '#....',
];
const TILE = { x: 61, y: 28, w: 13, h: 14 };
const PX = 1.5;

function glyphPath() {
  const ox = TILE.x + (TILE.w - GLYPH[0].length * PX) / 2;
  const oy = TILE.y + (TILE.h - GLYPH.length * PX) / 2;
  const parts = [];
  GLYPH.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c === '#') parts.push(`M${ox + x * PX} ${oy + y * PX}h${PX}v${PX}h-${PX}z`);
    });
  });
  return parts.join('');
}

/** The mark as a 108 dp vector, for layering over an adaptive icon's foreground. */
function badgeVector() {
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/withBetaBuild.js for Maglev Beta builds only. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path android:fillColor="#FF4D79" android:pathData="M${TILE.x} ${TILE.y}h${TILE.w}v${TILE.h}h-${TILE.w}z"/>
    <path android:fillColor="#05070A" android:pathData="${glyphPath()}"/>
</vector>
`;
}

/**
 * The glyph alone, for themed icons (Android 13+): the launcher tints the monochrome layer one colour, so a filled
 * tile would come out as a plain square.
 */
function monoBadgeVector() {
  return badgeVector().replace(/\s*<path android:fillColor="#FF4D79"[^>]*\/>/, '').replace('#05070A', '#FFFFFF');
}

/** Same mark for the pre-Android 8 icons, which are 72-unit vectors that show the middle 72 of the 108. */
function legacyBadgeVector() {
  return badgeVector()
    .replace('android:width="108dp"', 'android:width="48dp"')
    .replace('android:height="108dp"', 'android:height="48dp"')
    .replace('android:viewportWidth="108"', 'android:viewportWidth="72"')
    .replace('android:viewportHeight="108"', 'android:viewportHeight="72"')
    .replace(/(<path [^>]*\/>\s*<path [^>]*\/>)/, '<group android:translateX="-18" android:translateY="-18">\n    $1\n    </group>');
}

const layerList = (bottom, top) => `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/withBetaBuild.js for Maglev Beta builds only. -->
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="${bottom}" />
    <item android:drawable="${top}" />
</layer-list>
`;

/**
 * Puts the mark on every launcher icon in an already prebuilt res/ folder: each adaptive icon's foreground becomes
 * a layer list of the old foreground and the mark, and each pre-Android 8 icon becomes a layer list of the old
 * vector and the mark. Run after plugins/withAppIcons.js has copied the icons. Idempotent.
 */
function markLauncherIcons(res) {
  const drawable = path.join(res, 'drawable');
  fs.mkdirSync(drawable, { recursive: true });
  fs.writeFileSync(path.join(drawable, `${BADGE}.xml`), badgeVector());
  fs.writeFileSync(path.join(drawable, `${BADGE}_legacy.xml`), legacyBadgeVector());
  fs.writeFileSync(path.join(drawable, `${BADGE}_mono.xml`), monoBadgeVector());
  let marked = 0;

  const adaptiveDir = path.join(res, 'mipmap-anydpi-v26');
  for (const file of fs.existsSync(adaptiveDir) ? fs.readdirSync(adaptiveDir) : []) {
    if (!file.endsWith('.xml')) continue;
    const p = path.join(adaptiveDir, file);
    const xml = fs.readFileSync(p, 'utf8');
    const base = file.replace(/\.xml$/, '');
    let out = xml;
    for (const [layer, badge] of [['foreground', BADGE], ['monochrome', `${BADGE}_mono`]]) {
      const m = new RegExp(`<${layer} android:drawable="@drawable/([A-Za-z0-9_]+)"\\s*/>`).exec(out);
      if (!m || m[1].startsWith('maglev_beta_')) continue;
      const name = `maglev_beta_${layer === 'foreground' ? 'fg' : 'mono'}_${base}`;
      fs.writeFileSync(path.join(drawable, `${name}.xml`), layerList(`@drawable/${m[1]}`, `@drawable/${badge}`));
      out = out.replace(m[0], `<${layer} android:drawable="@drawable/${name}" />`);
    }
    if (out === xml) continue;
    fs.writeFileSync(p, out);
    marked++;
  }

  const legacyDir = path.join(res, 'mipmap-anydpi');
  for (const file of fs.existsSync(legacyDir) ? fs.readdirSync(legacyDir) : []) {
    if (!file.endsWith('.xml')) continue;
    const p = path.join(legacyDir, file);
    const xml = fs.readFileSync(p, 'utf8');
    if (xml.includes(MARKER) || !xml.includes('<vector')) continue;
    const name = `maglev_beta_legacy_${file.replace(/\.xml$/, '')}`;
    fs.writeFileSync(path.join(drawable, `${name}.xml`), xml);
    fs.writeFileSync(p, layerList(`@drawable/${name}`, `@drawable/${BADGE}_legacy`).replace('Maglev Beta builds only.', `Maglev Beta builds only. ${MARKER}`));
    marked++;
  }
  if (marked === 0) throw new Error(`withBetaBuild: no launcher icons found to mark in ${res}`);
  return marked;
}

function withBetaBuild(config) {
  if (!isBetaBuild()) return config;
  const { withAppBuildGradle, withStringsXml, AndroidConfig } = require('expo/config-plugins');
  const { code, name } = betaVersion();
  // Expo writes app_name (the launcher label, also used by the icon aliases) from config.name, and versionName and
  // versionCode from config.version and android.versionCode.
  if (!String(config.name || '').endsWith(NAME_SUFFIX)) config.name = `${config.name || 'Maglev'}${NAME_SUFFIX}`;
  config.version = name;
  config.android = { ...(config.android || {}), versionCode: code };
  // Read by JS (utils/appVariant.ts) through expo-constants, which embeds this config in the build.
  config.extra = { ...(config.extra || {}), appVariant: 'beta', defaultFolder: FOLDER };

  config = withAppBuildGradle(config, (c) => {
    c.modResults.contents = applyBetaSuffix(c.modResults.contents);
    return c;
  });
  config = withStringsXml(config, (c) => {
    const item = (n, v) => AndroidConfig.Resources.buildResourceItem({ name: n, value: v, translatable: false });
    c.modResults = AndroidConfig.Strings.setStringItem(
      [item('maglev_default_folder', FOLDER), item('maglev_tile_label', config.name)],
      c.modResults,
    );
    return c;
  });
  // The icon mark is applied by plugins/withAppIcons.js right after it copies the icons (see markLauncherIcons),
  // so it doesn't depend on the order Expo runs the two plugins' file steps in.
  return config;
}

module.exports = withBetaBuild;
module.exports.applyBetaSuffix = applyBetaSuffix;
module.exports.isBetaBuild = isBetaBuild;
module.exports.betaVersion = betaVersion;
module.exports.markLauncherIcons = markLauncherIcons;
module.exports.badgeVector = badgeVector;
module.exports.MARKER = MARKER;
module.exports.SUFFIX = SUFFIX;
module.exports.FOLDER = FOLDER;
