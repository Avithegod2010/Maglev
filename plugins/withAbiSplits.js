// Expo config plugin: per-ABI APK splits (+ universal) for release builds.
// Needed because `expo prebuild --clean` regenerates android/ on every CI run.
const ABIS = ['armeabi-v7a', 'arm64-v8a', 'x86_64'];
const MARKER = 'maglev-abi-splits';

/**
 * ABIs to build. MAGLEV_ABIS (comma list) narrows it; CI sets arm64-v8a for com.maglev.pr builds (pull requests into
 * dev and other branches) to skip two thirds of the native compile. Unset means all three (releases).
 */
function resolveAbis(value) {
  const list = String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) return ABIS.slice();
  for (const abi of list) {
    if (!ABIS.includes(abi)) throw new Error(`withAbiSplits: unknown ABI "${abi}" in MAGLEV_ABIS`);
  }
  return list;
}

// The universal APK holds every ABI built. With only one, it would be that ABI's APK again under another versionCode,
// so a one-ABI build makes just the split APK.
const splitsBlock = (abis) => `
    // ${MARKER}
    splits {
        abi {
            reset()
            // An app bundle refuses ABI splits (issuetracker 402800800); bundleRelease builds the APK set instead.
            enable !gradle.startParameter.taskNames.any { it.toLowerCase().contains("bundle") }
            universalApk ${abis.length > 1}
            include ${abis.map((a) => `"${a}"`).join(', ')}
        }
    }
`;

// One scheme for every output: versionCode = base * 10 + ABI digit. Split APKs get their ABI digit; the
// universal APK and the app bundle (which bundletool turns into the Accrescent APK set) get digit 0.
// Android refuses an install whose versionCode is lower than the installed one, so all channels must share
// one scheme. See https://developer.android.com/build/configure-apk-splits (version codes for multiple APKs).
const ABI_DIGITS = { 'armeabi-v7a': 1, x86_64: 3, 'arm64-v8a': 4 };

/**
 * Builds that are not a release (pushes to dev, pull requests, the nightly run) carry MAGLEV_BUILD_LABEL, such as
 * "dev.123" or "pr.45". They get it as a versionName suffix and a base versionCode one below the release's. A dev
 * build with the release's versionCode and versionName never saw that release as newer; one below lets the release
 * always win, and still sits above every earlier release (a minor release is x.y.0, so one below is the previous
 * minor's .99). Empty or unset means a release build: nothing changes.
 */
function resolveBuildLabel(value) {
  const label = String(value ?? '').trim();
  if (label === '') return '';
  if (!/^(dev|pr)\.\d+$/.test(label)) throw new Error(`withAbiSplits: MAGLEV_BUILD_LABEL "${label}" must look like dev.123 or pr.45`);
  return label;
}

/** The base versionCode a build carries: the release's, or one below for a labelled build. */
function baseCodeFor(base, label = '') {
  return label ? base - 1 : base;
}

/** Mirror of the Gradle block below, so tests can pin the numbers. */
function versionCodeFor(base, abi, label = '') {
  return baseCodeFor(base, label) * 10 + (ABI_DIGITS[abi] || 0);
}

// Top-level (outside android {}). Uses the stable androidComponents API, which
// works on AGP 8.x and 9.x (applicationVariants / OutputFile were removed in 9).
const versionCodeBlock = (label) => `
// ${MARKER}-versioncodes
def abiCodes = ["armeabi-v7a": 1, "x86_64": 3, "arm64-v8a": 4]
androidComponents {
    onVariants(selector().all()) { variant ->
        variant.outputs.each { output ->
            def abiFilter = output.filters.find { it.filterType.name() == "ABI" }
            def base = output.versionCode.getOrElse(1)${label ? ' - 1' : ''}
            output.versionCode.set(base * 10 + abiCodes.get(abiFilter?.identifier, 0))
        }
    }
}
`;

const versionNameBlock = (label) => `
// ${MARKER}-versionname
android {
    buildTypes {
        release {
            versionNameSuffix "-${label}"
        }
    }
}
`;

/** Pure transform: inject splits + versionCode mapping into app/build.gradle text. Idempotent. */
function applyAbiSplits(src, abis = ['arm64-v8a', 'armeabi-v7a', 'x86_64'], label = '') {
  if (src.includes(MARKER)) return src;
  const m = /^android\s*\{[^\n]*\n/m.exec(src);
  if (!m) throw new Error('withAbiSplits: could not find `android {` block in app/build.gradle');
  const at = m.index + m[0].length;
  let out = src.slice(0, at) + splitsBlock(abis) + src.slice(at);
  if (!out.endsWith('\n')) out += '\n';
  return out + versionCodeBlock(label) + (label ? versionNameBlock(label) : '');
}

/** Pure transform for gradle.properties entries (array of {type,key,value}). */
function applyArchitectures(props, abis = ABIS) {
  const value = abis.join(',');
  const out = props.filter((p) => !(p.type === 'property' && p.key === 'reactNativeArchitectures'));
  out.push({ type: 'property', key: 'reactNativeArchitectures', value });
  return out;
}

function withAbiSplits(config) {
  const { withAppBuildGradle, withGradleProperties } = require('expo/config-plugins');
  const abis = resolveAbis(process.env.MAGLEV_ABIS);
  const label = resolveBuildLabel(process.env.MAGLEV_BUILD_LABEL);
  config = withAppBuildGradle(config, (c) => {
    c.modResults.contents = applyAbiSplits(c.modResults.contents, abis, label);
    return c;
  });
  config = withGradleProperties(config, (c) => {
    c.modResults = applyArchitectures(c.modResults, abis);
    return c;
  });
  return config;
}

module.exports = withAbiSplits;
module.exports.applyAbiSplits = applyAbiSplits;
module.exports.applyArchitectures = applyArchitectures;
module.exports.resolveAbis = resolveAbis;
module.exports.resolveBuildLabel = resolveBuildLabel;
module.exports.baseCodeFor = baseCodeFor;
module.exports.versionCodeFor = versionCodeFor;
module.exports.ABI_DIGITS = ABI_DIGITS;
