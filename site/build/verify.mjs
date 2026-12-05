#!/usr/bin/env node
// Checks the built site (index.html, compare/index.html, privacy/index.html, sponsor/index.html, brand/index.html, 404.html). Exits 1 on any problem.
//   node site/build/verify.mjs                 static checks only (no browser)
//   node site/build/verify.mjs --shots <dir> [--prefix v4]   also renders index and 404 at 390x844 and 1440x900 with
//                                              Playwright, checks layout, and writes screenshots to <dir>
// Playwright is found the way store/render.js finds it (node_modules, then the npx cache, or
// PLAYWRIGHT_CORE). Nothing is added to package.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '..');
const ROOT = path.resolve(SITE, '..');
const require = createRequire(import.meta.url);
const problems = [];
const pi = process.argv.indexOf('--prefix');
const PREFIX = pi > 0 ? process.argv[pi + 1] : 'site';
const fail = (m) => problems.push(m);

// ---------------------------------------------------------------- static checks

const decode = (s) =>
  s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const norm = (s) => s.replace(/\s+/g, ' ').trim();

function checkFaq(name, html) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const parsed = [];
  for (const b of blocks) {
    try { parsed.push(JSON.parse(b)); } catch (e) { fail(`${name}: JSON-LD does not parse: ${e.message}`); }
  }
  const faqLd = parsed.find((o) => o['@type'] === 'FAQPage');
  // The visible FAQ text equals the JSON-LD text, item by item.
  const visible = [...html.matchAll(/<details>\s*<summary><span class="q">([\s\S]*?)<\/span>[\s\S]*?<div class="a">([\s\S]*?)<\/div>\s*<\/details>/g)].map((m) => [norm(decode(m[1])), norm(decode(m[2]))]);
  if (visible.length && !faqLd) fail(`${name}: FAQ without FAQPage JSON-LD`);
  if (faqLd) {
    if (visible.length !== faqLd.mainEntity.length) fail(`${name}: FAQ ${visible.length} visible, ${faqLd.mainEntity.length} in JSON-LD`);
    faqLd.mainEntity.forEach((q, i) => {
      if (!visible[i]) return;
      if (norm(q.name) !== visible[i][0]) fail(`${name}: FAQ question ${i + 1} differs: "${q.name}"`);
      if (norm(q.acceptedAnswer.text) !== visible[i][1]) fail(`${name}: FAQ answer ${i + 1} differs: "${q.name}"`);
    });
  }
  return { blocks: blocks.length, faq: visible.length };
}

const BASE_PATH = '/maglev';
/** Maps a root-absolute site URL (/maglev, /maglev/compare, /maglev/assets/x) to a file in site/. */
function fileFor(urlPath) {
  const rest = decodeURIComponent(urlPath.split('#')[0].split('?')[0]).slice(BASE_PATH.length).replace(/^\//, '');
  let f = path.join(SITE, rest);
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  return f;
}

/** Every internal href/src/srcset is root-absolute under /maglev and points at a real file. Nothing is relative. */
function checkLinks(name, html) {
  const refs = [...html.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  for (const m of html.matchAll(/\ssrcset="([^"]+)"/g)) refs.push(...m[1].split(',').map((c) => c.trim().split(/\s+/)[0]));
  for (const r of refs) {
    if (/^(https?:|mailto:|upi:|data:|#)/.test(r)) continue;
    if (r !== BASE_PATH && !r.startsWith(`${BASE_PATH}/`) && !r.startsWith(`${BASE_PATH}#`)) { fail(`${name}: not root-absolute under ${BASE_PATH}: ${r}`); continue; }
    if (/^\/maglev\/?(#|$)/.test(r) || r.startsWith(`${BASE_PATH}#`)) { if (!fs.existsSync(path.join(SITE, 'index.html'))) fail(`${name}: ${r}: no index.html`); continue; }
    if (/\/$/.test(r.split('#')[0])) fail(`${name}: trailing slash in ${r}`);
    const target = fileFor(r);
    if (!fs.existsSync(target)) fail(`${name}: ${r} does not exist`);
    else if (!target.startsWith(SITE)) fail(`${name}: ${r} points outside site/`);
  }
  // In-page anchors exist.
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/\shref="#([^"]+)"/g)) if (!ids.has(m[1])) fail(`${name}: #${m[1]} has no target`);
  // Links to the home page's sections point at ids that exist there.
  const home = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  for (const m of html.matchAll(/\shref="\/maglev#([^"]+)"/g)) if (!home.includes(`id="${m[1]}"`)) fail(`${name}: /maglev#${m[1]} has no target on the home page`);
  return refs.length;
}

/** Slugs of the one-page-per-app pages, from compare.json (their pages are <slug>/index.html). */
function altSlugs() {
  const file = path.join(HERE, 'compare.json');
  if (!fs.existsSync(file)) return [];
  return (JSON.parse(fs.readFileSync(file, 'utf8')).alternatives || []).map((a) => a.slug);
}

/** The video-site intent pages (guides.json). */
function guideList() {
  const file = path.join(HERE, 'guides.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).guides : [];
}

/** Title at most 60 characters, description at most 155, a direct answer of 40 to 60 words, HowTo and FAQ JSON-LD, no absolute claims. */
function checkGuide(g) {
  const name = `${g.slug}/index.html`;
  const html = fs.readFileSync(path.join(SITE, name), 'utf8');
  const title = decode((html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
  const desc = decode((html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '');
  if (title.length > 60) fail(`${name}: title is ${title.length} characters (max 60)`);
  if (desc.length > 155) fail(`${name}: description is ${desc.length} characters (max 155)`);
  const lede = decode((html.match(/<p class="lede">([\s\S]*?)<\/p>/) || [])[1] || '');
  const words = lede.trim().split(/\s+/).length;
  if (words < 40 || words > 60) fail(`${name}: direct answer is ${words} words (want 40 to 60)`);
  const types = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => { try { return JSON.parse(m[1]); } catch { return {}; } });
  const howTo = types.find((o) => o['@type'] === 'HowTo');
  if (!howTo || howTo.step.length < 3 || howTo.step.length > 5) fail(`${name}: HowTo with 3 to 5 steps missing`);
  const faq = types.find((o) => o['@type'] === 'FAQPage');
  if (!faq || faq.mainEntity.length < 4 || faq.mainEntity.length > 6) fail(`${name}: FAQPage needs 4 to 6 questions`);
  if (!types.some((o) => (o['@graph'] || []).some((n) => [].concat(n['@type']).includes('SoftwareApplication')))) fail(`${name}: no SoftwareApplication JSON-LD`);
  if (/\balways\b|\b100%|\bbest\b|\b#1\b/i.test(decode(html.replace(/<script[\s\S]*?<\/script>/g, '')))) fail(`${name}: absolute or superlative claim`);
  for (const other of guideList()) if (other.slug !== g.slug && !html.includes(`href="/maglev/${other.slug}"`)) fail(`${name}: no link to ${other.slug}`);
  if (!html.includes('href="/maglev/compare"')) fail(`${name}: no link to the compare page`);
}

/** brand.json: every URL it names is an absolute /maglev URL for a file that exists. */
function checkBrand() {
  const file = path.join(SITE, 'brand.json');
  if (!fs.existsSync(file)) return fail('brand.json missing');
  const urls = [];
  const walk = (o) => { for (const v of Object.values(o)) { if (typeof v === 'string' && /^https:\/\/harshdayal\.dev\/maglev\//.test(v)) urls.push(v); else if (v && typeof v === 'object') walk(v); } };
  try { walk(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { return fail(`brand.json does not parse: ${e.message}`); }
  for (const u of urls) if (!fs.existsSync(fileFor(new URL(u).pathname))) fail(`brand.json: ${u} does not exist`);
  if (urls.length < 5) fail(`brand.json names only ${urls.length} URLs`);
}

/**
 * The support page: the links and the ID come from constants/aboutCopy.ts, each QR code carries the SHA-256 of what it
 * encodes (qr-upi.svg: the UPI link, qr-kofi.svg: the Ko-fi address) so a changed link without a new code fails here,
 * the copy button and the pay link are there, and the visible words name no country.
 */
function checkSponsor() {
  const name = 'sponsor/index.html';
  const html = fs.readFileSync(path.join(SITE, name), 'utf8');
  const about = fs.readFileSync(path.join(ROOT, 'constants/aboutCopy.ts'), 'utf8');
  const get = (n) => (about.match(new RegExp(`export const ${n} = '([^']+)'`)) || [])[1];
  const [sponsors, kofi, upiId] = ['SPONSORS_URL', 'KOFI_URL', 'UPI_ID'].map(get);
  if (!sponsors || !kofi || !upiId) return fail('constants/aboutCopy.ts: SPONSORS_URL, KOFI_URL or UPI_ID missing');
  const upiUrl = `upi://pay?pa=${upiId}&pn=Maglev&tn=Maglev%20tip&cu=INR`;
  for (const [url, label] of [[sponsors, 'GitHub Sponsors'], [kofi, 'Ko-fi'], [upiUrl, 'UPI pay link']]) {
    if (!html.includes(`href="${url.replace(/&/g, '&amp;')}"`)) fail(`${name}: no link for ${label}`);
  }
  if (!html.includes('id="upi-id"') || !html.includes('data-copy="upi-id"')) fail(`${name}: UPI ID or its copy button missing`);
  for (const [file, data] of [['qr-upi.svg', upiUrl], ['qr-kofi.svg', kofi]]) {
    const f = path.join(SITE, 'assets', file);
    if (!fs.existsSync(f)) { fail(`${file} missing`); continue; }
    const svg = fs.readFileSync(f, 'utf8');
    const want = crypto.createHash('sha256').update(data).digest('hex');
    if ((svg.match(/data-source-sha256="(\w+)"/) || [])[1] !== want) fail(`${file} does not encode what constants/aboutCopy.ts says now: regenerate it (site/build/README.md)`);
    if (!/role="img"/.test(svg) || !/aria-label="[^"]+"/.test(svg)) fail(`${file}: role or aria-label missing`);
    if (!html.includes(`assets/${file}`)) fail(`${name}: ${file} is not on the page`);
  }
  // No country anywhere in what a visitor reads or hears (attributes such as the pay link's currency code don't count).
  const body = html.replace(/<script[\s\S]*?<\/script>/g, ' ');
  const spoken = decode(body.replace(/<[^>]*\s(?:alt|aria-label|title)="([^"]*)"[^>]*>/g, ' $1 ').replace(/<(?!\/?\s)[^>]*>/g, ' '));
  const country = spoken.match(/\b(India|Indian|INR|rupees?|Bharat)\b|₹/i);
  if (country) fail(`${name}: names a country or currency: ${country[0]}`);
}

function staticChecks() {
  const pages = ['index.html', 'compare/index.html', 'privacy/index.html', 'sponsor/index.html', 'brand/index.html', ...altSlugs().map((s) => `${s}/index.html`), ...guideList().map((g) => `${g.slug}/index.html`)].filter((p) => fs.existsSync(path.join(SITE, p)));
  if (!pages.includes('compare/index.html')) fail('compare/index.html missing (is site/build/compare.json there?)');
  if (!pages.includes('privacy/index.html')) fail('privacy/index.html missing (content.json needs a privacy section)');
  if (!pages.includes('sponsor/index.html')) fail('sponsor/index.html missing (content.json needs a sponsor section)');
  else checkSponsor();
  for (const name of pages) {
    const html = fs.readFileSync(path.join(SITE, name), 'utf8');
    const f = checkFaq(name, html);
    const n = checkLinks(name, html);
    const canon = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
    if (!canon || canon.endsWith('/')) fail(`${name}: canonical missing or ends with a slash: ${canon}`);
    console.log(`static: ${name}: ${f.blocks} JSON-LD blocks, ${f.faq} FAQ items, ${n} links and sources`);
  }
  for (const g of guideList()) { if (pages.includes(`${g.slug}/index.html`)) checkGuide(g); else fail(`${g.slug}/index.html missing`); }
  checkLinks('404.html', fs.readFileSync(path.join(SITE, '404.html'), 'utf8'));
  // One h1 each, and every <img> has alt, width and height.
  for (const name of [...pages, '404.html']) {
    const html = fs.readFileSync(path.join(SITE, name), 'utf8');
    const h1 = (html.match(/<h1[\s>]/g) || []).length;
    if (h1 !== 1) fail(`${name}: ${h1} h1`);
    for (const img of html.match(/<img\b[^>]*>/g) || []) {
      for (const a of ['alt=', 'width=', 'height=']) if (!img.includes(a)) fail(`${name}: <img> without ${a} ${img.slice(0, 80)}`);
    }
  }
  // The sitemap lists every indexable page.
  const sm = fs.readFileSync(path.join(SITE, 'sitemap.xml'), 'utf8');
  if (pages.includes('compare/index.html') && !sm.includes('/maglev/compare</loc>')) fail('sitemap.xml lacks /maglev/compare');
  if (pages.includes('privacy/index.html') && !sm.includes('/maglev/privacy</loc>')) fail('sitemap.xml lacks /maglev/privacy');
  if (pages.includes('sponsor/index.html') && !sm.includes('/maglev/sponsor</loc>')) fail('sitemap.xml lacks /maglev/sponsor');
  if (!sm.includes('/maglev/brand</loc>')) fail('sitemap.xml lacks /maglev/brand');
  if (!fs.readFileSync(path.join(SITE, 'llms.txt'), 'utf8').includes('/maglev/sponsor')) fail('llms.txt lacks /maglev/sponsor');
  if (fs.existsSync(path.join(SITE, 'robots.txt'))) fail('site/robots.txt exists: robots.txt is only read at the domain root, so none is built here');
  checkBrand();
  for (const s of altSlugs()) if (pages.includes(`${s}/index.html`) && !sm.includes(`/maglev/${s}</loc>`)) fail(`sitemap.xml lacks /maglev/${s}`);
  for (const g of guideList()) if (!sm.includes(`/maglev/${g.slug}</loc>`)) fail(`sitemap.xml lacks /maglev/${g.slug}`);
  if (/<loc>[^<]*\/<\/loc>/.test(sm)) fail('sitemap.xml has a URL with a trailing slash');
}

// ---------------------------------------------------------------- browser checks

function loadPlaywright() {
  if (process.env.PLAYWRIGHT_CORE) return require(process.env.PLAYWRIGHT_CORE);
  for (const name of ['playwright-core', 'playwright']) {
    try { return require(require.resolve(name, { paths: [ROOT] })); } catch { /* next */ }
  }
  const base = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base)) {
      const dir = path.join(base, d, 'node_modules', 'playwright-core');
      try { if (require(path.join(dir, 'package.json')).version === '1.58.2') return require(dir); } catch { /* next */ }
    }
  }
  throw new Error('playwright-core not found. Run `npx --yes playwright-core@1.58.2 --version` once, or set PLAYWRIGHT_CORE.');
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.xml': 'application/xml', '.json': 'application/json', '.txt': 'text/plain', '.ico': 'image/x-icon' };

/** Serves site/ under /maglev, slashless like the real host (/maglev, /maglev/compare). Unknown paths get 404.html with status 404. */
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = req.url.split('?')[0];
      const f = u === BASE_PATH || u.startsWith(`${BASE_PATH}/`) ? fileFor(u) : null;
      if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
        res.writeHead(404, { 'content-type': 'text/html' });
        return res.end(fs.readFileSync(path.join(SITE, '404.html')));
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
      res.end(fs.readFileSync(f));
    });
    srv.listen(0, () => resolve(srv));
  });
}

async function browserChecks(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const srv = await serve();
  const base = `http://localhost:${srv.address().port}${BASE_PATH}`;

  const targets = [['index', base], ['compare', `${base}/compare`], ['privacy', `${base}/privacy`], ['sponsor', `${base}/sponsor`], ['brand', `${base}/brand`], ...altSlugs().map((s) => [s, `${base}/${s}`]), ...guideList().map((g) => [g.slug, `${base}/${g.slug}`]), ['404', `${base}/no/such/page`]];
  for (const [name, url] of targets) {
    for (const vp of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      const ctx = await browser.newContext({ viewport: vp });
      const p = await ctx.newPage();
      const tag = `${name}-${vp.width}`;
      const errs = [];
      p.on('pageerror', (e) => errs.push(`pageerror ${e}`));
      p.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/no/such/')) errs.push(`${r.status()} ${r.url()}`); });
      await p.goto(url, { waitUntil: 'networkidle' });
      // Load lazy images so the full-page shot shows them, then check none is broken.
      await p.evaluate(async () => {
        document.querySelectorAll('img[loading=lazy]').forEach((i) => (i.loading = 'eager'));
        await document.fonts.ready;
        await Promise.all([...document.images].map((i) => (i.complete ? null : i.decode().catch(() => null))));
      });
      const broken = await p.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.currentSrc || i.src));
      if (broken.length) fail(`${name}-${vp.width}: broken images ${broken.join(', ')}`);
      await p.waitForTimeout(200);
      const info = await p.evaluate(() => ({
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth,
        fonts: [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family),
        // .btn.dl is 40px to the eye; its ::before stretches the hit area to 44px.
        small: [...document.querySelectorAll('a.btn:not(.dl), button:not([hidden]), summary, nav a, .foot-links a, .crumbs a')]
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height < 44; })
          .map((e) => `${e.textContent.trim().slice(0, 24)} ${Math.round(e.getBoundingClientRect().height)}px`),
      }));
      if (info.docW > info.winW) fail(`${tag}: page scrolls sideways (${info.docW} > ${info.winW})`);
      if (info.fonts.length) fail(`${tag}: fonts failed: ${info.fonts}`);
      if (info.small.length) fail(`${tag}: touch targets under 44px: ${info.small.join(', ')}`);
      if (errs.length) fail(`${tag}: ${errs.join(' | ')}`);
      await p.screenshot({ path: path.join(outDir, `${PREFIX}-${tag}.png`), fullPage: true });
      await p.screenshot({ path: path.join(outDir, `${PREFIX}-${tag}-top.png`) });
      console.log(`browser: ${tag} checked`);
      await ctx.close();
    }
  }
  srv.close();
  await browser.close();
}

staticChecks();
const i = process.argv.indexOf('--shots');
if (i > 0) await browserChecks(path.resolve(process.argv[i + 1] || path.join(os.tmpdir(), 'maglev-site-shots')));
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('site checks passed');
