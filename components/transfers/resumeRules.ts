/**
 * What Resume does for a torrent that a file health tag holds. Pure, so
 * scripts/test-resume-held.js can check it.
 *
 * A torrent held by `files_changed` needs Recheck (on its page), and one held by `files_missing` or `files_foreign`
 * needs a choice there (Needs your choice), not Resume. Resume is not offered for it, "Resume all" and bulk Resume
 * skip it, and a Resume that reaches the engine anyway explains itself.
 */
import { notices } from '../../constants/copy.ts';
import { isHeldByFiles, needsChoice } from './model.ts';

/** The toast action that goes to the torrent's page, where the Recheck banner or the folder choice is. */
export const OPEN_TORRENT_LABEL = 'Open';

export interface ResumeNotice {
  message: string;
  /** The toast carries an "Open" action that goes to the torrent's page. */
  openTorrent: boolean;
}

/**
 * The toast for a resume that failed. A file-health hold shows the engine's own message ("Files were changed after
 * downloading. Recheck them first.") with Open. Any other failure keeps the generic text.
 */
export function resumeFailureNotice(
  res: { code?: string; debugMessage?: string },
  torrent: { pausedBy?: string | null; health?: string | null } | undefined,
  label: string,
): ResumeNotice {
  // FILES_MISSING always leads to the page: the engine tags the torrent in the same call, so the row may not show
  // the tag yet when the toast appears.
  if (res.code === 'FILES_MISSING' && res.debugMessage) return { message: res.debugMessage, openTorrent: true };
  if (res.code === 'UNSUPPORTED' && torrent && isHeldByFiles(torrent) && res.debugMessage) return { message: res.debugMessage, openTorrent: true };
  return { message: notices.engine.resumeFailed(label), openTorrent: false };
}

/**
 * True when a resume failed because the torrent's files are gone or belong to an earlier install: the failures that
 * Needs your choice answers. Only these invite the choice dialog on the torrent's page; any other failure (a network
 * error, a full disk) must not open it, even if a file scan finds a problem a moment later.
 */
export function resumeFailedOnFiles(
  res: { ok?: boolean; code?: string },
  torrent: { pausedBy?: string | null; health?: string | null } | undefined,
): boolean {
  if (res.ok) return false;
  if (res.code === 'FILES_MISSING') return true;
  return res.code === 'UNSUPPORTED' && !!torrent && needsChoice(torrent);
}

/** The torrents "Resume all" and bulk Resume act on: paused by the user (or by nothing), and not held by a file health tag. */
export function resumableIds<T extends { id: string; state: string; pausedBy?: string | null; health?: string | null }>(
  torrents: readonly T[],
  skip: (id: string) => boolean = () => false,
): string[] {
  return torrents
    .filter((t) => t.state === 'PAUSED' && (!t.pausedBy || t.pausedBy === 'user') && !isHeldByFiles(t) && !skip(t.id))
    .map((t) => t.id);
}
