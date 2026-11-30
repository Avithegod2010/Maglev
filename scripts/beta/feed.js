#!/usr/bin/env node
// Writes feed.json for the beta release: what Maglev Beta's updater (and the next beta run) reads to learn which
// build is on the release. Same shape as a stable release's update manifest (schema, versionName, versionCode,
// minSdk, assets), plus the beta fields (ring, rcVersion, rcNumber, sha). Every number about an APK is read from the
// APK itself with aapt2, never computed.
//
//   node scripts/beta/feed.js <apk dir> <out file>
//
// Environment: AAPT2 (path to aapt2), RING, VERSION_NAME, VERSION_CODE (the base code), HEAD_SHA, RC_VERSION and
// RC_NUMBER (rc only). Each APK in <apk dir> must already carry its final name and the beta signature.

'use strict';

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ABI_DIGITS = { universal: 0, 'armeabi-v7a': 1, x86_64: 3, 'arm64-v8a': 4 };

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const [dir, outFile] = process.argv.slice(2);
if (!dir || !outFile) fail('usage: feed.js <apk dir> <out file>');
const env = process.env;
const base = Number(env.VERSION_CODE);
if (!Number.isInteger(base) || base < 1) fail(`VERSION_CODE must be a whole number, got "${env.VERSION_CODE}"`);

const assets = [];
let minSdk = null;
for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.apk')).sort()) {
  const file = path.join(dir, name);
  const abi = Object.keys(ABI_DIGITS).find((a) => name.endsWith(`-${a}.apk`));
  if (!abi) fail(`${name}: no ABI in its name`);
  const badging = execFileSync(env.AAPT2 || 'aapt2', ['dump', 'badging', file], { encoding: 'utf8' });
  const pkg = /package: name='([^']+)'/.exec(badging)?.[1];
  const code = Number(/versionCode='(\d+)'/.exec(badging)?.[1]);
  const sdk = Number(/sdkVersion:'(\d+)'/.exec(badging)?.[1]);
  if (pkg !== 'com.maglev.beta') fail(`${name} is ${pkg}, expected com.maglev.beta`);
  if (code !== base * 10 + ABI_DIGITS[abi]) fail(`${name} has versionCode ${code}, expected ${base * 10 + ABI_DIGITS[abi]}`);
  if (minSdk !== null && sdk !== minSdk) fail(`${name} has minSdk ${sdk}, the others ${minSdk}`);
  minSdk = sdk;
  const bytes = fs.readFileSync(file);
  assets.push({
    abi,
    name,
    versionCode: code,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  });
}
if (assets.length === 0) fail(`no APKs in ${dir}`);

const feed = {
  schema: 1,
  tag: 'beta',
  ring: env.RING,
  versionName: env.VERSION_NAME,
  versionCode: base,
  sha: env.HEAD_SHA,
  rcVersion: env.RING === 'rc' ? env.RC_VERSION : null,
  rcNumber: env.RING === 'rc' ? Number(env.RC_NUMBER) : null,
  publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  minSdk,
  assets,
};
fs.writeFileSync(outFile, JSON.stringify(feed, null, 2) + '\n');
console.log(JSON.stringify(feed, null, 2));
