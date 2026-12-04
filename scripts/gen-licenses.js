#!/usr/bin/env node
/**
 * Writes the two bundled data files the About pages read, so nothing is hand-written or fetched:
 *   constants/licenses.generated.ts      runtime dependencies (package.json) + pixelarticons + librqbit + LAME + adblock-rust and
 *                                        the filter lists, with licences (texts of the LGPL ones in assets/licenses)
 *   constants/releaseNotes.generated.ts  release-notes/<version>.md for every version
 * Licences come from node_modules/<pkg>/package.json; librqbit's from native/maglev-core/vendor/librqbit/Cargo.toml.
 * Other Rust crates are left out (except the two MPL-2.0 ones adblock's css-validation feature brings in, versions from
 * Cargo.lock): their licences cannot be read offline, and we do not guess.
 * Run: node scripts/gen-licenses.js   (node_modules must be installed)
 */
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function repoUrl(p) {
  let u = typeof p.repository === 'string' ? p.repository : p.repository && p.repository.url;
  if (!u) return p.homepage || '';
  u = u.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://');
  if (/^github:/.test(u)) u = 'https://github.com/' + u.slice(7);
  if (!/^https:\/\//.test(u)) return p.homepage || '';
  const dir = p.repository && p.repository.directory;
  return dir && /github\.com/.test(u) ? `${u}/tree/HEAD/${dir}` : u;
}

const rows = [];
const names = [...Object.keys(pkg.dependencies), 'pixelarticons'].filter((n) => n !== 'maglev-engine');
for (const name of names) {
  const f = path.join(root, 'node_modules', name, 'package.json');
  if (!fs.existsSync(f)) throw new Error(`${name} is not installed; install dependencies first`);
  const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  const license = typeof p.license === 'string' ? p.license : p.license && p.license.type;
  if (!license) throw new Error(`${name} has no license field`);
  rows.push({ name, version: p.version, license, url: repoUrl(p) });
}

const toml = fs.readFileSync(path.join(root, 'native/maglev-core/vendor/librqbit/Cargo.toml'), 'utf8');
const field = (k) => (toml.match(new RegExp(`^${k}\\s*=\\s*"([^"]+)"`, 'm')) || [])[1];
if (!field('license')) throw new Error('librqbit license not found in vendored Cargo.toml');
rows.push({ name: field('name'), version: field('version'), license: field('license'), url: field('repository') || '' });

// The browser's filter engine and the lists the APK carries. adblock's version is the exact pin in maglev-core's
// Cargo.toml; its licence is the one its crate declares (MPL-2.0, https://crates.io/crates/adblock). The lists'
// licences: https://easylist.to/pages/licence.html and https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE.
const core = fs.readFileSync(path.join(root, 'native/maglev-core/Cargo.toml'), 'utf8');
const adblock = (core.match(/^adblock = \{ version = "=([^"]+)"/m) || [])[1];
if (!adblock) throw new Error('adblock is not pinned in native/maglev-core/Cargo.toml');
rows.push({ name: 'adblock-rust', version: adblock, license: 'MPL-2.0', url: 'https://github.com/brave/adblock-rust' });
// adblock's `css-validation` feature compiles Servo's CSS parser and selector matcher into the library (MPL-2.0, as each
// crate declares). Their versions are the ones native/maglev-core/Cargo.lock resolves.
const coreLock = fs.readFileSync(path.join(root, 'native/maglev-core/Cargo.lock'), 'utf8');
const locked = (crate) => {
  const v = (coreLock.match(new RegExp(`\\[\\[package\\]\\]\\nname = "${crate}"\\nversion = "([^"]+)"`)) || [])[1];
  if (!v) throw new Error(`${crate} is not in native/maglev-core/Cargo.lock`);
  return v;
};
rows.push({ name: 'cssparser', version: locked('cssparser'), license: 'MPL-2.0', url: 'https://github.com/servo/rust-cssparser' });
rows.push({ name: 'selectors', version: locked('selectors'), license: 'MPL-2.0', url: 'https://github.com/servo/stylo' });
rows.push({ name: 'EasyList and EasyPrivacy', version: 'daily', license: 'GPL-3.0-or-later', url: 'https://easylist.to/' });
rows.push({ name: "uBlock Origin's filter lists", version: 'daily', license: 'GPL-3.0', url: 'https://github.com/uBlockOrigin/uAssets' });
// The redirect resources and scriptlets the APK carries (scripts/build-filter-resources.js, pinned in
// scripts/filter-resources.lock.json): uBlock Origin's scriptlets and web accessible resources (GPL-3.0) and Brave's
// adblock-resources (MPL-2.0).
const resLock = JSON.parse(fs.readFileSync(path.join(root, 'scripts/filter-resources.lock.json'), 'utf8'));
rows.push({ name: "uBlock Origin's scriptlets and redirect resources", version: resLock.ubo.tag, license: 'GPL-3.0', url: 'https://github.com/gorhill/uBlock' });
rows.push({ name: 'adblock-resources (Brave)', version: resLock.brave.commit.slice(0, 7), license: 'MPL-2.0', url: 'https://github.com/brave/adblock-resources' });
rows.push({ name: "HaGeZi's Multi Pro domain list", version: 'daily', license: 'GPL-3.0', url: 'https://github.com/hagezi/dns-blocklists' });
rows.push({ name: 'StevenBlack hosts', version: 'daily', license: 'MIT', url: 'https://github.com/StevenBlack/hosts' });
// LAME is compiled into the native library through the `mp3lame-sys` crate (pinned in native/maglev-core/Cargo.toml, which
// carries LAME 4.0). LAME is LGPL-2.0-or-later and the crate that builds it declares LGPL-3.0, so both texts are kept in
// assets/licenses (like pixelarticons') and the row links to that folder. The library is linked statically and its source
// is public, which is what lets anyone relink it.
rows.push({
  name: 'LAME',
  version: '4.0',
  license: 'LGPL-2.0-or-later, via mp3lame-sys (LGPL-3.0)',
  url: 'https://github.com/Kaos599/Maglev/tree/main/assets/licenses',
});

rows.sort((a, b) => a.name.localeCompare(b.name));
const q = (s) => JSON.stringify(s);
const lic =
  `// generated by node scripts/gen-licenses.js; do not edit\n` +
  `export interface LicenseRow {\n  name: string;\n  version: string;\n  license: string;\n  url: string;\n}\n\n` +
  `export const LICENSES: readonly LicenseRow[] = [\n` +
  rows.map((r) => `  { name: ${q(r.name)}, version: ${q(r.version)}, license: ${q(r.license)}, url: ${q(r.url)} },`).join('\n') +
  `\n];\n`;
fs.writeFileSync(path.join(root, 'constants/licenses.generated.ts'), lic);

const dir = path.join(root, 'release-notes');
const notes = fs.readdirSync(dir).filter((f) => /^\d+\.\d+(\.\d+)?\.md$/.test(f)).sort();
const rn =
  `// generated by node scripts/gen-licenses.js from release-notes/*.md; do not edit\n` +
  `export const RELEASE_NOTES: Readonly<Record<string, string>> = {\n` +
  notes.map((f) => `  ${q(f.replace(/\.md$/, ''))}: ${q(fs.readFileSync(path.join(dir, f), 'utf8').trim())},`).join('\n') +
  `\n};\n`;
fs.writeFileSync(path.join(root, 'constants/releaseNotes.generated.ts'), rn);
console.log(`licenses: ${rows.length} rows, release notes: ${notes.length} versions`);
