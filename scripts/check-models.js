#!/usr/bin/env node
// Runs the TLC model checker on every state-machine model under specs/ and compares each result with what the
// model's .cfg says it should be.
//
//   node scripts/check-models.js                       every .cfg under specs/
//   node scripts/check-models.js specs/share-handoff   one folder (or one .cfg file)
//   node scripts/check-models.js --jobs 2              use 2 cores (default: every core)
//   node scripts/check-models.js --skip-unchanged      skip a model whose inputs haven't changed since it last passed
//                                                      (CI on pull requests into dev and pushes to dev)
//   node scripts/check-models.js --must-pass           only the must-pass models
//   node scripts/check-models.js --mapped-code <base>  run no model: name each model whose code (its folder's
//                                                      code-paths.txt) changed between <base> and HEAD
//
// A model's inputs are its .cfg, every .tla in its folder (the spec and its helper modules), the TLC jar, this script
// and the Java version. TLC reads nothing else, so the same inputs give the same result, and a model whose inputs
// match a run where it passed is skipped: that run left a marker named by their hash in .cache/models/passed/. A
// changed .tla runs every .cfg in its folder again, rejected designs included, so the reason each was rejected stays
// checked; a changed .cfg runs only itself; a README runs nothing.
//
// The must-pass models are the shipped designs (expected to pass) of the features listed in MUST_PASS_FOLDERS.
//
// TLC never reads the app's code, so a code change can't make a model fail. What can go wrong is the code drifting
// from the model's action table. Each folder's code-paths.txt lists the files its README maps actions to (a line
// ending in / is a whole folder); --mapped-code turns a change to one of them into a warning naming the model, and
// every run fails when a listed path no longer exists, so a rename can't quietly drop the mapping.
//
// A model gets 5 minutes. One that needs longer says so in its leading comment lines, as "\* timeout: <seconds>"
// (at most 15 minutes); the limit is what keeps the models small, so raise it for one model, not for all.
//
// Models run side by side, one TLC (one Java process) each, sharing the cores: a heavy model gets half of them as TLC
// workers, every other model one. The heaviest start first, by the times of the last run on this machine
// (.cache/models/timings.json), so the run doesn't end waiting on one long model. Results print in the order the
// files sort, whichever finishes first.
//
// The first line of each .cfg states the expected result:
//   \* expect: pass                          TLC must find no broken rule
//   \* expect: fail LatestShown              TLC must report that this rule breaks
//   \* expect: fail LatestShown in 4 steps   ...and on the shortest path, which is this many steps long
// A design that was tried and rejected keeps its .cfg with "fail", so the reason it was rejected is checked too.
//
// Which .tla a .cfg checks: the one named on line 2 as "\* module: Name", else the .tla with the same name as the
// .cfg, else the only .tla in the folder. A folder with helper modules needs the "module:" line.
//
// Needs Java 11 or newer. TLC comes from the official tlaplus release, downloaded once into .cache/tla/ and checked
// against a pinned sha256 so a changed file is never run. No npm dependencies.

'use strict';

const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SPECS = path.join(ROOT, 'specs');
const CACHE = path.join(ROOT, '.cache', 'tla');
const JAR = path.join(CACHE, 'tla2tools.jar');
// What this script remembers between runs: how long each model took (timings.json).
const STATE = path.join(ROOT, '.cache', 'models');
const TIMINGS = path.join(STATE, 'timings.json');
const PASSED = path.join(STATE, 'passed');
// The features whose shipped designs --must-pass runs: the updater, the transfer rules, link downloads, the service
// restart, torrents, file downloads and the beta channel. A folder not there yet is ignored.
const MUST_PASS_FOLDERS = new Set([
  'app-updater', 'transfer-rules', 'link-downloads', 'service-restart', 'torrents', 'download-files', 'beta-channel',
]);
// CI caches .cache/tla under a key with this version in it, so change both together.
const TLA_VERSION = '1.7.4';
const JAR_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar`;
const JAR_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
// A model meant to be run on every pull request finishes in seconds. Past this, the constants are too big.
const TLC_TIMEOUT_SECS = 5 * 60;
const TLC_MAX_TIMEOUT_SECS = 15 * 60;
const TLC_MAX_OUTPUT = 64 * 1024 * 1024;
// A model that took longer than this last time (or one expected to pass that has no time yet, since those explore
// every state) is heavy: it gets several TLC workers. Every other model runs on one worker, side by side with others.
const HEAVY_SECS = 10;

// The .cfg keywords TLC knows. A rule list ends at the next one.
const CFG_KEYWORDS = new Set([
  'CONSTANT', 'CONSTANTS', 'INIT', 'NEXT', 'SPECIFICATION', 'INVARIANT', 'INVARIANTS', 'PROPERTY', 'PROPERTIES',
  'SYMMETRY', 'VIEW', 'CONSTRAINT', 'CONSTRAINTS', 'ACTION_CONSTRAINT', 'ACTION_CONSTRAINTS', 'CHECK_DEADLOCK',
  'POSTCONDITION', 'ALIAS',
]);

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** { major, text } for the java on the PATH (text is its full -version output), or null when there is none. */
function javaVersion() {
  const r = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (r.error) return null;
  const text = `${r.stderr}${r.stdout}`.trim();
  // "openjdk version "21.0.10"" or, before Java 9, "java version "1.8.0_392"".
  const m = /version "(\d+)(?:\.(\d+))?/.exec(text);
  if (!m) return { major: 0, text };
  return { major: m[1] === '1' ? Number(m[2]) : Number(m[1]), text };
}

function stop(message) {
  console.error(message);
  process.exit(2);
}

async function ensureJar() {
  if (fs.existsSync(JAR) && sha256(JAR) === JAR_SHA256) return;
  fs.mkdirSync(CACHE, { recursive: true });
  console.log(`Downloading TLC (tla2tools.jar v${TLA_VERSION}) into ${path.relative(ROOT, CACHE)}/ ...`);
  const offline = `Run once online, or put tla2tools.jar v${TLA_VERSION} in .cache/tla/.`;
  let res;
  try {
    res = await fetch(JAR_URL);
  } catch (e) {
    stop(`Couldn't download TLC from ${JAR_URL} (${e.cause?.code ?? e.message}). ${offline}`);
  }
  if (!res.ok) stop(`Couldn't download TLC: HTTP ${res.status} from ${JAR_URL}. ${offline}`);
  const tmp = `${JAR}.part`;
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const got = sha256(tmp);
  if (got !== JAR_SHA256) {
    fs.rmSync(tmp, { force: true });
    stop(`The downloaded tla2tools.jar has sha256 ${got}, expected ${JAR_SHA256}. Not running it.`);
  }
  fs.renameSync(tmp, JAR);
}

/** Every .cfg under dir, sorted, skipping nothing: the template is checked too, so it stays a working model. */
function findCfgs(target) {
  if (fs.statSync(target).isFile()) return target.endsWith('.cfg') ? [target] : [];
  const out = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const p = path.join(target, entry.name);
    if (entry.isDirectory()) out.push(...findCfgs(p));
    else if (entry.name.endsWith('.cfg')) out.push(p);
  }
  return out.sort();
}

/** { kind: 'pass' } or { kind: 'fail', rule, steps? }, from the cfg's first line; null when the line is missing. */
function readExpectation(lines) {
  const first = (lines[0] ?? '').trim();
  if (/^\\\*\s*expect:\s*pass\s*$/.test(first)) return { kind: 'pass' };
  const m = /^\\\*\s*expect:\s*fail\s+(\w+)(?:\s+in\s+(\d+)\s+steps?)?\s*$/.exec(first);
  if (!m) return null;
  return { kind: 'fail', rule: m[1], steps: m[2] === undefined ? null : Number(m[2]) };
}

/** The rules a cfg asks TLC to check: names listed after INVARIANT(S) and PROPERTY(IES). */
function readRules(text) {
  const words = text
    .replace(/\(\*[\s\S]*?\*\)/g, ' ')
    .replace(/\\\*.*$/gm, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const rules = { invariants: [], properties: [] };
  let into = null;
  for (const w of words) {
    if (CFG_KEYWORDS.has(w)) {
      into = /^INVARIANTS?$/.test(w) ? rules.invariants : /^PROPERT(Y|IES)$/.test(w) ? rules.properties : null;
    } else if (into) {
      into.push(w);
    }
  }
  return rules;
}

/** { spec } for the .tla this cfg checks, or { error } saying why there is no single answer. */
function specFor(cfg, lines) {
  const dir = path.dirname(cfg);
  const named = /^\\\*\s*module:\s*(\w+)\s*$/.exec((lines[1] ?? '').trim());
  if (named) {
    const file = path.join(dir, `${named[1]}.tla`);
    return fs.existsSync(file) ? { spec: file } : { error: `line 2 names module ${named[1]}, but there is no ${named[1]}.tla here` };
  }
  const same = cfg.replace(/\.cfg$/, '.tla');
  if (fs.existsSync(same)) return { spec: same };
  const tlas = fs.readdirSync(dir).filter((f) => f.endsWith('.tla'));
  if (tlas.length === 1) return { spec: path.join(dir, tlas[0]) };
  if (tlas.length === 0) return { error: 'there is no .tla in this folder' };
  return { error: `the folder has ${tlas.length} .tla files (${tlas.join(', ')}). Name the one to check on line 2: "\\* module: <Name>"` };
}

/**
 * Runs TLC and reads its result. A model expected to fail runs on one worker: TLC then explores states breadth-first
 * in a fixed order, so it reports the shortest path, and when two rules break, the same one on every run. A model
 * expected to pass explores every state either way, so it uses every core.
 *
 * Every model gets its own Java process. TLC keeps its state in static fields that nothing resets between models
 * (TLCGlobals, and the UniqueString table that also holds each variable's slot), and TLC.main always ends with
 * System.exit, so two models can't safely share one JVM.
 */
function runTlc(cfg, spec, workers, rules, heapMb, timeoutSecs) {
  const meta = path.join(CACHE, 'states', `${path.basename(path.dirname(cfg))}-${path.basename(cfg, '.cfg')}-${process.pid}-${workers}`);
  // TLC copies the standard modules (Naturals.tla, Sequences.tla...) into java.io.tmpdir before parsing. Two TLCs
  // sharing one folder read each other's half-written copies, so each gets its own.
  const tmp = `${meta}-tmp`;
  fs.mkdirSync(tmp, { recursive: true });
  const args = [
    '-XX:+UseParallelGC',
    `-Xmx${heapMb}m`,
    `-Djava.io.tmpdir=${tmp}`,
    '-cp', JAR, 'tlc2.TLC',
    '-config', path.relative(path.dirname(spec), cfg),
    '-workers', workers,
    '-metadir', meta, // TLC's working files go to .cache, not next to the spec
    path.basename(spec),
  ];
  return new Promise((resolve) => {
    const child = spawn('java', args, { cwd: path.dirname(spec), stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    let stopped = null;
    const collect = (b) => {
      size += b.length;
      if (size > TLC_MAX_OUTPUT) {
        if (!stopped) {
          stopped = 'ENOBUFS';
          child.kill('SIGKILL');
        }
        return;
      }
      chunks.push(b);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      stopped = 'ETIMEDOUT';
      child.kill('SIGKILL');
    }, timeoutSecs * 1000);
    let spawnError = null;
    child.on('error', (e) => {
      spawnError = e;
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      fs.rmSync(meta, { recursive: true, force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
      resolve(readTlc({ status, out: Buffer.concat(chunks).toString('utf8'), stopped, spawnError }, rules, timeoutSecs));
    });
  });
}

/** TLC's result from its exit code and output. */
function readTlc({ status, out, stopped, spawnError }, rules, timeoutSecs) {
  if (stopped === 'ETIMEDOUT') {
    return { kind: 'error', reason: `TLC ran longer than ${timeoutSecs} seconds; shrink the constants in the .cfg`, out: '' };
  }
  if (stopped === 'ENOBUFS') {
    return { kind: 'error', reason: 'TLC printed more than 64 MB; shrink the constants in the .cfg', out: '' };
  }
  if (spawnError) return { kind: 'error', reason: `Java didn't run: ${spawnError.message}`, out };
  // TLC prints a Progress line every minute on a long run, then the final count: take the last one, not the first.
  const states = [...out.matchAll(/([\d,]+) distinct states found/g)].at(-1)?.[1]?.replace(/,/g, '');
  const steps = [...out.matchAll(/^State (\d+):/gm)].reduce((n, m) => Math.max(n, Number(m[1]) - 1), 0);
  const broken = /^Error: (?:Invariant|Action property) (\w+) is violated/m.exec(out);
  if (broken) return { kind: 'fail', rule: broken[1], steps, out };
  if (/^Error: Temporal properties were violated/m.test(out)) {
    // TLC doesn't say which temporal property broke. With only one listed, it can only be that one.
    const rule = rules.properties.length === 1 ? rules.properties[0] : null;
    return { kind: 'fail', rule, temporal: true, steps, out };
  }
  if (/^Error: Deadlock reached/m.test(out)) return { kind: 'fail', rule: 'deadlock', steps, out };
  if (status === 0 && /No error has been found/.test(out)) return { kind: 'pass', states, out };
  return { kind: 'error', reason: 'TLC stopped with an error', out };
}

/** TLC's counterexample: from the error line to the summary line. */
function trace(out) {
  const start = out.search(/^Error: /m);
  const end = out.search(/^\d[\d,]* states generated/m);
  return start < 0 ? out.trim() : out.slice(start, end > start ? end : undefined).trim();
}

const stepWord = (n) => `${n} step${n === 1 ? '' : 's'}`;

function describe(result) {
  if (result.kind === 'pass') return 'no rule breaks';
  if (result.rule === 'deadlock') return `it gets stuck in a state with no step out, after ${stepWord(result.steps)}`;
  if (result.rule === null) return `a temporal property breaks after ${stepWord(result.steps)}, and TLC doesn't say which`;
  return `${result.rule} breaks after ${stepWord(result.steps)}`;
}

/** Why the result differs from the expectation, or null when it matches. */
function mismatch(expect, result) {
  if (expect.kind === 'pass') return result.kind === 'pass' ? null : `expected no rule to break, but ${describe(result)}`;
  const wanted = `${expect.rule} to break${expect.steps === null ? '' : ` in ${stepWord(expect.steps)}`}`;
  if (result.kind !== 'fail' || result.rule !== expect.rule) {
    const hint = result.temporal && result.rule === null ? ' (list one PROPERTY per .cfg so the name is known)' : '';
    return `expected ${wanted}, but ${describe(result)}${hint}`;
  }
  if (expect.steps !== null && result.steps !== expect.steps) return `expected ${wanted}, but it breaks after ${stepWord(result.steps)}`;
  return null;
}

function readTimings() {
  try {
    return JSON.parse(fs.readFileSync(TIMINGS, 'utf8'));
  } catch {
    return {};
  }
}

function writeTimings(timings) {
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(TIMINGS, `${JSON.stringify(timings, null, 1)}\n`);
  } catch {
    // Only a scheduling hint; a run never fails over it.
  }
}

/** The options after the script name. Stops with a message on anything else. */
function parseArgs(argv) {
  const opts = { target: null, jobs: null, skipUnchanged: false, mustPass: false, mappedCode: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-unchanged') {
      opts.skipUnchanged = true;
    } else if (a === '--must-pass') {
      opts.mustPass = true;
    } else if (a === '--mapped-code') {
      opts.mappedCode = argv[++i];
      if (!opts.mappedCode) stop('--mapped-code needs the commit to compare HEAD with.');
    } else if (a === '--jobs') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) stop('--jobs needs a whole number of 1 or more.');
      opts.jobs = n;
    } else if (a.startsWith('-')) {
      stop(`Unknown option ${a}. Pass a folder or a .cfg file under specs/, or nothing for all of them, and optionally --jobs <n>, --skip-unchanged, --must-pass or --mapped-code <base>.`);
    } else if (opts.target === null) {
      opts.target = a;
    } else {
      stop(`Pass one folder or .cfg file, not several (${opts.target}, ${a}).`);
    }
  }
  return opts;
}

/** The folder right under specs/ that holds this file (the feature), or the file's own folder outside specs/. */
function featureDir(file) {
  const rel = path.relative(SPECS, file);
  return rel.startsWith('..') ? path.dirname(file) : path.join(SPECS, rel.split(path.sep)[0]);
}

/**
 * The marker name for a model as it is now: a hash of everything TLC reads for it (its .cfg and every .tla in its
 * folder), the TLC jar, this script and the Java that runs it. README files and code-paths.txt are left out.
 */
function markerFor(cfg, env) {
  const dir = path.dirname(cfg);
  const h = crypto.createHash('sha256');
  h.update(env);
  h.update(`cfg ${path.basename(cfg)}\0`);
  h.update(fs.readFileSync(cfg));
  for (const tla of fs.readdirSync(dir).filter((f) => f.endsWith('.tla')).sort()) {
    h.update(`\0tla ${tla}\0`);
    h.update(fs.readFileSync(path.join(dir, tla)));
  }
  return `cfg-${h.digest('hex').slice(0, 32)}`;
}

/** The paths a feature folder's code-paths.txt lists (a trailing / means a whole folder), or [] when it has none. */
function codePaths(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'code-paths.txt'), 'utf8');
  } catch {
    return [];
  }
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

/** A FAIL line for every listed code path that no longer exists. */
function missingCodePaths(dirs) {
  const out = [];
  for (const d of dirs) {
    for (const p of codePaths(d)) {
      const abs = path.join(ROOT, p);
      const ok = p.endsWith('/') ? fs.existsSync(abs) && fs.statSync(abs).isDirectory() : fs.existsSync(abs);
      if (!ok) out.push(`FAIL ${path.basename(d)}/code-paths.txt: ${p} no longer exists. Point it at the code the model stands for now.`);
    }
  }
  return out;
}

/**
 * Prints a warning for each changed file a model's code-paths.txt lists, as a GitHub annotation in Actions. Never
 * fails: the model may still hold, and only a person reading the action table can tell.
 */
function warnMappedCode(base) {
  const r = spawnSync('git', ['diff', '--name-only', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(`Couldn't list the files changed since ${base}: ${(r.stderr || '').trim()}`);
    return;
  }
  const changed = r.stdout.split('\n').filter(Boolean);
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  let count = 0;
  for (const d of fs.readdirSync(SPECS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(SPECS, e.name)).sort()) {
    const paths = codePaths(d);
    const name = path.basename(d);
    for (const f of changed.filter((c) => paths.some((p) => (p.endsWith('/') ? c.startsWith(p) : c === p)))) {
      count++;
      const msg = `${f} is code that specs/${name} models. Check that its README's action table still holds, or update the model.`;
      console.log(inActions ? `::warning file=${f},title=Modelled by specs/${name}::${msg}` : `WARN ${msg}`);
    }
  }
  console.log(count ? `${count} changed file${count === 1 ? '' : 's'} map to a model.` : 'No changed file maps to a model.');
}

/** A must-pass model: a shipped design (expected to pass) of a feature in MUST_PASS_FOLDERS. */
function isMustPass(m) {
  return MUST_PASS_FOLDERS.has(path.basename(featureDir(m.cfg))) && m.expect?.kind === 'pass';
}

/** A model to run: its file, its name as printed, and what it should do; or the reason it can't run. */
function planModel(cfg) {
  const rel = path.relative(SPECS, cfg);
  const name = rel.startsWith('..') ? cfg : rel.split(path.sep).join('/');
  const text = fs.readFileSync(cfg, 'utf8');
  const lines = text.split(/\r?\n/);
  const expect = readExpectation(lines);
  const found = specFor(cfg, lines);
  const rules = readRules(text);
  const problem = !expect
    ? 'the first line must be "\\* expect: pass" or "\\* expect: fail <RuleName>" (optionally "in <N> steps")'
    : found.error
      ? `can't tell which .tla to check: ${found.error}`
      : rules.invariants.length + rules.properties.length === 0
        ? 'it names no rule to check. List at least one under INVARIANTS (or PROPERTIES), or TLC passes without checking anything'
        : null;
  const timeout = readTimeout(lines);
  return { cfg, name, expect, spec: found.spec, rules, timeout, problem: problem ?? timeout.problem ?? null };
}

/** { secs } from a "\* timeout: <seconds>" line among the cfg's leading comment lines, else the default. */
function readTimeout(lines) {
  for (const line of lines) {
    if (!line.trim().startsWith('\\*')) break;
    const m = /^\\\*\s*timeout:\s*(\d+)\s*$/.exec(line.trim());
    if (!m) continue;
    const secs = Number(m[1]);
    if (secs < 1 || secs > TLC_MAX_TIMEOUT_SECS) {
      return { secs: TLC_TIMEOUT_SECS, problem: `its timeout line asks for ${secs} seconds; it must be 1 to ${TLC_MAX_TIMEOUT_SECS}` };
    }
    return { secs };
  }
  return { secs: TLC_TIMEOUT_SECS };
}

/** How many TLC workers a model gets: several for a heavy one, else one. */
function weightOf(m, timings, cores) {
  const secs = timings[m.name];
  const heavy = secs === undefined ? m.expect?.kind === 'pass' : secs >= HEAVY_SECS;
  return heavy ? Math.max(1, Math.ceil(cores / 2)) : 1;
}

/** Runs one model on `workers` TLC workers and returns the lines to print and whether it gave the expected result. */
async function checkModel(m, workers, heapMb) {
  if (m.problem) return { ok: false, text: `FAIL ${m.name}: ${m.problem}` };
  const t0 = Date.now();
  let result = await runTlc(m.cfg, m.spec, String(workers), m.rules, heapMb, m.timeout.secs);
  // With several workers TLC can report a longer path than the shortest one, or the other of two rules that break.
  // A model expected to fail takes that result only when it is exactly the one expected; anything else is decided
  // again on one worker, where the search order is fixed. A model expected to pass that fails runs again on one
  // worker for a path to read.
  if (workers > 1 && (m.expect.kind === 'pass' ? result.kind === 'fail' : result.kind === 'error' || mismatch(m.expect, result))) {
    result = await runTlc(m.cfg, m.spec, '1', m.rules, heapMb, m.timeout.secs);
  }
  const elapsed = (Date.now() - t0) / 1000;
  const secs = elapsed.toFixed(1);
  if (result.kind === 'error') {
    const tail = result.out.trim() ? `\n${indent(result.out.trim().split('\n').slice(-25).join('\n'))}` : '';
    return { ok: false, elapsed, text: `FAIL ${m.name}: ${result.reason} (${secs}s)${tail}` };
  }
  const why = mismatch(m.expect, result);
  if (why) {
    const tail = result.kind === 'fail' ? `\n${indent(trace(result.out))}` : '';
    return { ok: false, elapsed, text: `FAIL ${m.name}: ${why} (${secs}s)${tail}` };
  }
  return {
    ok: true,
    elapsed,
    text:
      m.expect.kind === 'pass'
        ? `PASS ${m.name} ${Number(result.states).toLocaleString('en-US')} states (${secs}s)`
        : `PASS ${m.name} ${m.expect.rule} breaks, as expected, after ${stepWord(result.steps)} (${secs}s)`,
  };
}

/**
 * Runs every model on `cores` cores: each takes as many as it has TLC workers. The heaviest start first (new models
 * first of all, since their time is unknown), strictly in that order, so a heavy model never waits behind a stream of
 * light ones. Prints each result in file order as soon as every earlier one is printed.
 */
async function runAll(models, cores, timings) {
  const totalMb = os.totalmem() / 1024 / 1024;
  const order = models
    .map((m, i) => ({ i, workers: Math.min(cores, weightOf(m, timings, cores)) }))
    .sort((a, b) => (timings[models[b.i].name] ?? Infinity) - (timings[models[a.i].name] ?? Infinity) || a.i - b.i);
  const results = new Array(models.length);
  let printed = 0;
  let free = cores;
  let next = 0;
  return new Promise((resolve) => {
    const startMore = () => {
      while (next < order.length && order[next].workers <= free) {
        const { i, workers } = order[next++];
        free -= workers;
        // Each Java's heap is its share of 60% of the memory, so the models running side by side never use it all.
        const heapMb = Math.max(512, Math.floor((totalMb * 0.6 * workers) / cores));
        checkModel(models[i], workers, heapMb).then((r) => {
          results[i] = r;
          free += workers;
          while (printed < models.length && results[printed]) console.log(results[printed++].text);
          if (printed === models.length) resolve(results);
          else startMore();
        });
      }
    };
    startMore();
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mappedCode !== null) {
    warnMappedCode(opts.mappedCode);
    return;
  }
  const target = path.resolve(opts.target ?? SPECS);
  if (!fs.existsSync(target)) stop(`No such file or folder: ${opts.target}`);
  const cfgs = findCfgs(target);
  if (cfgs.length === 0) stop(`No .cfg files under ${path.relative(ROOT, target) || '.'}`);

  const java = javaVersion();
  if (java === null || java.major < 11) {
    stop(
      java === null
        ? 'Java was not found. The model checker needs Java 11 or newer: install a JDK (for example Temurin 21) and run this again.'
        : `This Java is version ${java.major || 'unknown'}. The model checker needs Java 11 or newer.`,
    );
  }
  await ensureJar();

  const env = `tlc ${TLA_VERSION} ${JAR_SHA256}\nscript ${sha256(__filename)}\njava ${java.text}\n`;
  const planned = cfgs.map(planModel);
  const dirs = [...new Set(planned.map((m) => featureDir(m.cfg)))].sort();
  const markers = new Map(planned.map((m) => [m, markerFor(m.cfg, env)]));
  const passedBefore = new Set(planned.filter((m) => fs.existsSync(path.join(PASSED, markers.get(m)))));
  let models = planned;
  if (opts.mustPass) models = models.filter(isMustPass);
  if (opts.skipUnchanged) {
    models = models.filter((m) => !passedBefore.has(m));
    for (const d of dirs) {
      const skipped = planned.filter((m) => featureDir(m.cfg) === d && !models.includes(m)).length;
      if (skipped) console.log(`SKIP ${path.basename(d)}: ${skipped} model${skipped === 1 ? '' : 's'} unchanged since ${skipped === 1 ? 'it' : 'they'} last passed`);
    }
  }
  const missing = missingCodePaths(dirs);
  for (const line of missing) console.log(line);

  const cores = opts.jobs ?? os.availableParallelism();
  const timings = readTimings();
  const t0 = Date.now();
  const results = models.length ? await runAll(models, cores, timings) : [];
  for (let i = 0; i < models.length; i++) {
    if (results[i].elapsed !== undefined) timings[models[i].name] = Math.round(results[i].elapsed * 10) / 10;
  }
  writeTimings(timings);
  rememberPassed(planned, markers, passedBefore, models, results, target === SPECS);
  const failed = results.filter((r) => !r.ok).length;
  const skipped = planned.length - models.length;
  console.log(`\n${models.length - failed} of ${models.length} models gave the expected result.`);
  console.log(`(${((Date.now() - t0) / 1000).toFixed(0)}s on ${cores} cores${skipped ? `; ${skipped} not run` : ''})`);
  process.exit(failed || missing.length ? 1 : 0);
}

/**
 * Leaves a marker for each model that passed now, or that was skipped because it had passed with the same inputs, and
 * removes the marker of each that failed. A run over all of specs/ also removes every other marker, so the folder
 * holds only this tree's passed models; a run over one folder or file leaves the others' markers alone. Never fails
 * the run.
 */
function rememberPassed(planned, markers, passedBefore, models, results, everything) {
  try {
    fs.mkdirSync(PASSED, { recursive: true });
    const ran = new Map(models.map((m, i) => [m, results[i]]));
    const passed = (m) => (ran.has(m) ? ran.get(m).ok : passedBefore.has(m));
    const keep = new Set(planned.filter(passed).map((m) => markers.get(m)));
    const drop = everything
      ? fs.readdirSync(PASSED).filter((f) => !keep.has(f))
      : planned.filter((m) => !passed(m)).map((m) => markers.get(m));
    for (const f of drop) fs.rmSync(path.join(PASSED, f), { force: true });
    for (const f of keep) fs.writeFileSync(path.join(PASSED, f), '');
  } catch {
    // Only lets a later run skip work; a run never fails over it.
  }
}

function indent(text) {
  return text.split('\n').map((l) => `    ${l}`).join('\n');
}

main().catch((e) => stop(e.message));
