#!/usr/bin/env node
/**
 * Builds constants/videoHosts.generated.ts from constants/videoHosts.json, the one list of video sites. Kotlin reads
 * the same JSON from the APK's assets (plugins/withShareIntents.js copies it at prebuild). scripts/test-video-sites.js
 * fails when the generated file is out of date.
 * Run: node scripts/gen-video-hosts.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'constants', 'videoHosts.generated.ts');

function render() {
  const { hosts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'constants', 'videoHosts.json'), 'utf8'));
  const rows = hosts.map((h) => `  { host: ${JSON.stringify(h.host)}, name: ${JSON.stringify(h.name)}, path: ${JSON.stringify(h.path)} },`);
  return [
    '// generated — run node scripts/gen-video-hosts.js (source: constants/videoHosts.json)',
    '/* eslint-disable */',
    'export interface VideoHostRule {',
    '  host: string;',
    '  name: string;',
    '  /** A regular expression on the path (no query) that one video\'s page matches. */',
    '  path: string;',
    '}',
    '',
    'export const VIDEO_HOST_RULES: readonly VideoHostRule[] = [',
    ...rows,
    '];',
    '',
  ].join('\n');
}

if (require.main === module) {
  fs.writeFileSync(OUT, render());
  console.log(`wrote ${path.relative(ROOT, OUT)}`);
}
module.exports = { render, OUT };
