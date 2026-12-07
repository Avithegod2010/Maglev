/**
 * The year ticket: when it is offered, which lines it holds, and the choices the person made. Pure apart from the kv read and
 * write, so the lines can be tested without a screen. Nothing here ever holds a file name, title, page address or search word:
 * a line is a count, a site name the person chose to show, or a plain word.
 */
import { kvGet, kvSet } from '../prefs/kv.ts';
import { statsCopy as C } from '../../constants/copy.ts';
import { dayKey, dayNumber, dayOfDate, partsOf } from './time.ts';
import { longestStreakIn, rangeOf } from './insights.ts';
import { heatOf, qualityOf, savedOf, topSites, type Slice } from './slice.ts';
import { fmtCount, fmtHour, fmtSize } from './format.ts';

export interface TicketOptions {
  total: boolean;
  sites: boolean;
  hour: boolean;
  streak: boolean;
  quality: boolean;
  ads: boolean;
}
export const TICKET_OPTION_KEYS = ['total', 'sites', 'hour', 'streak', 'quality', 'ads'] as const;
export const DEFAULT_TICKET_OPTIONS: TicketOptions = { total: true, sites: true, hour: true, streak: true, quality: true, ads: true };
const KEY = 'maglev.stats.ticket.v1';

export function normalizeTicketOptions(raw: unknown): TicketOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_TICKET_OPTIONS };
  for (const k of TICKET_OPTION_KEYS) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean;
  return out;
}
export function getTicketOptions(): TicketOptions {
  try {
    const raw = kvGet(KEY);
    return normalizeTicketOptions(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_TICKET_OPTIONS };
  }
}
export function setTicketOptions(o: TicketOptions): void {
  try {
    kvSet(KEY, JSON.stringify(normalizeTicketOptions(o)));
  } catch {
    // Kept for this session only.
  }
}

export interface TicketWindow {
  /** 1 December to 31 January, by the local date. */
  offered: boolean;
  /** The year the ticket is for. In February to November, the year whose ticket arrives next 1 December. */
  year: number;
}
/** December gives this year's ticket, January last year's; any other month is the teaser. */
export function ticketWindow(nowMs: number, tz?: number): TicketWindow {
  const p = partsOf(dayNumber(dayKey(nowMs, tz)));
  if (p.m === 11) return { offered: true, year: p.y };
  if (p.m === 0) return { offered: true, year: p.y - 1 };
  return { offered: false, year: p.y };
}

export const yearRange = (year: number) => rangeOf('year', dayOfDate(year, 5, 1));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "1 Jan to 5 Dec" in December (today's date) and "1 Jan to 31 Dec" in January. */
export function admitSpan(win: TicketWindow, nowMs: number, tz?: number): { from: string; to: string } {
  const p = partsOf(dayNumber(dayKey(nowMs, tz)));
  return { from: '1 Jan', to: p.y === win.year ? `${p.d} ${MON[p.m]}` : '31 Dec' };
}

/** A public IP address is stored but never printed on the ticket. */
export const isAddress = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');

export interface TicketLines {
  band: string;
  year: string;
  admit: string;
  /** The stub's "No. N" is the year's finished downloads; hidden with the totals line. */
  no: string | null;
  big: string | null;
  summary: string | null;
  rows: { label: string; value: string }[];
}

/** Night train: the usual hour is from 21:00 to 04:59. */
export const isNightHour = (h: number): boolean => h >= 21 || h <= 4;

/** The lines of the ticket for one year slice. The options decide which appear. */
export function ticketLines(s: Slice, win: TicketWindow, opts: TicketOptions, nowMs: number, tz?: number): TicketLines {
  const span = admitSpan(win, nowMs, tz);
  const sum = (k: 'downloaded' | 'finished' | 'blocked') => s.daily.reduce((a, d) => a + Number(d[k] ?? 0), 0);
  const finished = sum('finished');
  const saved = savedOf(s);
  const parts = [`${fmtCount(finished)} ${finished === 1 ? 'download' : 'downloads'}`];
  const hours = Math.floor(saved.videoSecs / 3600);
  if (hours > 0) parts.push(`${fmtCount(hours)} h of video`);
  if (saved.songs > 0) parts.push(`${fmtCount(saved.songs)} ${saved.songs === 1 ? 'song' : 'songs'}`);
  const rows: TicketLines['rows'] = [];
  const R = C.year.rows;
  if (opts.sites) {
    const names = topSites(s, 'count', 50).filter((x) => !isAddress(x.host)).slice(0, 3).map((x) => x.host);
    if (names.length > 0) rows.push({ label: R.sites, value: names.join(', ') });
  }
  if (opts.hour) {
    const heat = heatOf(s);
    if (heat.ready && heat.peakHour != null) rows.push({ label: R.hour, value: fmtHour(heat.peakHour) + (isNightHour(heat.peakHour) ? R.nightTrain : '') });
  }
  if (opts.streak) {
    const today = dayNumber(dayKey(nowMs, tz));
    const run = longestStreakIn(s.dailyAll, winRange(win), today);
    if (run.days >= 2) rows.push({ label: R.streak, value: R.streakValue(String(run.days)) });
  }
  if (opts.quality) {
    const q = qualityOf(s);
    const names: Record<string, string> = { '2160': '4K', '1440': '1440p', '1080': '1080p', '720': '720p', '480': '480p or less' };
    const audio = [...q.audio].sort((a, b) => b.count - a.count)[0];
    const bits = [q.mostlyVideo ? names[q.mostlyVideo] : null, audio && audio.count > 0 ? (audio.key === 'original' ? 'Original' : audio.key === 'mp3' ? 'MP3' : audio.key === 'opus' ? 'Opus' : 'M4A') : null].filter(Boolean);
    if (bits.length > 0) rows.push({ label: R.quality, value: bits.join(' · ') });
  }
  if (opts.ads) {
    const n = sum('blocked');
    if (n > 0) rows.push({ label: R.ads, value: fmtCount(n) });
  }
  return {
    band: C.year.band(String(win.year)),
    year: String(win.year),
    admit: C.year.admit(span.from, span.to),
    no: opts.total ? C.year.stub.no(fmtCount(finished)) : null,
    big: opts.total ? fmtSize(sum('downloaded')) : null,
    summary: opts.total ? parts.join(' · ') : null,
    rows,
  };
}
const winRange = (win: TicketWindow) => yearRange(win.year);

/** Bar widths (1 to 3) for the barcode. Decoration seeded by the year only: it encodes nothing. */
export function barcodeBars(year: number, n = 40): number[] {
  let x = (year * 2654435761) >>> 0;
  return Array.from({ length: n }, () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return 1 + (x >>> 28) % 3;
  });
}

/** The file name the native side accepts. */
export const ticketFileName = (year: number): string => `maglev-${year}-ticket.png`;
