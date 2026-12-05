/** What kind of thing a finished download is, from one table, so a new row and an old backfilled row always agree. */

export type StatsMedia = 'video' | 'audio' | 'photo' | 'file';

const VIDEO = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'ts']);
const AUDIO = new Set(['mp3', 'm4a', 'opus', 'ogg', 'flac', 'wav', 'aac']);
const PHOTO = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic']);
const AUDIO_FORMATS = new Set(['mp3', 'opus', 'm4a', 'original']);
const PHOTO_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif']);

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  const ext = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : '';
}

/** A tagged format wins (an audio format is audio, a video height is video); otherwise the file extension decides. */
export function mediaOf(name: string, format: string | null | undefined): StatsMedia {
  if (format && AUDIO_FORMATS.has(format)) return 'audio';
  if (format && /^\d{3,4}p$/.test(format)) return 'video';
  const ext = extOf(name);
  if (VIDEO.has(ext)) return 'video';
  if (AUDIO.has(ext)) return 'audio';
  if (PHOTO.has(ext)) return 'photo';
  return 'file';
}

/** The photo format from the extension (`jpg` is `jpeg`), or null when it is not a photo format the cards know. */
export function photoFormatOf(name: string): string | null {
  const ext = extOf(name);
  const f = ext === 'jpg' ? 'jpeg' : ext;
  return PHOTO_FORMATS.has(f) ? f : null;
}
