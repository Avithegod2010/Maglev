// Screens for features added since the first store set: the browser's ad blocker, debrid on Add torrent,
// Boost, photo choice for posts, share and download at once, and streams saved as MP4.
import { copy, format, debrid, boost as boostUtils, downloadOptions, icon, inline, asset, colors, flowColors } from '../lib/app.mjs';
import { statusBar, gesture, tabs, header, esc, alpha } from '../lib/page.mjs';
import { CARD_CSS, card, brandHeader, filterRow, BROWSER_BAR_CSS, browserBar, WEB_CSS, webPage } from './core.mjs';

const { formatBytes, formatSpeed, formatCompactAmount } = format;

export function adblockScreen(D) {
  const a = D.adblock;
  const S = copy.siteSheetCopy;
  const F = 'components/browser/SiteSettingsSheet.tsx';
  const radios = [['bell', S.ask, S.askHint, true], ['check', S.allow, S.allowHint, false], ['close', S.block, S.blockHint, false]];
  return {
    css: `${BROWSER_BAR_CSS}${WEB_CSS}
.shead{display:flex;align-items:center;gap:12px;padding:0 16px 8px}.stile{width:40px;height:40px;border:1px solid var(--border);border-radius:10px;background:var(--surface);display:flex;align-items:center;justify-content:center;color:var(--accent-text)}
.shost{font-weight:500;font-size:13px}.ssec{font-size:12px;color:var(--muted);margin-top:2px}
.sect{font:700 12px Inter;color:var(--muted);padding:12px 16px 4px;display:flex;justify-content:space-between;align-items:baseline}.sect span{font:400 12px Inter}
.adrow{min-height:56px;display:flex;align-items:center;gap:12px;padding:8px 16px;border-radius:10px;background:var(--surface)}
.ltile{width:32px;height:32px;border-radius:10px;background:var(--raised);display:flex;align-items:center;justify-content:center;color:var(--muted)}
.lt{flex:1}.lt .t{font-size:15px}.lt .s{font-size:12px;color:var(--muted);margin-top:2px}
.rcs{display:flex;flex-direction:column;gap:8px;padding:0 16px 8px}.clr{padding:8px 16px}.sbody{margin-top:16px}`,
    body: `${statusBar()}${browserBar(a.host, 3)}<div class=pbody>${webPage(D.browser)}</div>
<div class=dim></div><div class=sheet><div class=grab></div><div class=st>${S.title}</div><div class=sbody>
<div class=shead><div class=stile>${icon('lock', 20)}</div><div><div class=shost>${esc(a.host)}</div><div class=ssec>${S.secure}</div></div></div>
<div class=sect>${S.adsSection}</div>
<div class=adrow><div class=ltile>${icon('shield', 16)}</div><div class=lt><div class=t>${S.adsToggle}</div><div class=s>${S.blockedOnPage(a.blocked)}</div></div><div class="tg on"></div></div>
<div class=sect>${S.popupsSection}<span>${S.blockedOnPage(a.popups)}</span></div>
<div class=rcs>${radios.map(([ic, t, h, on]) => `<div class="rc${on ? ' on' : ''}"><div class=ibox>${icon(ic, 20)}</div><div class=main><div class=rt>${t}</div><div class=rd>${h}</div></div><div class=radio></div></div>`).join('')}</div>
<div class=clr><div class="btn danger">${S.clear}</div></div></div>${gesture()}</div>`,
  };
}

export function debridScreen(D) {
  const d = D.debrid;
  const C = debrid.debridAddCopy;
  const F = 'app/add-torrent.tsx';
  const total = d.files.reduce((s, f) => s + f[2], 0);
  const sp = copy.addTorrentSpaceCopy;
  return {
    css: `.alist{padding:0 16px;flex:1;overflow:hidden;display:flex;flex-direction:column;gap:8px}
.seg{height:44px;padding:3px;display:flex;gap:3px;border-radius:10px;border:1px solid var(--border);background:var(--surface)}
.sg{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;border-radius:7px;font-weight:600;font-size:13px;color:var(--muted)}
.sg.on{background:var(--accent);color:var(--on-accent);flex:1.6}.sg .chev{width:44px;display:flex;justify-content:center;margin-right:-10px}
.cap{font-size:13px;color:var(--muted)}.ready{display:flex;align-items:center;gap:4px;font-size:13px;color:var(--accent-text)}
.tname{font-weight:500;font-size:15px;line-height:21px;margin-top:4px}.tmeta{font-weight:500;font-size:12px;color:var(--muted)}
.selc{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:0 8px 12px 16px;display:flex;flex-direction:column;gap:4px}
.selr{display:flex;align-items:center;justify-content:space-between}.selr .tmeta{padding-top:8px}.ghosts{display:flex}.ghosts .btn{padding:4px 12px}
.verd{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted)}.verd i{color:var(--accent-text)}
.frow{min-height:56px;display:flex;align-items:center;gap:8px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:6px 12px 6px 4px}
.cbx{width:44px;height:44px;display:flex;align-items:center;justify-content:center}.cbx b{width:20px;height:20px;border-radius:6px;background:var(--accent);color:var(--on-accent);display:flex;align-items:center;justify-content:center}
.fic{color:var(--muted);display:flex}.fp{flex:1;min-width:0}.fp .p{font-weight:500;font-size:13px}.fp .z{font-weight:500;font-size:11px;color:var(--muted);margin-top:2px}
.save{display:flex;align-items:center;gap:12px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px}.save .t{flex:1}.save .p{font-weight:500;font-size:13px;margin-top:2px}
.bottom{padding:12px 16px 12px;border-top:1px solid var(--border);background:var(--bg);flex-shrink:0}`,
    body: `${statusBar()}${header(inline(F, 'Add torrent'))}<div class=alist>
<div class=seg><div class=sg>${C.directLabel}</div><div class="sg on">${icon('cloud', 20)}${C.debridLabel(d.service)}<span class=chev>${icon('chevron-down', 24)}</span></div></div>
<div class=cap>${C.debridCaption(d.service)}</div>
<div class=ready>${icon('check', 16)}${C.ready(d.service)}</div>
<div class=tname>${esc(d.name)}</div><div class=tmeta>${formatBytes(total)} · ${d.files.length} files</div>
<div class=selc><div class=selr><span class=tmeta>${sp.selected(d.files.length, d.files.length)}</span><div class=ghosts><div class="btn ghost">${inline(F, 'All')}</div><div class="btn ghost">${inline(F, 'None')}</div></div></div>
<div class=verd>${icon('check', 20)}${sp.fits(formatBytes(d.free - total))}</div></div>
${d.files.map(([p, ic, z]) => `<div class=frow><div class=cbx><b>${icon('check', 16)}</b></div><span class=fic>${icon(ic, 20)}</span><div class=fp><div class="p ell">${esc(p)}</div><div class=z>${formatBytes(z)}</div></div></div>`).join('')}
<div class=save><div class=t><div class=tmeta>${inline(F, 'Save to')}</div><div class=p>${esc(d.path)}</div></div><div class="btn sec">${inline(F, 'Change')}</div></div>
</div><div class=bottom><div class="btn lg pri">${C.startDownload(formatBytes(total))}</div></div>${gesture()}`,
  };
}

export function boostScreen(D) {
  const b = D.boost;
  // The strip's words come from the app's own model (utils/boost.ts), fed a status that says Boost is working.
  const strip = boostUtils.boostStripModel(true, { state: 'boosting', downloading: true, mobileBps: b.speed, usedBytes: b.used, limitBytes: b.limit, period: 'day', mobileConnections: 2 });
  const mobile = flowColors.mobileDark;
  // components/ui/FlowChevrons.tsx: 16 dp tiles of 2 dp cells, Wi-Fi chevrons in the download colour, mobile ones violet.
  const tile = (x, c) => `<path d='M${x} 0h2v2h-2zM${x + 2} 2h2v2h-2zM${x} 4h2v2h-2z' fill='${c}'/>`;
  const chev = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='16' height='6' shape-rendering='crispEdges'>${tile(0, colors.download)}${tile(8, mobile)}</svg>`)}")`;
  const bar = (t) => {
    const w = (t.done / t.total) * 100;
    return `<div class=fbar><div class=bar><b class=flow style="width:${w.toFixed(1)}%"></b></div><span class=bolt style="left:calc(${w.toFixed(1)}% - ${(w / 100) * 14}px + 2px)">${icon('boost', 12)}</span></div>`;
  };
  const bolt = `<span class=sbolt>${icon('boost', 12)}</span>`;
  const active = b.cards.filter((c) => c.speed).length;
  return {
    css: `${CARD_CSS}
.boostw{padding:8px 16px 0;flex-shrink:0}.boost{display:flex;align-items:center;gap:12px;min-height:60px;padding:8px 8px 8px 16px;background:var(--surface);border:1px solid var(--border);border-radius:14px}
.boost .z{color:var(--accent-text);display:flex}.boost .tx{flex:1;min-width:0}.boost .t{font-weight:600;font-size:14px}
.boost .l{font-weight:500;font-size:12px;line-height:17px;color:var(--muted);margin-top:2px;font-variant-numeric:tabular-nums}.boost .l b{font-weight:500;color:var(--download)}
.boost .btn{padding:4px 12px;font-size:14px}
.fbar{position:relative;padding-right:14px}.fbar .bar b.flow{background:${alpha(colors.download, 0.22)} ${chev} 0 0/16px 6px repeat-x}
.bolt{position:absolute;top:-3px;width:12px;height:12px;color:var(--warning);display:flex}.sbolt{color:var(--warning);display:flex;margin-right:4px}`,
    body: `${statusBar()}${brandHeader()}
<div class=boostw><div class=boost><span class=z>${icon('boost', 20)}</span><div class=tx><div class=t>${strip.title}</div><div class=l><b>${strip.speed}</b> ${strip.line}</div></div><div class="btn ghost">${copy.networkCopy.boost.stop}</div></div></div>
${filterRow({ all: b.cards.length, downloading: active, seeding: 0 })}
<div class=list>${b.cards.map((t) => card(t, { bar, slotPre: bolt })).join('')}</div>
<div class=fab>${icon('plus', 24)}</div>${tabs('index')}${gesture()}`,
  };
}

export function photosScreen(D) {
  const p = D.photos;
  const P = copy.photoCopy;
  const O = downloadOptions.OPTIONS_COPY;
  const F = 'app/download-options.tsx';
  const picked = p.rows.filter((r) => r[3]);
  const nPhotos = picked.filter((r) => r[0] === 'photo').length, nVideos = picked.length - nPhotos;
  // Sample rows keep their size as "1080 × 1350" and length as "Video · 0:14"; the app's own wording is rebuilt from them.
  const detail = ([kind, , det]) => {
    if (kind === 'video') return `${O.video} · ${det.split(' · ')[1]}`;
    const [w, h] = det.split(' × ').map(Number);
    return P.size(w, h);
  };
  return {
    css: `.content{padding:0 16px;display:flex;flex-direction:column;gap:12px;flex:1;overflow:hidden}
.head{display:flex;gap:12px;align-items:center}.head img{width:96px;height:54px;border-radius:6px;border:1px solid var(--border);object-fit:cover}
.head .t{font-weight:600;font-size:13px}.head .m{font-size:12px;color:var(--muted);margin-top:2px}
.seg{height:44px;padding:3px;display:flex;gap:3px;border-radius:10px;border:1px solid var(--border);background:var(--surface)}
.sg{flex:1;display:flex;align-items:center;justify-content:center;border-radius:7px;font-weight:600;font-size:13px;color:var(--muted)}.sg.on{background:var(--accent-12);color:var(--accent-text);font-weight:700}
.lrow{display:flex;align-items:center;gap:8px}.lab{font-weight:600;font-size:12px;color:var(--muted)}
.tag{padding:2px 8px;border-radius:999px;border:1px solid var(--border);background:var(--surface);font:600 11px Inter;color:var(--muted)}
.crow{display:flex;justify-content:space-between;align-items:center}.crow .c{font-weight:500;font-size:13px}
.plist{border:1px solid var(--border);border-radius:10px;background:var(--surface)}
.prow{min-height:64px;display:flex;align-items:center;gap:12px;padding:8px 4px 8px 12px}.prow+.prow{border-top:1px solid var(--border)}
.prow img{width:48px;height:48px;border-radius:6px;object-fit:cover}.prow .tx{flex:1}.prow .n{font-size:13px}.prow .d{font-size:12px;color:var(--muted);margin-top:2px}
.cbx{width:44px;height:44px;display:flex;align-items:center;justify-content:center}.cbx b{width:20px;height:20px;border-radius:6px;border:2px solid var(--border-strong);display:flex;align-items:center;justify-content:center}
.cbx b.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.namel{font-weight:600;font-size:12px;color:var(--muted);margin-bottom:6px}.nfield{display:flex;align-items:center;min-height:48px;border:1px solid var(--border-strong);border-radius:10px;background:var(--surface);padding:0 12px;font:500 15px Inter}.nfield .v{flex:1}.nfield .e{color:var(--muted)}
.hint{font-size:12px;color:var(--muted)}
.foot{padding:12px 16px;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:8px;flex-shrink:0}.foot .s{text-align:center;font-size:12px;color:var(--muted)}`,
    body: `${statusBar()}${header(O.title)}<div class=content>
<div class=head><img src="${asset(p.rows[0][4])}"><div><div class=t>${esc(p.title)}</div><div class=m>${p.site} · ${p.summary}</div></div></div>
<div class=seg>${[P.allLabel, O.video, O.audio, P.label].map((l, i) => `<div class="sg${i === 0 ? ' on' : ''}">${l}</div>`).join('')}</div>
<div class=lrow><span class=lab>${P.itemsLabel}</span><span class=tag>${inline('components/ui/ExperimentalTag.tsx', 'Experimental')}</span></div>
<div class=crow><span class=c>${P.picked(picked.length, p.rows.length)}</span><div class="btn ghost" style="padding:4px 8px">${P.pickAll}</div></div>
<div class=plist>${p.rows.map(([kind, n, det, on, img]) => `<div class=prow><img src="${asset(img)}"><div class=tx><div class=n>${kind === 'photo' ? P.row(n) : P.videoRow(n)}</div><div class=d>${detail([kind, n, det])}</div></div><div class=cbx><b class="${on ? 'on' : ''}">${on ? icon('check', 16) : ''}</b></div></div>`).join('')}</div>
<div><div class=namel>${inline(F, 'File name')}</div><div class=nfield><span class=v>${esc(p.fileName)}</span><span class=e> 2.${p.ext}…</span></div></div>
<div class=hint>${P.itemNamesHint}</div><div class=hint>${P.allOneByOne(downloadOptions.allQueueQuality('1080'))}</div>
</div><div class=foot><div class=s>${P.youllGetItems(nPhotos, nVideos)}</div><div class="btn lg pri">${O.download}</div></div>${gesture()}`,
  };
}

export function shareScreen(D) {
  const s = D.share;
  const Q = copy.quickShareCopy.bar;
  // Behind the bar: the video app the link was shared from, drawn as a plain generic player (no real app's look).
  return {
    css: `.vapp{flex:1;position:relative;background:#0F0F0F;color:#F1F1F1;font-family:Arial,sans-serif;overflow:hidden}
.vplayer{width:434px;height:244px;background:#000}.vplayer img{width:100%;height:100%;object-fit:cover;display:block}
.vline{height:3px;background:#3A3A3A}.vline b{display:block;width:36%;height:3px;background:#E6E6E6}
.vmeta{padding:12px 14px}.vmeta h1{font:700 19px/25px Arial,sans-serif}.vmeta .v{font-size:12px;color:#AAA;margin-top:6px}
.vch{display:flex;align-items:center;gap:10px;padding:4px 14px 12px}.vch .av{width:34px;height:34px;border-radius:50%;background:#2A2A2A}.vch .n{font-size:14px;font-weight:700}
.vacts{display:flex;gap:8px;padding:0 14px}.vacts span{height:34px;padding:0 14px;border-radius:17px;background:#272727;display:flex;align-items:center;font-size:13px}
.vnext{padding:18px 14px 0;display:flex;flex-direction:column;gap:12px}.vnext div{display:flex;gap:10px}.vnext img{width:160px;height:90px;border-radius:8px;object-fit:cover;flex-shrink:0;display:block}
.vnext p{font-size:13px;color:#DDD}.vnext s{display:block;text-decoration:none;font-size:11px;color:#999;margin-top:4px}
/* QuickShareBar.kt: margins 16, card #0D1117, 1px #1F2937, radius 12; tile 36 raised radius 8, icon 20 accent */
.qwrap{position:absolute;left:16px;right:16px;bottom:16px}
.qbar{display:flex;align-items:center;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:8px 4px 8px 12px}
.qtile{width:36px;height:36px;border-radius:8px;background:var(--raised);display:flex;align-items:center;justify-content:center;color:var(--accent);flex-shrink:0}
.qtx{flex:1;padding:0 8px 0 12px}.qt{font-weight:700;font-size:15px}.ql{font-size:13px;color:#8B949E;padding-top:2px}
.qb{min-width:44px;min-height:44px;padding:0 12px;display:flex;align-items:center;font-weight:700;font-size:15px;color:var(--accent)}`,
    body: `${statusBar()}<div class=vapp><div class=vplayer><img src="${asset(s.frame)}"></div><div class=vline><b></b></div>
<div class=vmeta><h1>${esc(s.title)}</h1><div class=v>${esc(s.views)}</div></div><div class=vch><span class=av></span><span class=n>${esc(s.channel)}</span></div>
<div class=vacts><span>Like</span><span>Share</span><span>Save</span></div>
<div class=vnext>${s.next.map(([t, by, img]) => `<div><img src="${asset(img)}"><p>${esc(t)}<s>${esc(by)}</s></p></div>`).join('')}</div>
<div class=qwrap><div class=qbar><div class=qtile>${icon('file-video', 20)}</div><div class=qtx><div class=qt>${copy.quickShareCopy.video.addingToMaglev}</div><div class=ql>${esc(s.site)} · ${esc(s.quality)}</div></div><div class=qb>${Q.undo}</div><div class=qb>${Q.open}</div></div></div></div>${gesture()}`,
  };
}

export function mp4Screen(D) {
  const cards = D.mp4.cards.map((c) => ({ ...c, finishingLabel: inline('utils/downloadCopy.ts', 'Finishing') }));
  return {
    css: CARD_CSS,
    body: `${statusBar()}${brandHeader()}${filterRow({ all: cards.length, downloading: 1, seeding: 0 })}<div class=list>${cards.map((t) => card(t)).join('')}</div>
<div class=fab>${icon('plus', 24)}</div>${tabs('index')}${gesture()}`,
  };
}

