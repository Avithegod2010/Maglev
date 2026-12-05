import { sizeLabel } from '../constants/format.ts';
import type { AudioFormatPref } from './audioLadder.ts';
import { languageName, type VideoSiteOption, type VideoSiteSubtitle } from './videoSites.ts';

/**
 * What one download is: the picture and sound, the sound alone, a post's photos, or every item of a post with photos
 * and videos (`all`: photos as photos, videos as video).
 */
export type DownloadMode = 'all' | 'video' | 'audio' | 'photo';

/** The kinds a read has. `hasAll` is a post with photos and videos together. */
export interface ModeChoices {
  hasVideo: boolean;
  hasAudio: boolean;
  hasPhoto: boolean;
  hasAll: boolean;
}

/** The old two-tier MP3 quality, kept only for the estimate and the line below when no fixed bitrate is given. Normal is variable bit rate (`mp3Bitrate` 0), up to about 190 kbps; quiet or narrow sound comes out lower, so the size below is a ceiling. Small is variable too, at about 130 kbps, so it is always the smaller file. */
export type Mp3Quality = 'normal' | 'small';

/** About how big the MP3 comes out, from the length of the video. Null when the length is unknown. */
export function mp3EstBytes(q: Mp3Quality, durationSec: number | null): number | null {
  if (!durationSec || durationSec <= 0) return null;
  const kbps = q === 'small' ? 130 : 190;
  return Math.round((kbps * 1000 / 8) * durationSec);
}

/** A read answer is usable for a download for this long: site links expire (the same 10 minutes the native read cache keeps). */
export const OPTIONS_FRESH_MS = 10 * 60 * 1000;

/** Download options never waits on a read longer than this (the same limit as the card's background job). */
export const OPTIONS_HARD_LIMIT_MS = 3 * 60 * 1000;

/**
 * How long a read may still run: the 3-minute limit counted from [since], when the Quick card began it (a read handed
 * over from the card has used part of it), or the whole limit when there is no usable start.
 */
export function msLeftOfReadLimit(since: number | null, now: number): number {
  if (since === null || since > now || now - since >= OPTIONS_HARD_LIMIT_MS) return OPTIONS_HARD_LIMIT_MS;
  return OPTIONS_HARD_LIMIT_MS - (now - since);
}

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

/**
 * The kinds the switch offers match the post: a video (a reel, a video tweet) is Video and Audio, never Photo (its cover
 * is not a photo); a post of photos only is Photo; photos with videos add All; a sound only is Audio. [photoCount] and
 * [videoItemCount] are the post's photos and the videos placed among them (`info.photos`, `info.videoItems`).
 */
export function modeChoices(options: readonly VideoSiteOption[], photoCount = 0, videoItemCount = 0): ModeChoices {
  const hasVideo = options.some((o) => !o.audioOnly);
  return { hasVideo, hasAudio: options.some((o) => o.audioOnly), hasPhoto: photoCount > 0, hasAll: hasVideo && photoCount > 0 && videoItemCount > 0 };
}

/**
 * The mode the screen is on: what you picked when the read has it; a post of photos only is Photo; else the one kind
 * the read has. The switch shows only when there are two kinds or more. A post with photos and videos opens on All
 * ([picked] false: you haven't touched the switch yet).
 */
export function activeModeOf(mode: DownloadMode, c: ModeChoices, picked = true): DownloadMode {
  if (!c.hasVideo && !c.hasAudio) return 'photo';
  if (c.hasAll && (!picked || mode === 'all')) return 'all';
  if (mode === 'photo') return c.hasPhoto ? 'photo' : c.hasVideo ? 'video' : 'audio';
  if (mode === 'all') return c.hasVideo ? 'video' : 'audio';
  return !c.hasAudio ? 'video' : !c.hasVideo ? 'audio' : mode;
}

/** The switch's halves, in its order: only the kinds the read has. */
export function modeOptions(c: ModeChoices): DownloadMode[] {
  return [c.hasAll ? 'all' : null, c.hasVideo ? 'video' : null, c.hasAudio ? 'audio' : null, c.hasPhoto ? 'photo' : null].filter((m): m is DownloadMode => m !== null);
}

/**
 * The queue quality All saves a post's videos at, from the Video quality setting ('2160' … '360', 'ask'): the setting
 * when the queue has it, else "best" (up to 1080p). As `QuickVideoFlow.allQuality` in Kotlin.
 */
export function allQueueQuality(setting: string): 'best' | '1080p' | '720p' | '480p' | '360p' {
  const q = setting.endsWith('p') ? setting : `${setting}p`;
  return q === '1080p' || q === '720p' || q === '480p' || q === '360p' ? q : 'best';
}

/**
 * The "You'll get" line under the choices, from what is picked and nothing else: "1080p video, English sound, 2
 * subtitles · 252 MB", "M4A audio, Small quality · ~4 MB". The sound language shows only when the video
 * has more than one; the sound quality only when there is a choice. The size is plain when the site gave the real length, "~" when it is an estimate, and "size unknown" when there is none.
 */
export function youllGet(p: {
  mode: DownloadMode;
  picked: Pick<VideoSiteOption, 'height' | 'estBytes' | 'sizeExact'> & { extractAudio?: boolean };
  soundLanguage: string | null;
  soundQuality: 'small' | 'normal' | null;
  subtitleCount: number;
  /** Audio only: MP3 and its quality, when the sound is saved as MP3. */
  mp3?: Mp3Quality | null;
  /**
   * Audio only, from the sound ladder: the format, the rate text ("160 kbps", "Variable", "Lossless", or null when
   * unknown) and, for Original, the file's container ("WebM"). Replaces the M4A/MP3 wording above.
   */
  audio?: { format: AudioFormatPref; rate: string | null; container?: string | null };
}): string {
  const parts: string[] = [];
  if (p.mode === 'audio' && p.audio) {
    const { format, rate, container } = p.audio;
    parts.push(format === 'original' ? `Original audio${container ? ` (${container})` : ''}` : `${AUDIO_FORMAT_NAME[format]} audio`);
    if (rate) parts.push(rate);
  } else if (p.mode === 'audio' && p.mp3) {
    parts.push('MP3 audio', `${p.mp3 === 'small' ? 'Small' : 'Normal'} quality`);
  } else if (p.mode === 'audio') {
    parts.push('M4A audio');
    if (p.soundQuality) parts.push(`${p.soundQuality === 'small' ? 'Small' : 'Normal'} quality`);
  } else {
    parts.push(p.picked.height ? `${p.picked.height}p video` : 'Video');
    if (p.soundLanguage) parts.push(`${p.soundLanguage} sound`);
    if (p.subtitleCount > 0) parts.push(`${p.subtitleCount} ${p.subtitleCount === 1 ? 'subtitle' : 'subtitles'}`);
  }
  const est = p.picked.estBytes;
  // M4A taken out of a video: the number is what is downloaded, the m4a that comes out is smaller.
  const converted = p.audio ? p.audio.format === 'mp3' || p.audio.format === 'opus' : !!p.mp3;
  const takenOut = p.mode === 'audio' && !converted && p.picked.extractAudio === true;
  const size = !est ? 'size unknown' : takenOut ? `downloads ${sizeLabel(est, false)}` : sizeLabel(est, p.picked.sizeExact);
  return `${parts.join(', ')} · ${size}`;
}

const AUDIO_FORMAT_NAME: Record<AudioFormatPref, string> = { best: 'Best', original: 'Original', opus: 'Opus', m4a: 'M4A', mp3: 'MP3' };

const CONTAINER_NAME: Record<string, string> = { webm: 'WebM', m4a: 'M4A', mp4: 'M4A', mp3: 'MP3', opus: 'Opus', ogg: 'Ogg', flac: 'FLAC', wav: 'WAV' };

/** The name of a file extension for the "Original audio (WebM)" line; the extension in capitals when unknown. */
export function containerName(ext: string): string {
  return CONTAINER_NAME[ext.toLowerCase()] ?? ext.toUpperCase();
}

/** The Audio card's title when the sound is saved as MP3: the MP3's estimate with "~", or "—" when the length is unknown. */
export function mp3RowLabel(estBytes: number | null): string {
  return estBytes ? `Audio only · ${sizeLabel(estBytes, false)}` : 'Audio only · —';
}

/** The Languages row's value: the picked names, or "None". */
export function subtitleSummary(picked: readonly string[]): string {
  if (picked.length === 0) return 'None';
  return picked.map((l) => languageName(l) || l).join(', ');
}

/** The site's own subtitle tracks, then the ones it made automatically. */
export function splitSubtitles(all: readonly VideoSiteSubtitle[]): { own: VideoSiteSubtitle[]; auto: VideoSiteSubtitle[] } {
  return { own: all.filter((s) => !s.auto), auto: all.filter((s) => s.auto) };
}

/** `maglev://download-options?url=&holder=&since=` as the router path. The holder is the read the Quick card handed over, `since` when it began (epoch ms). */
export interface OptionsParams {
  url?: string;
  holder?: string;
  since?: string;
}

export const OPTIONS_COPY = {
  title: 'Download options',
  reading: 'Reading the video…',
  readAgain: 'Checking the video again…',
  readThis: 'Read this video',
  readThisBody: 'Maglev reads the page to find the sizes you can pick.',
  /** The site's address is on the card, so the one tap reads a link you have seen. */
  readThisFrom: (host: string) => `Read this video from ${host}`,
  pickLanguage: 'Pick a subtitle language, or turn Save subtitles off.',
  updated: 'Updated. Tap Download again.',
  video: 'Video',
  audio: 'Audio',
  youllGet: "You'll get",
  saves: 'Save as',
  sound: 'Sound',
  soundLanguage: 'Sound language',
  soundQuality: 'Sound quality',
  audioFormat: 'Format',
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
