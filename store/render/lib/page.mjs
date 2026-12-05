// One app screen as an HTML page, 434 dp wide (the reference phone). Units are dp; the renderer
// picks the device pixel ratio. Shared pieces (status bar, tab bar, header, chips, buttons) live here
// so every screen draws them the same way. Sizes follow the components named in each comment.
import { colors as c, fontFaces, icon, tabBar } from './app.mjs';

export const VIEW_W = 434;
export const VIEW_H = 964;

const alpha = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
export { alpha };

const tokens = `:root{--bg:${c.bg};--surface:${c.surface};--raised:${c.surfaceRaised};--border:${c.border};--border-strong:${c.borderStrong};
--text:${c.text};--muted:${c.textMuted};--faint:${c.textFaint};--accent:${c.accent};--on-accent:${c.onAccent};--accent-text:${c.accentText};
--download:${c.download};--upload:${c.upload};--paused:${c.paused};--success:${c.success};--warning:${c.warning};--danger:${c.danger};
--overlay:${c.overlay};--sel-bg:${c.selBg};--sel-border:${c.selBorder};--accent-15:${alpha(c.accent, 0.15)};--accent-16:${alpha(c.accent, 0.16)};
--accent-12:${alpha(c.accent, 0.12)};--accent-20:${alpha(c.accent, 0.2)};--status-h:46px;--gesture-h:23px}`;

const BASE = `
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${VIEW_W}px;height:var(--vh);overflow:hidden;background:var(--bg);color:var(--text)}
body{font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased;position:relative;display:flex;flex-direction:column}
.heading{font-family:Inter;font-weight:700}
.mono{font-weight:500;font-variant-numeric:tabular-nums}
.ell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
i.px{display:inline-flex;flex-shrink:0}i.px svg{width:100%;height:100%;shape-rendering:crispEdges}
/* store status bar (not app UI): 12:30, Wi-Fi, full battery */
.statusbar{height:var(--status-h);flex-shrink:0;position:relative;z-index:50}
.statusbar .sb{position:absolute;left:0;right:0;top:0;height:33.6px;display:flex;align-items:center;justify-content:space-between;padding:0 21.6px 0 26.4px;font:600 17px Inter;letter-spacing:.2px;color:var(--text)}
.statusbar .sys{display:flex;gap:7.2px;align-items:center}
.gesture{height:var(--gesture-h);flex-shrink:0;display:flex;justify-content:center;align-items:center}
.gesture::after{content:'';width:80px;height:3.5px;border-radius:2px;background:#E5E7EB}
/* components/ui/Screen.tsx header: minHeight 56, paddingH 8; title heading 17 */
.hdr{min-height:56px;display:flex;align-items:center;padding:0 8px;flex-shrink:0}
.hdr .title{font:700 17px Inter;margin-left:4px}
/* components/ui/IconButton.tsx: 44x44, icon 20 */
.ib{width:44px;height:44px;display:flex;align-items:center;justify-content:center;color:var(--text);flex-shrink:0}
/* components/ui/Chip.tsx: minHeight 44, paddingH 16, pill, 1px border, label SemiBold 13 */
.chip{min-height:44px;display:flex;align-items:center;gap:8px;padding:4px 16px;border-radius:999px;border:1px solid var(--border);background:var(--surface);font-weight:600;font-size:13px;white-space:nowrap;flex-shrink:0;color:var(--text)}
.chip.on{background:var(--accent-15);border-color:var(--accent);color:var(--accent-text)}
.chip .n{min-width:20px;height:20px;padding:0 5px;border-radius:4px;background:var(--raised);display:flex;align-items:center;justify-content:center;font-weight:500;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.chip.on .n{background:var(--accent-20);color:var(--accent-text)}
/* components/ui/Button.tsx: radius 10, 1px border, paddingH 20, gap 8, md 44, lg 52, label SemiBold 15, icon 20 */
.btn{display:flex;align-items:center;justify-content:center;gap:8px;border-radius:10px;border:1px solid transparent;padding:4px 20px;min-height:44px;font:600 15px Inter;white-space:nowrap}
.btn.lg{min-height:52px}.btn.pri{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.btn.sec{background:var(--surface);border-color:var(--border);color:var(--text)}.btn.ghost{color:var(--accent-text)}
.btn.danger{border-color:var(--danger);color:var(--danger)}
/* components/ui/RadioCard.tsx: gap 12, minHeight 64, pad 12, radius 10; icon box 32; title monoBold 13; radio 18 */
.rc{display:flex;align-items:center;gap:12px;min-height:64px;padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--bg)}
.rc.on{border-color:var(--sel-border);background:var(--sel-bg)}
.rc .ibox{width:32px;height:32px;display:flex;align-items:center;justify-content:center;border:1px solid var(--border);border-radius:6px;color:var(--muted)}
.rc .main{flex:1;min-height:24px}.rc .rt{font:600 13px/16px Inter;font-variant-numeric:tabular-nums}
.rc .rd{font:400 12px/17px Inter;color:var(--muted);margin-top:4px;min-height:17px}
.radio{width:18px;height:18px;border:2px solid var(--border-strong);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.rc.on .radio{border-color:var(--accent)}.rc.on .radio::after{content:'';width:8px;height:8px;background:var(--accent)}
/* components/ui/Toggle.tsx: 44x26, radius 6, knob 18 radius 4 */
.tg{width:44px;height:26px;border-radius:6px;border:1px solid var(--border-strong);background:var(--raised);position:relative;flex-shrink:0}
.tg::after{content:'';position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:4px;background:var(--muted)}
.tg.on{background:var(--accent);border-color:var(--accent)}.tg.on::after{left:21px;background:var(--on-accent)}
/* components/ui/ProgressBar.tsx: 6 high, radius 3 */
.bar{height:6px;border-radius:3px;background:var(--raised);overflow:hidden}.bar b{display:block;height:6px;border-radius:3px}
.bar.dl b{background:var(--download)}.bar.seed b{background:var(--upload)}
/* components/tabBarStyle.ts + app/(tabs)/_layout.tsx: 64 high; pill 56x28 radius 8; icon 20; label 11 */
.tabbar{height:64px;border-top:1px solid var(--border);display:flex;flex-shrink:0;background:var(--bg)}
.tab{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center}
.tab .iw{position:relative;width:56px;height:28px;display:flex;align-items:center;justify-content:center;color:var(--muted);border-radius:8px}
.tab.on .iw{background:var(--accent-16);color:var(--accent-text)}
.tab .lb{margin-top:2px;font-size:11px;color:var(--muted)}.tab.on .lb{font-weight:600;color:var(--text)}
.tab .badge{position:absolute;top:-4px;right:2px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--text);color:var(--bg);font-weight:600;font-size:10px;display:flex;align-items:center;justify-content:center}
/* components/ui/Sheet.tsx: overlay backdrop; surface, top radius 20, paddingH 20, top 8; grabber 36x4 */
.dim{position:absolute;inset:0;background:var(--overlay);z-index:20}
.sheet{position:absolute;left:0;right:0;bottom:0;background:var(--surface);border:1px solid var(--border);border-bottom:0;border-radius:20px 20px 0 0;padding:8px 20px 0;z-index:21}
.grab{width:36px;height:4px;border-radius:2px;background:var(--border-strong);margin:0 auto 16px}
.sheet .st{font-weight:600;font-size:17px;line-height:22px}
.sheet .ss{font-size:13px;line-height:18px;color:var(--muted);margin-top:4px}
.sheet .gesture{position:static}
`;

const WIFI = `<svg width="19.2" height="16.8" viewBox="0 0 16 14"><path fill="${c.text}" d="M8 13.5 0 3.6C2.2 1.8 5 .7 8 .7s5.8 1.1 8 2.9z"/></svg>`;
const BATT = `<svg width="13.2" height="21.6" viewBox="0 0 11 18"><rect x="3.5" y="0" width="4" height="2" rx=".6" fill="${c.text}"/><rect x="0" y="1.6" width="11" height="16.4" rx="2" fill="${c.text}"/></svg>`;
export const statusBar = () => `<div class=statusbar><div class=sb><span>12:30</span><span class=sys>${WIFI}${BATT}</span></div></div>`;
export const gesture = () => `<div class=gesture></div>`;

export const tabs = (active, opts) =>
  `<div class=tabbar>${tabBar(active, opts)
    .map((t) => `<div class="tab${t.on ? ' on' : ''}"><div class=iw>${icon(t.icon, 20)}${opts?.badges?.[t.id] ? `<span class=badge>${opts.badges[t.id]}</span>` : ''}</div><div class=lb>${t.title}</div></div>`)
    .join('')}</div>`;

export const header = (title, { back = true, right = '' } = {}) =>
  `<div class=hdr>${back ? `<div class=ib>${icon('back', 20)}</div>` : ''}<div class="title"${back ? '' : ' style="margin-left:8px;flex:1"'}>${title}</div>${right}</div>`;

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A whole page: fonts, tokens, base styles, the screen's own CSS and body. */
export function page({ css = '', body, vh = VIEW_H, extraCss = '' }) {
  return `<!doctype html><html><head><meta charset=utf-8><style>${fontFaces()}\n${tokens}\nhtml{--vh:${vh}px}${BASE}\n${css}\n${extraCss}</style></head><body>${body}</body></html>`;
}
