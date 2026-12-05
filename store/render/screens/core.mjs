// The six screens of the first store set: Transfers, Add a link (quality), Search, the browser's
// found-files tray, the subtitle sheet and Feeds. Layout numbers name the component they come from.
import { copy, format, rates, subs, hardening, transfers, icon, inline, inlineKey, asset, markSvg } from '../lib/app.mjs';
import { statusBar, gesture, tabs, header, esc } from '../lib/page.mjs';

const { formatBytes, formatSpeed, formatCompactAmount, sizeLabel } = format;
const eta = (s) => `${rates.formatEta(s, null)} left`;
const pct = (d, t) => `${Math.floor((d / t) * 100)}%`;

// components/HeaderBar.tsx: the Maglev mark and wordmark, then sort and search.
const MARK = markSvg();
export const brandHeader = () =>
  `<div class=bh><div class=brandrow>${MARK}<span class=wm>MAGLEV</span></div><div class=ib>${icon('sort', 20)}</div><div class=ib>${icon('search', 20)}</div></div>`;

export const CARD_CSS = `
.bh{min-height:56px;display:flex;align-items:center;padding:0 8px;border-bottom:1px solid var(--border);flex-shrink:0}
.brandrow{flex:1;display:flex;align-items:center;gap:12px;padding-left:8px}
.mark{height:22px;width:53.5px;display:block}.wm{font-family:Silkscreen;font-size:14px}
/* components/FilterPills.tsx: padding 16/8, gap 8 */
.prow{display:flex;gap:8px;padding:8px 16px;overflow:hidden;flex-shrink:0}
/* app/(tabs)/index.tsx list: paddingTop 4, gap 8 */
.list{flex:1;overflow:hidden;padding-top:4px;display:flex;flex-direction:column;gap:8px}
/* components/TransferCard.tsx: minHeight 104, margin 16, radius 14; rail 24; name mono 13/18 two lines */
.card{position:relative;min-height:104px;margin:0 16px;background:var(--surface);border:1px solid var(--border);border-radius:14px;flex-shrink:0;display:flex}
.press{flex:1;display:flex;gap:12px;padding:12px 52px 12px 16px;min-width:0}
.rail{width:24px;display:flex;align-items:center;justify-content:center;color:var(--muted)}
.cbody{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;justify-content:space-between}
.name{font-weight:500;font-size:13px;line-height:18px;min-height:36px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-variant-numeric:tabular-nums}
/* components/transfers/StatusLine.tsx: mono 12/18 */
.sl{display:flex;align-items:center;gap:8px;min-height:18px;font-weight:500;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.sl .left{flex:1;min-width:0;display:flex;white-space:nowrap;overflow:hidden}.sl .slot{flex-shrink:0;display:flex;align-items:center;white-space:pre}.sl .amt{color:var(--muted)}
.sl.dl{color:var(--download)}.sl.acc{color:var(--accent-text)}.sl.mut{color:var(--muted)}
.act{position:absolute;right:8px;top:50%;margin-top:-22px;width:44px;height:44px;display:flex;align-items:center;justify-content:center}
/* components/FloatingActionButton.tsx: 56x56, radius 14 */
.fab{position:absolute;right:16px;bottom:calc(64px + var(--gesture-h) + 16px);width:56px;height:56px;border-radius:14px;background:var(--accent);color:var(--on-accent);display:flex;align-items:center;justify-content:center}
`;

/** One Transfers card from a data.json entry. `bar` and `slot` let a screen swap in its own bar or speed part. */
export function card(t, { bar, slotPre = '' } = {}) {
  let barHtml, line, action = 'pause';
  if (t.seeding) {
    barHtml = `<div class="bar seed"><b style="width:100%"></b></div>`;
    line = `<div class="sl acc"><div class=left>${inline('components/transfers/model.ts', 'Done · Seeding')}</div><div class=slot>↑ ${formatSpeed(t.up)}</div></div>`;
  } else if (t.doneIn) {
    barHtml = `<div class="bar seed"><b style="width:100%"></b></div>`;
    line = `<div class="sl acc"><div class=left>${esc(t.doneIn)}</div><div class=slot>${formatBytes(t.total)}</div></div>`;
    action = t.external ? 'external' : 'play';
  } else if (t.finishing) {
    barHtml = `<div class="bar dl"><b style="width:100%"></b></div>`;
    line = `<div class="sl mut"><div class=left>${t.finishingLabel}</div><div class=slot>${formatBytes(t.total)}</div></div>`;
  } else {
    barHtml = bar ? bar(t) : `<div class="bar dl"><b style="width:${((t.done / t.total) * 100).toFixed(1)}%"></b></div>`;
    line = `<div class="sl dl"><div class=left>${eta(t.eta)} · ${pct(t.done, t.total)}</div><div class=slot><span class=amt>${formatCompactAmount(t.done, t.total)} · </span>${slotPre}${formatSpeed(t.speed)}</div></div>`;
  }
  return `<div class=card><div class=press><div class=rail>${icon(t.icon, 24)}</div><div class=cbody><div class=name>${esc(t.name)}</div>${barHtml}${line}</div></div><div class=act>${icon(action, 20)}</div></div>`;
}

export const filterRow = (counts, n = 3) =>
  `<div class=prow>${transfers.FILTERS.slice(0, n)
    .map((f, i) => `<div class="chip${i === 0 ? ' on' : ''}"><span>${f.label}</span><span class=n>${counts[f.id] ?? 0}</span></div>`)
    .join('')}</div>`;

export function transfersScreen(D) {
  const list = D.transfers;
  const counts = { all: list.length, downloading: list.filter((t) => t.speed).length, seeding: list.filter((t) => t.seeding).length };
  return {
    css: CARD_CSS,
    body: `${statusBar()}${brandHeader()}${filterRow(counts)}<div class=list>${list.map((t) => card(t)).join('')}</div>
<div class=fab>${icon('plus', 24)}</div>${tabs('index')}${gesture()}`,
  };
}

export function qualityScreen(D) {
  const q = D.quality;
  const F = 'app/add-download.tsx';
  const row = (label, bytes, ic, on) =>
    `<div class="rc${on ? ' on' : ''}"><div class=ibox>${icon(ic, 20)}</div><div class=main><div class=rt>${label} · about ${formatBytes(bytes)}</div><div class=rd></div></div><div class=radio></div></div>`;
  return {
    css: `.content{padding:16px;display:flex;flex-direction:column;gap:12px}
.field{display:flex;align-items:flex-start;min-height:48px;border:1px solid var(--border-strong);border-radius:10px;background:var(--surface);padding:0 12px}
.field .val{flex:1;padding:12px 0 12px 4px;font:500 15px/21px Inter}.field .ext{padding-top:12px;font:500 15px/21px Inter;color:var(--muted)}
.meta{font:500 12px/18px Inter;color:var(--muted)}.cards{display:flex;flex-direction:column;gap:8px}.g2{margin-top:12px}
.rc .rd{height:23px}`,
    body: `${statusBar()}${header(inline(F, 'Add a link'))}<div class=content>
<div class=field><div class=val>${esc(q.name)}</div><div class=ext>.${q.ext}</div></div>
<div class=meta>${inline(F, 'Quality')}</div>
<div class=cards><div class=meta>Video</div>${q.video.map(([l, b], i) => row(l, b, 'file-video', i === 0)).join('')}</div>
<div class="cards g2"><div class=meta>Audio</div>${row(q.audio[0], q.audio[1], 'file-audio', false)}</div>
<div class="btn lg pri" style="margin-top:4px">${inline(F, 'Start')}</div></div>`,
  };
}

export function searchScreen(D) {
  const s = D.search;
  const F = 'app/(tabs)/search.tsx';
  const sortBest = inlineKey('components/search/SortFilterSheet.tsx', 'best');
  const rows = s.results
    .map(([n, size, se, le, age, via]) => `<div class=row><div class=rmain><div class=tile>${icon('file-video', 20)}</div><div class=text><div class=rname>${esc(n)}</div>
<div class=meta><span class=mt>${formatBytes(size)}</span><span class=stat><span class=up>${icon('upload', 16)}</span><span class=mt>${se}</span></span><span class=stat><span class=dn>${icon('download', 16)}</span><span class=mt>${le}</span></span></div>
<div class=meta><span class=stat><span class=dn>${icon('clock', 16)}</span><span class=age>${age}</span></span><span class="age ell">· ${via}</span></div></div></div><div class=add>${icon('download', 20)}</div></div>`)
    .join('');
  return {
    css: `.shdr{min-height:56px;display:flex;align-items:center;padding:0 8px;flex-shrink:0}.shdr .title{flex:1;margin-left:8px;font:700 17px Inter}
.browser{display:flex;align-items:center;gap:8px;height:44px;padding:0 12px;border-radius:10px;border:1px solid var(--border-strong);background:var(--surface);font-weight:600;font-size:13px}
.field{margin:0 16px;height:48px;display:flex;align-items:center;padding-left:12px;padding-right:4px;gap:8px;background:var(--surface);border:1px solid var(--border-strong);border-radius:10px}
.field .q{flex:1;font-size:15px}.lead{color:var(--muted);display:flex}
.chips{margin:12px 0 8px;overflow:hidden;flex-shrink:0}.chipin{display:flex;gap:8px;padding:0 16px;width:max-content}
.sum{display:flex;align-items:center;justify-content:space-between;padding:8px 16px 8px}.count{font-weight:600;font-size:13px}
.sb{display:flex}.gb{min-height:44px;display:flex;align-items:center;gap:8px;padding:4px 12px;color:var(--accent-text);font-weight:600;font-size:15px}
.slist{padding:0 16px;flex:1;overflow:hidden}
.row{display:flex;align-items:center;min-height:72px;padding:12px 8px 12px 12px;margin-bottom:8px;border-radius:10px;background:var(--surface);border:1px solid var(--border)}
.rmain{flex:1;display:flex;align-items:center;gap:12px;min-width:0}
.tile{width:36px;height:36px;display:flex;align-items:center;justify-content:center;border-radius:6px;border:1px solid var(--border);background:var(--raised);flex-shrink:0}
.text{flex:1;display:flex;flex-direction:column;gap:4px;min-width:0}.rname{font-weight:500;font-size:13px;line-height:18px}
.meta{display:flex;align-items:center;gap:12px;min-width:0}.stat{display:flex;align-items:center;gap:4px}
.mt{font-weight:500;font-variant-numeric:tabular-nums;font-size:12px;color:var(--muted)}.age{font-size:11px;color:var(--muted)}
.up{color:var(--accent-text);display:flex}.dn{color:var(--muted);display:flex}.add{width:44px;height:44px;display:flex;align-items:center;justify-content:center;color:var(--accent-text);flex-shrink:0}`,
    body: `${statusBar()}<div class=shdr><div class=title>${inline(F, 'Search')}</div><div class=browser>${icon('network', 16)}<span>${inline(F, 'Browser')}</span></div><div class=ib>${icon('filter', 20)}</div></div>
<div class=field><span class=lead>${icon('search', 16)}</span><div class=q>${esc(s.query)}</div><div class=ib>${icon('close', 16)}</div></div>
<div class=chips><div class=chipin>${s.categories.map((c, i) => `<div class="chip${i === 0 ? ' on' : ''}">${c}</div>`).join('')}</div></div>
<div class=sum><span class=count>${s.count} results</span><div class=sb><div class=gb>${icon('alarm', 20)}${inline(F, 'Watch')}</div><div class=gb>${icon('sort', 20)}${sortBest}</div></div></div>
<div class=slist id=list>${rows}</div>${tabs('search')}${gesture()}
<script>{/* the category row is a plain ScrollView: shown scrolled so both edges fall between chips */const c=document.querySelector('.chipin');c.style.transform='translateX(-'+(c.children[2].offsetLeft-4)+'px)'}</script>`,
  };
}

export const BROWSER_BAR_CSS = `.abar{min-height:56px;display:flex;align-items:center;padding:0 4px;flex-shrink:0}
.addr{flex:1;height:44px;display:flex;align-items:center;gap:8px;padding:0 12px;background:var(--surface);border:1px solid var(--border);border-radius:10px}
.lockbox{width:24px;height:44px;display:flex;align-items:center;justify-content:center;color:var(--muted)}.host{font-weight:500;font-size:13px}
.tb{width:44px;height:44px;display:flex;align-items:center;justify-content:center}
.tabbox{padding:2px 6px;border-radius:6px;border:2px solid var(--muted);font-weight:600;font-size:11px;line-height:16px}
.progress{height:3px;flex-shrink:0}.pbody{flex:1;position:relative;overflow:hidden}`;
export const browserBar = (host, n) =>
  `<div class=abar><div class=addr><span class=lockbox>${icon('lock', 16)}</span><span class="host ell">${esc(host)}</span></div><div class=tb><span class=tabbox>${n}</span></div><div class=tb>${icon('more', 20)}</div></div><div class=progress></div>`;

/** A plain sample web page about an open movie (not Maglev UI). */
export const WEB_CSS = `.web{position:absolute;inset:0;background:#0F1012;color:#EDEDED;font-family:Arial,sans-serif}
.player{position:relative;width:434px;height:262px;background:#000;overflow:hidden}.player img{width:100%;height:100%;object-fit:cover}
.ctrl{position:absolute;left:0;right:0;bottom:0;height:44px;background:linear-gradient(transparent,rgba(0,0,0,.55));display:flex;align-items:center;gap:12px;padding:0 14px;font:500 12px Arial,sans-serif;color:#fff}
.ctrl .pb{flex:1;height:3px;border-radius:2px;background:rgba(255,255,255,.3);position:relative}
.ctrl .pb::after{content:'';position:absolute;left:0;top:0;bottom:0;width:8.4%;background:#fff}
.ctrl .knob{position:absolute;left:8.4%;top:50%;width:11px;height:11px;margin:-5.5px 0 0 -5.5px;border-radius:50%;background:#fff}
.pausei{width:12px;height:14px;border-left:4px solid #fff;border-right:4px solid #fff}
.wmeta{padding:16px 16px 0}.wmeta h1{font:700 22px/28px Arial,sans-serif;color:#F2F2F2}.wmeta .by{font-size:13px;color:#9A9A9A;margin-top:4px}
.wmeta p{font-size:14px;line-height:21px;color:#C4C4C4;margin-top:14px}.wmeta .tags{display:flex;gap:8px;margin-top:16px}
.wmeta .tags span{font-size:12px;color:#BDBDBD;border:1px solid #333;border-radius:14px;padding:5px 11px}`;
export const webPage = (b) =>
  `<div class=web><div class=player><img src="${asset(b.frame)}"><div class=ctrl><span class=pausei></span><span>${b.time}</span><span class=pb><span class=knob></span></span></div></div>
<div class=wmeta><h1>${esc(b.title)}</h1><div class=by>${esc(b.by)}</div><p>${esc(b.text)}</p><div class=tags>${b.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div></div>`;

export function browserScreen(D) {
  const b = D.browser;
  return {
    css: `${BROWSER_BAR_CSS}${WEB_CSS}
.overlay{position:absolute;left:12px;right:12px;bottom:12px;display:flex;justify-content:flex-end;z-index:5}
.hint{position:absolute;right:12px;bottom:64px;max-width:80%;padding:8px 12px;border-radius:10px;border:1px solid var(--border);background:var(--surface);font-size:12px;line-height:16px;color:var(--muted);z-index:5}`,
    body: `${statusBar()}${browserBar(b.host, b.tabs)}<div class=pbody>${webPage(b)}
<div class=hint>${hardening.foundHintText(b.found)}</div><div class=overlay><div class="btn sec">${icon('file', 20)}<span>${inline('app/browser.tsx', 'Files · ')}${b.found}</span></div></div></div>${gesture()}`,
  };
}

export function subtitlesScreen(D) {
  const s = D.subtitles;
  return {
    css: `.page{padding:0 16px}.dname{padding-top:4px;margin-bottom:12px;font-weight:600;font-size:17px;line-height:22px}
.pc{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:12px}
.pc .top{display:flex;justify-content:space-between;align-items:center}.badge{padding:2px 8px;border-radius:6px;border:1px solid var(--accent);background:var(--accent-12);color:var(--accent-text);font-weight:600;font-size:12px}
.pcnt{font-weight:600;font-size:22px}.pbar{height:6px;border-radius:3px;background:var(--accent)}
.content{margin-top:16px;display:flex;flex-direction:column;gap:8px}.hint{font-size:13px;line-height:18px;color:var(--muted)}
.nr{display:flex;align-items:center;gap:8px;min-height:44px}.nr .nt{flex:1}.sx{font-weight:500;font-size:13px;line-height:18px}.mirror{transform:scaleX(-1)}
.tabsrow{display:flex;gap:8px;padding:4px 0}.rows{display:flex;flex-direction:column;gap:4px}
.srow{min-height:56px;display:flex;flex-direction:column;justify-content:center;padding:8px 12px;border-radius:10px;border:1px solid var(--border);background:var(--surface)}
.srow.on{border-color:var(--sel-border);background:var(--sel-bg)}.rel{font-weight:500;font-size:13px;line-height:18px}
.smeta{font-size:12px;line-height:16px;color:var(--muted);margin-top:2px}.fit{color:var(--success)}.spad{height:25px}`,
    body: `${statusBar()}<div class=hdr style="justify-content:space-between"><div class=ib>${icon('back', 20)}</div><div class=ib>${icon('more', 20)}</div></div>
<div class=page><div class=dname>${esc(s.file)}</div><div class=pc><div class=top><span class=badge>${esc(s.doneIn)}</span><span class=pcnt>100%</span></div><div class=pbar></div></div></div>
<div class=dim></div><div class=sheet><div class=grab></div><div class=st>${inline('components/subtitles/SubtitleSheet.tsx', 'Subtitles')}</div><div class=ss>${esc(s.file)}</div>
<div class=content><div class=nr><div class=nt><div class=hint>${inline('components/subtitles/SubtitleSheet.tsx', 'Searching for')}</div><div class=sx>${esc(s.search)}</div></div><div class="ib mirror">${icon('pencil', 20)}</div></div>
<div class=tabsrow>${s.languages.map((l) => `<div class="chip${l === s.picked ? ' on' : ''}">${l}</div>`).join('')}</div>
<div class=rows>${s.rows.map(([r, fit, src], i) => `<div class="srow${i === 0 ? ' on' : ''}"><div class=rel>${esc(r)}</div><div class=smeta>${fit ? `<span class=fit>${subs.FITS_THIS_FILE}</span> · ` : ''}${src}</div></div>`).join('')}</div>
<div class=hint>${s.sources}</div><div class="btn pri">${subs.downloadButton(s.picked)}</div></div><div class=spad></div>${gesture()}</div>`,
  };
}

export function feedsScreen(D) {
  const f = D.feeds;
  const F = 'app/(tabs)/feeds.tsx';
  return {
    css: `.fsub{display:flex;align-items:center;justify-content:space-between;padding:0 16px 8px;flex-shrink:0}.fsub .st{font-size:13px;color:var(--muted)}
.auto{padding:0 16px 4px;display:flex;flex-direction:column;align-items:flex-start}.fchips{display:flex;gap:8px;padding:0 16px;margin-bottom:8px;overflow:hidden;flex-shrink:0}
.flist{flex:1;overflow:hidden;padding:0 16px}
.frow{display:flex;align-items:center;min-height:72px;padding:12px 8px 12px 16px;margin-bottom:8px;border-radius:10px;background:var(--surface);border:1px solid var(--border)}
.frow .tx{flex:1;display:flex;flex-direction:column;gap:4px;min-width:0}.tt{font-weight:600;font-size:14px;line-height:19px}
.nw{font-weight:600;font-size:11px;color:var(--accent-text)}.fm{font-size:12px;color:var(--muted)}.dl{color:var(--accent-text)}.ok{color:var(--success);opacity:.4}`,
    body: `${statusBar()}${header(inline(F, 'Feeds'), { back: false })}
<div class=fsub><span class="st mono">${f.summary}</span><div class="btn pri">${icon('plus', 20)}${inline(F, 'New feed')}</div></div>
<div class=auto><div class="btn ghost">${inline(F, 'Mark all seen')}</div><div class="btn ghost">${icon('rule', 20)}${inline(F, 'Auto-download rules')}</div></div>
<div class=fchips><div class="chip on">All</div>${f.feeds.map((x) => `<div class=chip>${x}</div>`).join('')}</div>
<div class=flist>${f.items.map(([t, isNew, size, age, src]) => `<div class=frow><div class=tx><div class=tt>${esc(t)}</div>${isNew ? '<div class=nw>New</div>' : ''}<div class="fm ell">${formatBytes(size)} · ${age} · ${src}</div></div><div class="ib ${isNew ? 'dl' : 'ok'}">${icon(isNew ? 'download' : 'check', 20)}</div></div>`).join('')}</div>
${tabs('feeds', { show: ['feeds'], badges: { feeds: f.items.filter((i) => i[1]).length } })}${gesture()}`,
  };
}

