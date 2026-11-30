// Expo config plugin: pull request and branch builds install next to the real app instead of over it.
//
// With MAGLEV_APP_VARIANT=pr at prebuild time, the application id becomes com.maglev.pr and the launcher shows
// "Maglev PR". Without it (local builds, F-Droid, releases) nothing changes.
//
// Only the application id changes, through applicationIdSuffix. The Kotlin namespace stays com.maglev, so class names
// keep working as written: .MainActivity, the launcher icon aliases (com.maglev.MaglevIcon_*), the share card
// (com.maglev.engine.share.QuickShareActivity). Everything that names the package at run time reads
// context.packageName or the ${applicationId} manifest placeholder (the FileProvider authority), so it follows the
// suffix. Two apps with different ids keep separate data, settings, notification channels and background work.
// Docs: https://developer.android.com/build/configure-app-module#change_the_application_id_for_testing
//       https://developer.android.com/build/build-variants#change-app-id
const MARKER = 'maglev-pr-build';
const SUFFIX = '.pr';
const NAME_SUFFIX = ' PR';

const GRADLE_BLOCK = `
// ${MARKER}
android {
    defaultConfig {
        applicationIdSuffix "${SUFFIX}"
    }
}
`;

/** True when this prebuild is a pull request or branch build. */
function isPrBuild(env = process.env) {
  return String(env.MAGLEV_APP_VARIANT || '').trim().toLowerCase() === 'pr';
}

/** Pure transform: append the applicationIdSuffix block to app/build.gradle text. Idempotent. */
function applyPrSuffix(src) {
  if (src.includes(MARKER)) return src;
  if (!/^android\s*\{/m.test(src)) throw new Error('withPrBuild: could not find `android {` block in app/build.gradle');
  return (src.endsWith('\n') ? src : src + '\n') + GRADLE_BLOCK;
}

function withPrBuild(config) {
  if (!isPrBuild()) return config;
  const { withAppBuildGradle } = require('expo/config-plugins');
  // Expo writes app_name (the launcher label, also used by the icon aliases) from config.name.
  if (!String(config.name || '').endsWith(NAME_SUFFIX)) config.name = `${config.name || 'Maglev'}${NAME_SUFFIX}`;
  return withAppBuildGradle(config, (c) => {
    c.modResults.contents = applyPrSuffix(c.modResults.contents);
    return c;
  });
}

module.exports = withPrBuild;
module.exports.applyPrSuffix = applyPrSuffix;
module.exports.isPrBuild = isPrBuild;
module.exports.MARKER = MARKER;
module.exports.SUFFIX = SUFFIX;
