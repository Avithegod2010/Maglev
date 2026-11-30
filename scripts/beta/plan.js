#!/usr/bin/env node
// Decides what one run of .github/workflows/beta.yml does: build or skip, and with which versionCode and versionName.
// The same rules run twice: once before the build (job `plan`) and again right before the release is touched (job
// `publish`), because the release may have changed while the build ran.
//
//   node scripts/beta/plan.js
//
// Reads from the environment:
//   RING          nightly | rc
//   HEAD_SHA      the commit being built
//   BASE_VERSION  app.json's version at that commit (for the nightly's name)
//   RC_VERSION    rc only: the stable version this is a candidate for, e.g. 1.2 or 1.2.1
//   RC_NUMBER     rc only, optional: the candidate's number; default one more than the RC on the feed, else 1
//   REPLACE_RC    "true" when the owner withdraws an RC that is up by running a nightly by hand
//   FORCE         "true" to build a nightly even when dev hasn't moved since the last one (a run by hand)
//   FEED          path to the feed.json now on the beta release; missing or empty when there is none
//   NOW           optional ISO time, for trying the rules by hand
//   EXPECT_CODE   publish only: the versionCode the plan chose. Only the skip and refuse rules run, and the code
//                 must still be above the feed's
// Writes key=value lines to $GITHUB_OUTPUT (or stdout): build, reason, version_code, version_name, file_stem,
// rc_version, rc_number, prev_sha. Exits 1 on a request that is wrong (a bad version, an RC for a released version, a
// code that wouldn't grow), 0 with build=false on a skip.
//
// The rules, from the beta channel model (specs/beta-channel):
//   - versionCode base = days since EPOCH * 100 + the build's number that UTC day (0 to 99); the APK's code is
//     base * 10 + ABI digit (plugins/withAbiSplits.js). Nightlies and RCs share it, so a later build always has a
//     higher code, whatever its ring. A base that is not above the feed's is refused.
//   - a nightly builds nothing while the feed holds an RC whose stable tag (v<version>, or v<version>-<suffix>)
//     doesn't exist yet, unless REPLACE_RC.
//   - an RC for a version that already has its stable tag is refused.

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');

// Fixed for good: changing it would make later codes lower than earlier ones.
const EPOCH = Date.UTC(2026, 10, 1); // 2026-11-01
const DAY = 86400000;
const MAX_BASE = 209999999; // base * 10 + 9 must stay under Android's 2100000000

function out(values) {
  const text = Object.entries(values).map(([k, v]) => `${k}=${v ?? ''}`).join('\n') + '\n';
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, text);
  process.stdout.write(text);
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function readFeed(file) {
  if (!file || !fs.existsSync(file) || fs.statSync(file).size === 0) return null;
  try {
    const feed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(feed.versionCode)) fail('feed.json on the beta release has no whole-number versionCode');
    return feed;
  } catch (e) {
    fail(`feed.json on the beta release is not valid JSON: ${e.message}`);
  }
}

/**
 * True when a stable tag for <version> exists on origin: v<version>, or v<version>-<suffix> (0.x's -beta tags, and
 * the tags old updaters can't read, such as v3.0.0-a26). Not v<version>.<more>: v1.2.1 doesn't release 1.2.
 */
function stableTagExists(version) {
  const res = execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' });
  const tag = new RegExp(`\\srefs/tags/v${version.replace(/\./g, '\\.')}(-[^/^]+)?$`);
  return res.split('\n').some((line) => tag.test(line.trim()));
}

function main(env = process.env) {
  const ring = env.RING;
  if (ring !== 'nightly' && ring !== 'rc') fail(`RING must be nightly or rc, got "${ring}"`);
  const sha = String(env.HEAD_SHA || '');
  if (!/^[0-9a-f]{40}$/.test(sha)) fail(`HEAD_SHA must be a full commit sha, got "${sha}"`);
  const short = sha.slice(0, 7);
  const now = env.NOW ? Date.parse(env.NOW) : Date.now();
  if (!Number.isFinite(now) || now < EPOCH) fail('the clock is before the beta epoch');
  const feed = readFeed(env.FEED);

  const rcUp = !!feed && feed.ring === 'rc' && !!feed.rcVersion && !stableTagExists(feed.rcVersion);
  let rcVersion = '';
  let rcNumber = '';

  if (ring === 'nightly') {
    if (rcUp && env.REPLACE_RC !== 'true') {
      return out({ build: 'false', reason: `Skipped: RC ${feed.rcVersion} is up. Run by hand with replace_rc to withdraw it.` });
    }
    if (feed && feed.ring === 'nightly' && feed.sha === sha && env.FORCE !== 'true') {
      return out({ build: 'false', reason: `Skipped: dev has not moved since the last nightly (${short}).` });
    }
  } else {
    rcVersion = String(env.RC_VERSION || '').trim();
    if (!/^\d+\.\d+(\.\d+)?$/.test(rcVersion)) fail(`RC version must look like 1.2 or 1.2.1, got "${rcVersion}"`);
    if (stableTagExists(rcVersion)) fail(`v${rcVersion} is already released; an RC for it would never be replaced by its stable tag`);
    const given = String(env.RC_NUMBER || '').trim();
    if (given) {
      if (!/^[1-9]\d{0,2}$/.test(given)) fail(`RC number must be 1 to 999, got "${given}"`);
      rcNumber = given;
    } else {
      rcNumber = String(feed && feed.ring === 'rc' && feed.rcVersion === rcVersion ? (Number(feed.rcNumber) || 0) + 1 : 1);
    }
  }

  const feedBase = feed ? feed.versionCode : 0;
  if (env.EXPECT_CODE) {
    // Publish: the code was chosen before the build, perhaps on the previous UTC day. It only has to still be
    // above whatever is on the feed now.
    const planned = Number(env.EXPECT_CODE);
    if (!(planned > feedBase)) fail(`versionCode ${planned} is no longer above ${feedBase} on the feed; run it again`);
    return out({ build: 'true', reason: `Still accepted: versionCode ${planned} is above ${feedBase}` });
  }

  const days = Math.floor((now - EPOCH) / DAY);
  const n = feed && Math.floor(feedBase / 100) === days ? (feedBase % 100) + 1 : 0;
  if (n > 99) fail('100 beta builds today already; the versionCode scheme has no room for another');
  const base = days * 100 + n;
  if (base > MAX_BASE) fail('the versionCode scheme ran out of room');
  if (base <= feedBase) fail(`versionCode ${base} is not above ${feedBase} on the feed; testers could not install it`);

  const date = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
  let name;
  if (ring === 'nightly') {
    const m = /^(\d+)\.(\d+)/.exec(String(env.BASE_VERSION || ''));
    if (!m) fail(`BASE_VERSION must start with <major>.<minor>, got "${env.BASE_VERSION}"`);
    // dev is working toward the next minor version.
    name = `${m[1]}.${Number(m[2]) + 1}-nightly.${date}.${n}+${short}`;
  } else {
    name = `${rcVersion}-rc.${rcNumber}+${short}`;
  }
  out({
    build: 'true',
    reason: `${ring === 'rc' ? 'RC' : 'Nightly'} ${name}, versionCode ${base}`,
    version_code: String(base),
    version_name: name,
    // GitHub rewrites some characters in asset names; keep file names to letters, digits, dots and dashes.
    file_stem: `MaglevBeta-${name.replace(/\+/g, '-')}`,
    rc_version: rcVersion,
    rc_number: rcNumber,
    prev_sha: feed && /^[0-9a-f]{40}$/.test(String(feed.sha)) ? feed.sha : '',
  });
}

main();
