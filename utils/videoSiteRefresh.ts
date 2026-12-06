// Video sites: retry a refused download with fresh links. Pure helpers; the hook
// in components/transfers/useVideoSiteRefresh.ts does the work. Plain node can import this file.
import type { DownloadSnapshot } from 'maglev-engine';
import { audioOptionFor, audioSaveOf, type AudioCodec, type AudioFormatPref, type AudioSource } from './audioLadder.ts';
import { isVideoSiteUrl, photoAtPage, type VideoSiteInfo, type VideoSiteOption, type VideoSitePhoto } from './videoSites.ts';

/** One automatic try per download per hour. */
export const REFRESH_COOLDOWN_MS = 60 * 60 * 1000;

/**
 * What quality a download was saved at, from its name ("Title 1080p.mp4", "Title 2160p HDR.mp4"). An audio file ends in .m4a, or has no
 * height in its name. A video option without a known height (Instagram) is not audio, so only .m4a counts as audio.
 */
export function qualityOfName(name: string): { height: number | null; audioOnly: boolean; hdr: boolean } {
  const n = (name ?? '').trim();
  const stem = n.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/ \(\d+\)$/, '');
  const m = /(?:^|\s)(\d{3,4})p( HDR)?$/.exec(stem);
  // A .webm is the site's own sound kept as it is (Original) only when the name has no height: a picture file saved as
  // "Title 720p.webm" is a video, and must be matched by its height, not handed a sound file.
  const audioOnly = /\.(m4a|aac|mp3|opus|ogg|flac|wav)$/i.test(n) || (/\.webm$/i.test(n) && !m);
  return { height: !audioOnly && m ? Number(m[1]) : null, audioOnly, hdr: !audioOnly && !!m?.[2] };
}

/** What the saved extension says about the sound: the codec it came from (null for MP3, which any source makes) and the format that writes it. */
const EXT_SOUND: Record<string, { codec: AudioCodec | null; format: AudioFormatPref }> = {
  opus: { codec: 'opus', format: 'opus' },
  webm: { codec: 'opus', format: 'original' },
  ogg: { codec: 'opus', format: 'original' },
  flac: { codec: 'flac', format: 'original' },
  wav: { codec: 'wav', format: 'original' },
  m4a: { codec: 'aac', format: 'm4a' },
  aac: { codec: 'aac', format: 'm4a' },
  mp3: { codec: null, format: 'mp3' },
};

/** The sound source a saved audio name came from: the codec its extension fits, the one of the same size when `bytes` is given, else the highest bitrate. */
function sourceOfName(sources: readonly AudioSource[], codec: AudioCodec | null, bytes: number | null | undefined): AudioSource | null {
  const pool = codec ? sources.filter((s) => s.codec === codec) : [...sources];
  const byRate = [...pool].sort((a, b) => (b.kbps ?? -1) - (a.kbps ?? -1));
  return (bytes ? byRate.find((s) => s.estBytes === bytes) : undefined) ?? byRate[0] ?? null;
}

/**
 * The option with the same height (or the audio-only one) as the saved name, or null. A sound saved from the sound
 * ladder (.opus, .webm, .flac, a plain .m4a or .mp3 of a read that has sources) takes the source whose codec fits the
 * extension, preferring the one of `bytes` when the caller knows the download's size. `stream` (whether the download
 * was saved from a playlist) matters for an MP3 on a site that offers both a plain file and a playlist: only an
 * explicit `false` takes the plain file, otherwise the playlist row an older build saved from is kept.
 */
export function pickSameOption(info: VideoSiteInfo, name: string, bytes?: number | null, stream?: boolean): VideoSiteOption | null {
  const q = qualityOfName(name);
  if (q.audioOnly) {
    const kind = EXT_SOUND[/\.([A-Za-z0-9]+)$/.exec((name ?? '').trim())?.[1].toLowerCase() ?? ''];
    const legacy = info.options.find((o) => o.ext === 'm4a' && o.height === null) ?? null;
    const keepPlaylist = kind?.format === 'mp3' && stream !== false && Boolean(legacy?.stream);
    const source = kind && !keepPlaylist && info.audioSources?.length ? sourceOfName(info.audioSources, kind.codec, bytes) : null;
    if (kind && source) return audioOptionFor(info, source, audioSaveOf(source, kind.format, 'variable'), 'Audio only');
    return legacy;
  }
  // An HDR download is refreshed to its HDR row only: a silent drop to SDR would save a different file under the same name.
  if (q.height !== null) return info.options.find((o) => o.height === q.height && (o.hdr === true) === q.hdr && o.ext !== 'm4a') ?? null;
  // No height in the name (Instagram): the one video without a height, if the page has exactly one.
  const plain = info.options.filter((o) => o.height === null && o.ext !== 'm4a');
  return plain.length === 1 ? plain[0] : null;
}

/** True for a download saved as a photo (a post's photo on Photo): its name ends in a picture type. */
export function isPhotoName(name: string): boolean {
  return /\.(jpe?g|png|webp|heic|heif|avif)$/i.test((name ?? '').trim());
}

/**
 * The same photo in a fresh read: the one at the place its page link names (`img_index`, else the first). Never by
 * size: a carousel's photos often share one size, and a fresh read gives the same place the same photo.
 */
export function pickSamePhoto(info: Pick<VideoSiteInfo, 'photos'>, pageUrl: string): VideoSitePhoto | null {
  return photoAtPage(info, pageUrl);
}

/**
 * True when the page can be read again for this download: it was started from a video-site read (`fromRead`, saved by
 * the engine), or its page is on a listed video site. A download the browser found on an unlisted site has a page too,
 * but reading that page could pick another video, so it is not refreshed. Downloads from before the mark was saved
 * have none and keep the listed-host rule.
 */
export function canReadPageAgain(d: Pick<DownloadSnapshot, 'pageUrl' | 'fromRead'>): boolean {
  if (!d.pageUrl) return false;
  return d.fromRead === true || isVideoSiteUrl(d.pageUrl);
}

/** Ids of unlisted-site downloads whose refresh has already failed this session; they say "Paste new link" from then on. */
const gaveUp = new Set<string>();

/** Remembers that reading the page again did not give a usable link (marked downloads on an unlisted site only). */
export function noteRefreshFailed(d: Pick<DownloadSnapshot, 'id' | 'pageUrl'>): void {
  if (d.pageUrl && !isVideoSiteUrl(d.pageUrl)) gaveUp.add(d.id);
}

/** The refresh worked, so the next expiry may try again. */
export function noteRefreshWorked(id: string): void {
  gaveUp.delete(id);
}

/** True for a `needs_link` download we can read again, whose link was refused or expired, with no try in the last hour. */
export function shouldRefresh(d: DownloadSnapshot, lastTryMs: number | undefined, nowMs: number): boolean {
  if (d.state !== 'needs_link') return false;
  const code = d.error?.code;
  if (code !== 'LINK_REFUSED' && code !== 'LINK_EXPIRED') return false;
  if (!canReadPageAgain(d)) return false;
  return lastTryMs === undefined || nowMs - lastTryMs >= REFRESH_COOLDOWN_MS;
}

/** True when the card and sheet should offer "Get a fresh link" instead of "Paste new link". */
export function offersFreshLink(d: DownloadSnapshot): boolean {
  // An unlisted site that already gave no link has nothing more to offer than a pasted one.
  if (gaveUp.has(d.id)) return false;
  return shouldRefresh(d, undefined, 0);
}
