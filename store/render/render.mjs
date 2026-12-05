#!/usr/bin/env node
// Renders the store screenshots from the app's own words, colours, fonts and icons.
//
//   node --no-warnings store/render/render.mjs            every frame, plus the bare site screens
//   node --no-warnings store/render/render.mjs boost      one frame (by id)
//   node --no-warnings store/render/render.mjs --sheet <file.html>   also write a contact sheet
//
// Writes store/images/canon/<id>.png (1080x1920), the fastlane phoneScreenshots (1.png..8.png, in
// FASTLANE order) and store/render/out/screens/<site id>.png (1080x2400, bare screens for the website).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { RENDER, ROOT, fontFaces, iconPath, colors } from './lib/app.mjs';
import { page, VIEW_W, VIEW_H, esc } from './lib/page.mjs';
import { FRAMES, FASTLANE, SITE } from './frames.mjs';

const require = createRequire(import.meta.url);
const DATA = JSON.parse(fs.readFileSync(path.join(RENDER, 'data.json'), 'utf8'));
const OUT = path.join(RENDER, 'out');
const CANON = path.join(ROOT, 'store/images/canon');
const FASTLANE_DIR = path.join(ROOT, 'fastlane/metadata/android/en-US/images/phoneScreenshots');

// ---------------------------------------------------------------- layout (one for every frame)
const W = 1080, H = 1920;
const HEAD_TOP = 92, HEAD_SIZE = 88, HEAD_LH = 94; // two lines, 92..280
const SUB_TOP = 300, SUB_SIZE = 36, SUB_LH = 46; // one line
const SCREEN_W = 840, SCREEN_X = 120, SCREEN_TOP = 490, BEZEL = 17, FRAME_R = 84, SCREEN_R = 66;
const DPR = SCREEN_W / VIEW_W;
const RING = 3, MARGIN = 40; // callout ring; callouts stay this far inside the canvas
const CHIP_H = 88, PANEL_PAD = 12, PANEL_GAP = 40, HEADER_GAP = 14, HEADER_TOP = 124;
const PANEL_H = 2 * CHIP_H + PANEL_PAD + 2 * PANEL_PAD + 2 * RING;
const GESTURE_DP = 23;
const LIME = colors.accent, CYAN = colors.download;
const SITE_DPR = 1080 / VIEW_W; // bare screens for the website: 1080x2400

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

/** Screens whose key control is pinned to the bottom render at a shorter viewport, so it lands inside the canvas. */
const viewportH = (f) => (f.pinned ? Math.round((H - 40 - SCREEN_TOP) / DPR) + 35 - (f.lift ?? 0) : VIEW_H);

function writeHtml(name, html) {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `_${name}.html`);
  fs.writeFileSync(file, html);
  return pathToFileURL(file).href;
}

async function shoot(browser, url, { w, h, dpr, clip, eval: evalFn }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  const p = await ctx.newPage();
  await p.goto(url);
  await p.evaluate(() => document.fonts.ready);
  const measured = evalFn ? await p.evaluate(evalFn) : null;
  const png = await p.screenshot({ clip: clip ?? { x: 0, y: 0, width: w, height: h }, animations: 'disabled' });
  await ctx.close();
  return { png, measured };
}

const dataUrl = (png) => `data:image/png;base64,${png.toString('base64')}`;

/** The selector union rect (dp) and the first element's corner radius. */
const measureFn = (sels) => `(() => { const r = ${JSON.stringify(sels)}.map((s) => { const e = document.querySelector(s); if (!e) throw new Error('no ' + s); return e.getBoundingClientRect(); });
  const e = document.querySelector(${JSON.stringify(sels[0])});
  return { x: Math.min(...r.map((a) => a.left)), y: Math.min(...r.map((a) => a.top)), r: Math.max(...r.map((a) => a.right)), b: Math.max(...r.map((a) => a.bottom)), rad: parseFloat(getComputedStyle(e).borderTopLeftRadius) || 0 }; })()`;

const svgIcon = (name, size, color) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" style="shape-rendering:crispEdges"><path fill-rule="evenodd" d="${iconPath(name)}" fill="${color}"/></svg>`;

/** The mark's four speed lines, trailing off the phone's left edge. */
function speedLines(rightX, topY, scale = 2.2) {
  const LINES = [[16, 46.5, 21], [10, 55.5, 23], [18, 67.5, 15], [12, 73.0, 13]];
  const maxr = Math.max(...LINES.map(([x, , w]) => x + w));
  return LINES.map(([x, y, w]) => `<div style="left:${(rightX - (maxr - x) * scale).toFixed(0)}px;top:${(topY + (y - 46.5) * scale).toFixed(0)}px;width:${(w * scale).toFixed(0)}px;height:${(1.5 * scale).toFixed(0)}px;background:${CYAN}"></div>`).join('');
}

async function renderFrame(browser, f) {
  const vh = viewportH(f);
  const scr = f.screen(DATA);
  const url = writeHtml(f.id, page({ ...scr, vh, extraCss: f.css ?? '' }));
  const { png: shot } = await shoot(browser, url, { w: VIEW_W, h: vh, dpr: DPR });

  let st = SCREEN_TOP;
  if (f.chips) st = SUB_TOP + SUB_LH + PANEL_GAP + PANEL_H + HEADER_GAP - HEADER_TOP;
  const fx = SCREEN_X - BEZEL - 3, fy = st - BEZEL - 3, fw = SCREEN_W + 2 * (BEZEL + 3);
  const clipH = f.pinned ? Math.round((vh - GESTURE_DP) * DPR) : Math.round(vh * DPR);

  let callout = '';
  if (f.key) {
    const pad = f.pad ?? 0, k = f.scale;
    const { measured: m } = await shoot(browser, url, { w: VIEW_W, h: vh, dpr: 1, eval: measureFn(f.key) });
    const x0 = m.x - pad, y0 = m.y - pad, x1 = m.r + pad, y1 = m.b + pad;
    const { png: crop } = await shoot(browser, url, { w: VIEW_W, h: vh, dpr: DPR * k, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
    const cw = Math.round((x1 - x0) * DPR * k), ch = Math.round((y1 - y0) * DPR * k);
    const cx = SCREEN_X + ((x0 + x1) / 2) * DPR, cy = st + ((y0 + y1) / 2) * DPR;
    const left = Math.min(Math.max(cx - cw / 2, MARGIN), W - MARGIN - cw);
    const top = Math.min(cy - ch / 2, H - MARGIN - ch);
    const rad = (f.r ?? m.rad + Math.min(pad, 0)) * DPR * k;
    callout = `<div class=callout style="left:${(left - RING).toFixed(0)}px;top:${(top - RING).toFixed(0)}px;width:${cw + 2 * RING}px;height:${ch + 2 * RING}px;border-radius:${(rad + RING).toFixed(0)}px;background:${f.bg ?? 'transparent'}"><img src="${dataUrl(crop)}" width=${cw} height=${ch} style="border-radius:${rad.toFixed(0)}px"></div>`;
  }
  if (f.chips) {
    const cells = f.chips.map(([ic, label]) => `<div class=cell><div class=chip>${svgIcon(ic, 50, colors.text)}<span>${esc(label)}</span></div></div>`).join('');
    callout = `<div class="callout panel" style="left:${MARGIN}px;right:${MARGIN}px;top:${SUB_TOP + SUB_LH + PANEL_GAP}px">${cells}</div>`;
  }

  const fade = f.fade ?? 40;
  const html = `<!doctype html><html><head><meta charset=utf-8><style>${fontFaces()}
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:${colors.bg}}
body>*{position:absolute}
h1{left:80px;top:${HEAD_TOP}px;font:700 ${HEAD_SIZE}px/${HEAD_LH}px Inter;letter-spacing:-0.025em;color:${colors.text};white-space:nowrap;z-index:5}
h1 em{font-style:normal;color:${LIME}}
p.sub{left:80px;top:${SUB_TOP}px;font:400 ${SUB_SIZE}px/${SUB_LH}px Inter;color:#D1D7DE;white-space:nowrap;z-index:5}
.frame{background:#000;border:3px solid ${colors.border};z-index:2}
.screen{overflow:hidden;z-index:3}.screen img{display:block}
.callout{z-index:8;border:${RING}px solid ${LIME};box-shadow:0 28px 70px rgba(0,0,0,.7),0 0 0 8px rgba(5,7,10,.55);overflow:hidden}.callout img{display:block}
.panel{box-shadow:0 -20px 50px rgba(0,0,0,.5),0 0 0 6px rgba(5,7,10,.55);display:grid;grid-template-columns:repeat(3,1fr);gap:${PANEL_PAD}px;padding:${PANEL_PAD}px;background:${colors.surface};border-radius:30px}
.cell{display:flex}.chip{flex:1;height:${CHIP_H}px;display:flex;align-items:center;justify-content:center;gap:16px;padding:0 18px;background:${colors.surfaceRaised};border:2px solid #2A3646;border-radius:20px;font:600 36px Inter;color:${colors.text};white-space:nowrap}
</style></head><body><canvas id=c width=${W} height=${H} style="left:0;top:0"></canvas>
<div style="inset:0;background:radial-gradient(560px 520px at 540px 860px,rgba(204,255,0,.13),rgba(204,255,0,.04) 55%,rgba(204,255,0,0) 100%)"></div>
<h1>${f.l1}<br><em>${f.l2}</em></h1><p class=sub>${esc(f.sub)}</p>
${speedLines(fx - 14, fy + 370)}
<div class=frame style="left:${fx}px;top:${fy}px;width:${fw}px;height:${H - fy + 200}px;border-radius:${FRAME_R}px"></div>
<div class=screen id=screen style="left:${SCREEN_X}px;top:${st}px;width:${SCREEN_W}px;height:${H - st + 40}px;border-radius:${SCREEN_R}px ${SCREEN_R}px 0 0"><div style="height:${clipH}px;overflow:hidden"><img id=shot src="${dataUrl(shot)}" width=${SCREEN_W}></div></div>
${callout}
<div style="left:0;right:0;top:${H - fade}px;bottom:0;z-index:6;background:linear-gradient(180deg,rgba(5,7,10,0),rgba(5,7,10,.92))"></div>
<script>
const x=document.getElementById('c').getContext('2d');x.fillStyle='${colors.bg}';x.fillRect(0,0,${W},${H});
x.fillStyle='#151B25';for(let i=10;i<${W};i+=24)for(let j=10;j<${H};j+=24)x.fillRect(i,j,3,3);
// The screen runs past the canvas edge: fill below the render with the colour of its last visible row.
const im=document.getElementById('shot');im.decode().then(()=>{const k=document.createElement('canvas');k.width=im.naturalWidth;k.height=im.naturalHeight;const g=k.getContext('2d');g.drawImage(im,0,0);
const d=g.getImageData(${SCREEN_W / 2},${clipH - 3},1,1).data;document.getElementById('screen').style.background='rgb('+d[0]+','+d[1]+','+d[2]+')';document.body.dataset.ready=1});
</script></body></html>`;
  const furl = writeHtml(`frame-${f.id}`, html);
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.goto(furl);
  await p.waitForSelector('body[data-ready]');
  await p.evaluate(() => document.fonts.ready);
  const out = path.join(CANON, `${f.id}.png`);
  await p.screenshot({ path: out });
  await ctx.close();

  if (f.site) {
    // The bare screen for the website, the full 434 x 964 dp screen at 1080 x 2400.
    const surl = writeHtml(`site-${f.id}`, page({ ...scr, vh: VIEW_H, extraCss: f.siteCss ?? '' }));
    const { png } = await shoot(browser, surl, { w: VIEW_W, h: VIEW_H + 1, dpr: SITE_DPR, clip: { x: 0, y: 0, width: VIEW_W, height: 2400 / SITE_DPR } });
    fs.mkdirSync(path.join(OUT, 'screens'), { recursive: true });
    fs.writeFileSync(path.join(OUT, 'screens', `${f.site}.png`), png);
  }
  return out;
}

function contactSheet(file) {
  const tiles = FRAMES.map((f) => {
    const n = FASTLANE.indexOf(f.id);
    const tag = [n >= 0 ? `fastlane ${n + 1}` : null, f.unreleased ? 'unreleased' : null, f.site ? `site: ${f.site}` : null].filter(Boolean).join(' · ');
    return `<figure><img src="${pathToFileURL(path.join(CANON, `${f.id}.png`)).href}" loading=lazy><figcaption><b>${f.id}.png</b><span>${tag}</span></figcaption></figure>`;
  }).join('');
  fs.writeFileSync(file, `<!doctype html><html><head><meta charset=utf-8><title>Store screens</title><style>
body{margin:0;padding:24px;background:#05070A;color:#F3F4F6;font:14px/1.4 system-ui,sans-serif}h1{font-size:20px;margin:0 0 16px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:20px}figure{margin:0}img{width:100%;display:block;border:1px solid #1F2937;border-radius:8px}
figcaption{display:flex;justify-content:space-between;gap:8px;margin-top:6px;color:#9CA3AF}figcaption b{color:#F3F4F6;font-weight:600}</style></head>
<body><h1>Maglev store screens (${FRAMES.length})</h1><div class=grid>${tiles}</div></body></html>`);
  console.log(`contact sheet: ${file}`);
}

const args = process.argv.slice(2);
const sheetAt = args.indexOf('--sheet');
const sheet = sheetAt >= 0 ? args.splice(sheetAt, 2)[1] : null;
const only = args.filter((a) => !a.startsWith('-'));
const todo = only.length ? FRAMES.filter((f) => only.includes(f.id)) : FRAMES;
if (only.length && todo.length !== only.length) throw new Error(`unknown frame: ${only.join(', ')}. Frames: ${FRAMES.map((f) => f.id).join(', ')}`);

// A full run starts the site screens afresh, so encode-site.py never picks up a frame that left the site.
if (!only.length) fs.rmSync(path.join(OUT, 'screens'), { recursive: true, force: true });

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
try {
  for (const f of todo) console.log(await renderFrame(browser, f));
} finally {
  await browser.close();
}
if (!only.length) {
  // fastlane: the best eight, in store order; nothing else may sit in the folder
  for (const n of fs.readdirSync(FASTLANE_DIR)) if (/^\d+\.png$/.test(n)) fs.rmSync(path.join(FASTLANE_DIR, n));
  FASTLANE.forEach((id, i) => fs.copyFileSync(path.join(CANON, `${id}.png`), path.join(FASTLANE_DIR, `${i + 1}.png`)));
  console.log(`fastlane: ${FASTLANE.join(', ')}`);
  console.log(`site screens: ${Object.values(SITE).join(', ')} in ${path.join(OUT, 'screens')}; encode with python3 -I store/render/encode-site.py`);
}
if (sheet) contactSheet(path.resolve(sheet));
