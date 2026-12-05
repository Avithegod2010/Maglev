// A big Rust file can keep its struct and shared helpers in `name.rs` and move its methods into a sibling
// `name/` folder (engine.rs + engine/*.rs). Source checks that used to read the one file read the root and
// every file in its folder as one text, so a method moving between those files does not hide it from a check.
const fs = require('fs');
const path = require('path');

const repoRoot = path.join(__dirname, '..', '..');

// The root file first, then the folder's files in name order.
function rustModuleFiles(rel) {
  const dir = rel.replace(/\.rs$/, '');
  const absDir = path.join(repoRoot, dir);
  const children = fs.existsSync(absDir)
    ? fs.readdirSync(absDir).filter((f) => f.endsWith('.rs')).sort().map((f) => `${dir}/${f}`)
    : [];
  return [rel, ...children];
}

// `transform` runs on each file before joining (for example a comment stripper, so a comment never spans files).
function readRustModule(rel, transform = (s) => s) {
  return rustModuleFiles(rel)
    .map((f) => transform(fs.readFileSync(path.join(repoRoot, f), 'utf8')))
    .join('\n');
}

module.exports = { rustModuleFiles, readRustModule };
