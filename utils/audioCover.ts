import { File, Paths } from 'expo-file-system';

/** A thumbnail that hasn't arrived in this long is left out: the MP3 is then made without a cover. */
const COVER_WAIT_MS = 8000;

/**
 * Saves a video's thumbnail to a file in the app's own cache so the engine can embed it as an MP3's cover (it copies the
 * file when the download is added, so [dropCover] may run right after). Only https pictures are fetched. Resolves null
 * when there is no https picture. When the fetch fails or is slow the file is missing, which [coverPath] reports as no
 * cover: an MP3 without a cover is fine. Never throws.
 */
export async function fetchCover(thumbnail: string | null | undefined, id: string): Promise<File | null> {
  if (!thumbnail || !/^https:\/\//i.test(thumbnail)) return null;
  const target = new File(Paths.cache, `cover-${id.replace(/[^A-Za-z0-9_-]/g, '')}.img`);
  try {
    await Promise.race([
      File.downloadFileAsync(thumbnail, target, { idempotent: true }),
      new Promise<void>((resolve) => setTimeout(resolve, COVER_WAIT_MS)),
    ]);
  } catch {
    // No picture: [coverPath] sees the missing file.
  }
  return target;
}

/** The plain path the engine takes as `audioCoverPath`, or undefined when the picture didn't arrive. */
export function coverPath(file: File | null): string | undefined {
  try {
    if (!file || !file.exists) return undefined;
    return decodeURI(file.uri.replace(/^file:\/\//, ''));
  } catch {
    return undefined;
  }
}

/** Deletes a cover fetched by [fetchCover]. Never throws. */
export function dropCover(file: File | null): void {
  if (!file) return;
  try {
    if (file.exists) file.delete();
  } catch {
    // The system clears the cache folder when it needs the room.
  }
}
