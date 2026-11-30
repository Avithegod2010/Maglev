// Expo config plugin: Maglev Beta, the nightly and release candidate builds, installs next to the real app.
//
// With MAGLEV_APP_VARIANT=beta at prebuild time:
//   - the application id becomes com.maglev.beta (applicationIdSuffix, as plugins/withPrBuild.js does for
//     com.maglev.pr), and the launcher shows APP_NAME ("Maglev Beta");
//   - the default launcher icon is Night Train (id "mono") instead of Teal, so the two apps are never confused on the
//     home screen. The other icons are the same catalogue as the normal app (plugins/withAppIcons.js);
//   - the default download folder is Download/<APP_NAME>, so the two engines never write the same files;
//   - the quick settings tile says APP_NAME;
//   - versionCode and versionName come from MAGLEV_BETA_VERSION_CODE and MAGLEV_BETA_VERSION_NAME, which the beta
//     workflow computes. The code is time based, so it grows with every build whatever its ring; the ABI digit is
//     added on top by plugins/withAbiSplits.js as for every other build.
// Without it (local builds, F-Droid, releases, pull request builds) nothing changes.
//
// The Kotlin namespace stays com.maglev, and everything that names the package at run time reads
// context.packageName or ${applicationId} (FileProvider authority, androidx.startup, WorkManager's database,
// notification channels, which Android keeps per app), so two apps with different ids keep separate data. The
// folder name, the tile label and the default icon id are string resources in the engine module
// (res/values/maglev_variant.xml); an app resource with the same name overrides a library's, which is how this plugin
// changes them without touching Kotlin.
// Docs: https://developer.android.com/build/build-variants#change-app-id
//       https://developer.android.com/build/manage-manifests#merge-manifests (resource priority: app over library)
const MARKER = 'maglev-beta-build';
const SUFFIX = '.beta';
/**
 * The beta app's name, in one place: the launcher label, the quick settings tile, the default download folder
 * (Download/<APP_NAME>) and the beta release's title (.github/workflows/beta.yml reads it from here).
 */
const APP_NAME = 'Maglev Beta';
const FOLDER = APP_NAME;
/** The launcher icon a fresh beta install shows: Night Train. Same id as in constants/appIcons.ts. */
const DEFAULT_ICON = 'mono';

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

function withBetaBuild(config) {
  if (!isBetaBuild()) return config;
  const { withAppBuildGradle, withStringsXml, AndroidConfig } = require('expo/config-plugins');
  const { code, name } = betaVersion();
  // Expo writes app_name (the launcher label, also used by the icon aliases) from config.name, and versionName and
  // versionCode from config.version and android.versionCode.
  config.name = APP_NAME;
  config.version = name;
  config.android = { ...(config.android || {}), versionCode: code };
  // Read by JS (utils/appVariant.ts) through expo-constants, which embeds this config in the build.
  config.extra = { ...(config.extra || {}), appVariant: 'beta', defaultFolder: FOLDER, defaultAppIcon: DEFAULT_ICON };

  config = withAppBuildGradle(config, (c) => {
    c.modResults.contents = applyBetaSuffix(c.modResults.contents);
    return c;
  });
  config = withStringsXml(config, (c) => {
    const item = (n, v) => AndroidConfig.Resources.buildResourceItem({ name: n, value: v, translatable: false });
    c.modResults = AndroidConfig.Strings.setStringItem(
      [
        item('maglev_default_folder', FOLDER),
        item('maglev_tile_label', APP_NAME),
        item('maglev_default_app_icon', DEFAULT_ICON),
      ],
      c.modResults,
    );
    return c;
  });
  // plugins/withAppIcons.js enables the Night Train alias instead of Teal (it asks isBetaBuild for the default).
  return config;
}

module.exports = withBetaBuild;
module.exports.applyBetaSuffix = applyBetaSuffix;
module.exports.isBetaBuild = isBetaBuild;
module.exports.betaVersion = betaVersion;
module.exports.MARKER = MARKER;
module.exports.SUFFIX = SUFFIX;
module.exports.FOLDER = FOLDER;
module.exports.APP_NAME = APP_NAME;
module.exports.DEFAULT_ICON = DEFAULT_ICON;
