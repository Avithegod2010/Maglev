import { formatBytes } from '../constants/format';
import { languageName, type VideoSiteOption, type VideoSiteSubtitle } from './videoSites';

/** A read answer is usable for a download for this long: site links expire (the same 10 minutes the native read cache keeps). */
export const OPTIONS_FRESH_MS = 10 * 60 * 1000;

/** Download options never waits on a read longer than this (the same limit as the card's background job). */
export const OPTIONS_HARD_LIMIT_MS = 3 * 60 * 1000;

/** True while an answer read at [readAt] is less than 10 minutes old. */
export function answerIsFresh(readAt: number, now: number): boolean {
  return now - readAt >= 0 && now - readAt < OPTIONS_FRESH_MS;
}

/** How long until an answer read at [readAt] goes stale; 0 when it already has. */
export function msUntilStale(readAt: number, now: number): number {
  return Math.max(0, readAt + OPTIONS_FRESH_MS - now);
}

/** A row's identity across reads and language changes: its height, or "audio". Row ids change with the sound track. */
export function optionKey(o: Pick<VideoSiteOption, 'audioOnly' | 'height'>): string {
  return o.audioOnly ? 'audio' : String(o.height);
}

/** The Languages row's value: the picked names, or "None". */
export function subtitleSummary(picked: readonly string[]): string {
  if (picked.length === 0) return 'None';
  return picked.map((l) => languageName(l) || l).join(', ');
}

/** The footer's size line: "About 240 MB", "About 240 MB, plus subtitles", "Plus subtitles", or nothing when unknown. */
export function footerSize(estBytes: number | null, withSubtitles: boolean): string | null {
  if (estBytes) return `About ${formatBytes(estBytes)}${withSubtitles ? ', plus subtitles' : ''}`;
  return withSubtitles ? 'Plus subtitles' : null;
}

/** The site's own subtitle tracks, then the ones it made automatically. */
export function splitSubtitles(all: readonly VideoSiteSubtitle[]): { own: VideoSiteSubtitle[]; auto: VideoSiteSubtitle[] } {
  return { own: all.filter((s) => !s.auto), auto: all.filter((s) => s.auto) };
}

/** `maglev://download-options?url=&holder=` as the router path. The holder is the read the Quick card handed over. */
export interface OptionsParams {
  url?: string;
  holder?: string;
}

export const OPTIONS_COPY = {
  title: 'Download options',
  reading: 'Reading the video…',
  readAgain: 'Checking the video again…',
  readThis: 'Read this video',
  readThisBody: 'Maglev reads the page to find the sizes you can pick.',
  video: 'Video',
  sound: 'Sound',
  soundLanguage: 'Sound language',
  soundQuality: 'Sound quality',
  subtitles: 'Subtitles',
  saveSubtitles: 'Save subtitles',
  saveSubtitlesBody: 'Saved as a separate file next to the video.',
  languages: 'Languages',
  subtitleLanguages: 'Subtitle languages',
  subtitleLanguagesBody: 'Each one is saved as its own file.',
  madeAutomatically: 'Made automatically',
  madeAutomaticallyBody: 'Made by the site, may have mistakes',
  done: 'Done',
  saveTo: 'Save to',
  download: 'Download',
  tryAgain: 'Try again',
  close: 'Close',
} as const;
