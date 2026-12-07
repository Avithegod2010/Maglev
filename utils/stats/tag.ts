/**
 * The origin tag every add path hands the engine, so the finished row knows where it came from. One helper builds it, so Stats
 * being off means nothing is attached anywhere.
 */
import type { StatsTag } from '../../modules/maglev-engine/src/MaglevEngine.types.ts';
import { getStatsPrefs } from './prefs.ts';

const MAX_TEXT = 24;
const MAX_SITE = 253;
const MAX_DURATION = 172_800;

/** The tag as the engine takes it, or undefined while Stats are off or when nothing in it is usable. */
export function statsTag(tag: StatsTag, keep: boolean = getStatsPrefs().keepStats): StatsTag | undefined {
  if (!keep) return undefined;
  const out: StatsTag = {};
  const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined);
  const via = text(tag.via, MAX_TEXT);
  if (via) out.via = via;
  const format = text(tag.format, MAX_TEXT);
  if (format) out.format = format;
  const batch = text(tag.batch, MAX_TEXT);
  if (batch) out.batch = batch;
  const site = text(tag.site, MAX_SITE);
  if (site) out.site = site;
  const d = tag.durationSec;
  if (typeof d === 'number' && Number.isFinite(d) && d >= 1 && d <= MAX_DURATION) out.durationSec = Math.round(d);
  if (tag.noSite) out.noSite = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** `{ stats }` to spread into add options, or `{}` when there is nothing to attach. */
export function statsOption(tag: StatsTag, keep?: boolean): { stats?: StatsTag } {
  const t = statsTag(tag, keep);
  return t ? { stats: t } : {};
}

/** The tag for a file or stream found in the browser. Private browsing stores no site. */
export function browserTag(privateOn: boolean): StatsTag {
  return { via: 'browser', ...(privateOn ? { noSite: true } : {}) };
}

/** `1080p` for a video of that height; undefined when the height is unknown. */
export function videoFormat(height: number | null | undefined): string | undefined {
  return typeof height === 'number' && height > 0 ? `${Math.round(height)}p` : undefined;
}

/**
 * The format of a sound-only save: the conversion when there is one (mp3, opus), `original` when the site's own file is kept
 * as it is, else the extension the save wrote (m4a, opus).
 */
export function audioFormatOf(convertTo: string | null | undefined, keepsSource: boolean, ext: string): string {
  if (convertTo) return convertTo;
  if (keepsSource) return 'original';
  return ext === 'opus' ? 'opus' : 'm4a';
}
