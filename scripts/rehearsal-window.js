#!/usr/bin/env node
/**
 * The window stress test for a rehearsal fork (handbook/updater-rehearsal.md): fills the fork's release list with
 * releases 1.1 to 1.1.2 can't use, so you can watch what a 1.1.2 phone and the release workflow's window check do
 * when the newest release those phones can install is pushed down the 20 places they read.
 *
 * Each filler release has a tag 0.23 to 1.1.2 can't read (`v9.0-fill01`, `v9.0-fill02`, …), one tiny file and no
 * latest mark, so nothing installs it. `--beta` also adds a `beta` prerelease, which takes one place for good, as
 * the real repository's rolling beta does.
 *
 * Refuses to run against Kaos599/Maglev, whatever the arguments.
 *
 * Usage (GH_TOKEN with write access to the fork):
 *   node scripts/rehearsal-window.js --repo <owner>/<fork> add <count> [--beta]
 *   node scripts/rehearsal-window.js --repo <owner>/<fork> status
 *   node scripts/rehearsal-window.js --repo <owner>/<fork> clean
 * `status` runs the same window check as the release workflow, against the fork.
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const REAL_REPO = 'Kaos599/Maglev';
const API = 'https://api.github.com';
const FILL = /^v9\.0-fill\d{2}$/;

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const at = argv.indexOf('--repo');
const repo = at >= 0 ? argv[at + 1] : '';
const beta = argv.includes('--beta');
const [cmd, countArg] = argv.filter((a, i) => !a.startsWith('--') && i !== at + 1);
if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo || '')) fail('--repo <owner>/<fork> is required');
if (repo.toLowerCase() === REAL_REPO.toLowerCase()) fail(`this fills a release list with junk; never run it against ${REAL_REPO}`);
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!token) fail('set GH_TOKEN to a token that can write the fork\'s releases');

async function api(method, url, body, headers = {}) {
  const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'maglev-rehearsal',
      ...headers,
    },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  if (!res.ok && res.status !== 404) fail(`${method} ${url} answered ${res.status}: ${await res.text()}`);
  return res.status === 204 || res.status === 404 ? null : res.json();
}

async function releases() {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await api('GET', `/repos/${repo}/releases?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function addOne(tag, prerelease) {
  const branch = (await api('GET', `/repos/${repo}`)).default_branch;
  const r = await api('POST', `/repos/${repo}/releases`, {
    tag_name: tag,
    target_commitish: branch,
    name: `Rehearsal filler ${tag}`,
    body: 'Rehearsal filler: a release 0.23 to 1.1.2 cannot read. Delete with scripts/rehearsal-window.js clean.',
    draft: false,
    prerelease,
    make_latest: 'false',
  });
  const upload = r.upload_url.replace(/\{.*$/, '');
  await api('POST', `${upload}?name=filler.txt`, Buffer.from(`${tag}\n`), { 'Content-Type': 'text/plain' });
  console.log(`added ${tag}${prerelease ? ' (prerelease)' : ''}`);
}

async function main() {
  if (cmd === 'add') {
    const count = Number(countArg);
    if (!Number.isInteger(count) || count < 1 || count > 40) fail('add <count>: 1 to 40');
    const have = (await releases()).map((r) => r.tag_name);
    if (beta && !have.includes('beta')) await addOne('beta', true);
    let n = have.filter((t) => FILL.test(t)).length;
    for (let i = 0; i < count; i++) {
      n++;
      // Spaced out so GitHub orders them by creation time, as it does real releases.
      await addOne(`v9.0-fill${String(n).padStart(2, '0')}`, false);
      await new Promise((r) => setTimeout(r, 1500));
    }
    return;
  }
  if (cmd === 'status') {
    const list = (await releases()).filter((r) => !r.draft);
    console.log('Newest first, as an unauthenticated reader sees them:');
    list.slice(0, 22).forEach((r, i) => console.log(`  ${String(i + 1).padStart(2)}  ${r.tag_name}${r.prerelease ? '  (prerelease)' : ''}`));
    try {
      execFileSync('node', [path.join(__dirname, 'check-updater-reach.js'), 'window'], {
        stdio: 'inherit',
        env: { ...process.env, GITHUB_REPOSITORY: repo },
      });
    } catch {
      console.log('The window check fails: the release workflow would refuse to publish now.');
    }
    return;
  }
  if (cmd === 'clean') {
    for (const r of await releases()) {
      if (!FILL.test(r.tag_name) && !(beta && r.tag_name === 'beta')) continue;
      await api('DELETE', `/repos/${repo}/releases/${r.id}`);
      await api('DELETE', `/repos/${repo}/git/refs/tags/${encodeURIComponent(r.tag_name)}`);
      console.log(`deleted ${r.tag_name}`);
    }
    return;
  }
  fail('usage: rehearsal-window.js --repo <owner>/<fork> add <count> [--beta] | status | clean [--beta]');
}

main().catch((e) => fail(e && e.message ? e.message : String(e)));
