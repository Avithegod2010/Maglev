#!/usr/bin/env node
/**
 * Builds components/icons.generated.ts from the pixelarticons SVGs (MIT, devDependency only).
 * Run: node scripts/gen-icons.js
 * To change an icon, edit MAP below and re-run. Fails loudly if a file is missing.
 */
const fs = require('fs');
const path = require('path');

const SVG_DIR = path.join(__dirname, '..', 'node_modules', 'pixelarticons', 'svg');
const OUT = path.join(__dirname, '..', 'components', 'icons.generated.ts');

// ourName -> pixelarticons file name (without .svg)
const MAP = {
  // navigation and tabs
  transfers: 'sort-vertical',
  search: 'search',
  feeds: 'rss',
  settings: 'settings-cog',
  'tab-transfers': 'sort-vertical',
  'tab-search': 'search',
  'tab-feeds': 'rss',
  'tab-settings': 'settings-cog',
  // support and about
  heart: 'heart',
  coffee: 'coffee',
  upi: 'qr-code',
  code: 'code',
  // actions
  plus: 'plus',
  minus: 'minus',
  'arrow-up': 'arrow-up',
  'arrow-down': 'arrow-down',
  'text-size': 'zoom-in',
  close: 'close',
  back: 'arrow-left',
  'chevron-right': 'chevron-right',
  'chevron-down': 'chevron-down',
  more: 'more-vertical',
  check: 'check',
  pause: 'pause',
  play: 'play',
  stop: 'stop',
  retry: 'reload',
  trash: 'trash',
  folder: 'folder',
  file: 'file',
  share: 'share',
  // speed limit, move, rules, schedule, clipboard, sort, filter and selection, copy and link icons
  'speed-limit': 'speed-medium',
  move: 'move',
  rule: 'filter',
  calendar: 'calendar-range',
  alarm: 'alarm-clock',
  link: 'link',
  bookmark: 'bookmark',
  clipboard: 'clipboard',
  sort: 'arrow-down-wide-narrow',
  filter: 'filter',
  select: 'checkbox-on',
  'checkbox-empty': 'checkbox',
  copy: 'copy',
  external: 'external-link',
  magnet: 'link',
  // stats
  download: 'download',
  upload: 'upload',
  clock: 'clock',
  peers: 'users',
  tracker: 'server',
  pieces: 'grid-3x3',
  grid: 'grid-2x2-2',
  storage: 'database',
  bandwidth: 'speed-fast',
  queue: 'bulletlist',
  ratio: 'percent',
  // settings and status
  interface: 'layout',
  network: 'globe',
  browser: 'compass',
  wifi: 'wifi',
  power: 'battery-full',
  schedule: 'calendar',
  about: 'circle-info',
  cloud: 'cloud',
  github: 'github',
  assistant: 'robot-face',
  'tab-assistant': 'robot-face',
  bell: 'bell',
  shield: 'shield',
  warning: 'warning-diamond',
  stream: 'airplay',
  sun: 'sun',
  moon: 'moon',
  'power-off': 'power',
  // torrent actions (recheck, reannounce, download first) and the file-type icons
  recheck: 'check-double',
  reannounce: 'radio',
  'priority-first': 'arrow-bar-up',
  'file-video': 'video',
  'file-audio': 'music',
  'file-image': 'image',
  'file-archive': 'archive',
  'file-doc': 'file-text',
  'file-app': 'android',
  'file-disc': 'target',
  // Boost
  boost: 'zap',
  boostOff: 'zap-off',
  // browser
  lock: 'lock',
  forward: 'arrow-right',
  // subtitles
  subtitles: 'badge-captions',
  // edit the name a subtitle search uses
  pencil: 'pencil',
  undo: 'undo',
  // download page density
  'card-text': 'card-text',
  'grid-3x2': 'grid-3x2',
};

const out = {};
for (const [name, file] of Object.entries(MAP)) {
  const p = path.join(SVG_DIR, `${file}.svg`);
  if (!fs.existsSync(p)) {
    console.error(`gen-icons: missing pixelarticons file "${file}.svg" for "${name}"`);
    process.exit(1);
  }
  const ds = [...fs.readFileSync(p, 'utf8').matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]);
  if (!ds.length) {
    console.error(`gen-icons: no <path d> in ${file}.svg`);
    process.exit(1);
  }
  out[name] = ds.join('');
}

const body = Object.keys(out)
  .map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(out[k])},`)
  .join('\n');
fs.writeFileSync(
  OUT,
  `// generated — run node scripts/gen-icons.js\n// Source: pixelarticons 2.4.2 (MIT), see assets/licenses/pixelarticons-LICENSE\n` +
    `/* eslint-disable */\nexport const ICON_VIEWBOX = 24;\n\nexport const ICON_PATHS = {\n${body}\n} as const;\n`,
);
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${Object.keys(out).length} icons)`);
