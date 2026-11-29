#!/usr/bin/env node
/**
 * Regenerates the raster app assets from the vector brand files.
 *
 *   node scripts/generate-icons.js
 *
 * Needs only ImageMagick (`brew install imagemagick`, command `magick`), using its built-in
 * SVG renderer. No Rust, NDK or npm packages are involved.
 *
 * Sources: assets/brand/maglev-icon.svg (tile + mark), assets/brand/maglev-mark.svg (mark only)
 * Outputs: assets/icon.png            1024x1024  tile + mark, full bleed (Android masks it)
 *          assets/adaptive-icon.png   1024x1024  transparent, mark only, inside the 66% safe zone
 *          assets/adaptive-icon-monochrome.png  1024x1024  white train silhouette on transparent, same scale (Android 13+ themed icon)
 *          assets/splash-icon.png     1024x1024  transparent, mark spans the full width (expo-splash-screen scales it to imageWidth)
 *          assets/favicon.png         48x48      tile + mark
 *          site/assets/icon-512.png, site/apple-touch-icon.png (180), site/favicon.ico (16/32/48), site/favicon.svg
 *                                                tile + mark, the website's copies of the launcher icon
 */
const { execFileSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'assets');
const ICON_SVG = path.join(assets, 'brand', 'maglev-icon.svg');
const MARK_SVG = path.join(assets, 'brand', 'maglev-mark.svg');
const MONO_SVG = path.join(assets, 'brand', 'maglev-mark-mono.svg');
const MARK_W = 107; // viewBox of maglev-mark.svg (scripts/build-logo.py)
const MARK_H = 44;
const TILE = '#0B2A30'; // deep teal launcher tile (AGENTS.md §1)

const magick = (...args) => execFileSync('magick', args, { stdio: 'inherit' });

// Rasterize an SVG so its viewBox height lands on `height` pixels.
function rasterize(svg, viewH, height, out) {
  const density = (96 * height) / viewH;
  magick('-background', 'none', '-density', String(density), svg, '-depth', '8', out);
}

// 1. Launcher icon
// Flattened on the tile colour: square, no alpha (iOS rejects alpha, Android applies its own mask).
const iconOut = path.join(assets, 'icon.png');
rasterize(ICON_SVG, 1024, 1024, iconOut);
magick(iconOut, '-background', TILE, '-alpha', 'remove', '-alpha', 'off', iconOut);

// 2. Adaptive foreground: the wide mark at 650px keeps its far points (nose tip, longest speed line) inside the 676px safe circle
const adaptiveMark = path.join(assets, '.adaptive-mark.tmp.png');
rasterize(MARK_SVG, MARK_H, Math.round((650 * MARK_H) / MARK_W), adaptiveMark);
magick('-size', '1024x1024', 'xc:none', adaptiveMark, '-gravity', 'center', '-composite',
  path.join(assets, 'adaptive-icon.png'));

// 2b. Themed icon layer: same 650px mark and placement, white on transparent (Android tints it)
const monoMark = path.join(assets, '.mono-mark.tmp.png');
rasterize(MONO_SVG, MARK_H, Math.round((650 * MARK_H) / MARK_W), monoMark);
magick('-size', '1024x1024', 'xc:none', monoMark, '-gravity', 'center', '-composite',
  path.join(assets, 'adaptive-icon-monochrome.png'));
require('fs').rmSync(monoMark, { force: true });

// 3. Splash icon (Android 12+ system splash, via the expo-splash-screen plugin in app.json)
// Square and transparent: the plugin fits the whole image into an imageWidth x imageWidth box on a 288 dp canvas, and
// Android clips that canvas to a circle 2/3 as wide (192 dp). The mark fills the image width, so with imageWidth 160 its
// corner is 86.6 dp from the centre, inside the 96 dp circle radius. Keep imageWidth <= 176 in app.json or the nose
// and speed lines start to clip.
const splashMark = path.join(assets, '.splash-mark.tmp.png');
rasterize(MARK_SVG, MARK_H, Math.round((1024 * MARK_H) / MARK_W), splashMark);
magick('-size', '1024x1024', 'xc:none', splashMark, '-gravity', 'center', '-composite',
  path.join(assets, 'splash-icon.png'));

// 4. Favicon
rasterize(ICON_SVG, 1024, 48, path.join(assets, 'favicon.png'));

// 5. Website icons, from the same teal tile as the launcher icon, so the site, its structured data and brand.json show
// the icon people see on their phone. The site header and hero use the tile-less mark (site/assets/mark.svg) instead.
const site = path.join(root, 'site');
const tiled = (size, out) => {
  rasterize(ICON_SVG, 1024, size, out);
  magick(out, '-background', TILE, '-alpha', 'remove', '-alpha', 'off', out);
};
tiled(512, path.join(site, 'assets', 'icon-512.png'));
tiled(180, path.join(site, 'apple-touch-icon.png'));
const ico = [16, 32, 48].map((s) => path.join(site, `.favicon-${s}.tmp.png`));
[16, 32, 48].forEach((s, i) => tiled(s, ico[i]));
magick(...ico, path.join(site, 'favicon.ico'));
ico.forEach((f) => require('fs').rmSync(f, { force: true }));
require('fs').copyFileSync(ICON_SVG, path.join(site, 'favicon.svg'));

require('fs').rmSync(adaptiveMark, { force: true });
require('fs').rmSync(splashMark, { force: true });
console.log('Icons written to', assets, 'and', site);
