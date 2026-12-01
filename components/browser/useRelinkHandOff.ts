import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DownloadSnapshot } from 'maglev-engine';
import { waitsForLink } from '../transfers/relink';
import type { RelinkTarget } from './FoundDownload';

/**
 * The browser's side of "Get a new link from the page" (`specs/link-downloads`). Each open of the browser says
 * whether it is a hand-off (`relink` is the download's id). It is kept in this screen's memory only: Android closing
 * Maglev ends it, and the download stays paused with its progress. It also ends once the link is used or the old one
 * kept, and as soon as the download no longer waits for a link (resumed, removed, finished).
 */
export function useRelinkHandOff(
  open: string | undefined,
  relinkId: string | undefined,
  relinkResume: string | undefined,
  downloads: DownloadSnapshot[],
): { target: RelinkTarget | null; end: () => void } {
  const [handOff, setHandOff] = useState<{ id: string; resume: boolean } | null>(null);

  useEffect(() => {
    if (typeof open !== 'string') return;
    setHandOff(typeof relinkId === 'string' && relinkId ? { id: relinkId, resume: relinkResume === '1' } : null);
    // Only a new open changes the hand-off; its params arrive with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const download = handOff ? (downloads.find((d) => d.id === handOff.id) ?? null) : null;
  const waiting = waitsForLink(download);

  useEffect(() => {
    if (handOff && !waiting) setHandOff(null);
  }, [handOff, waiting]);

  const end = useCallback(() => setHandOff(null), []);
  const target = useMemo(() => (handOff && download && waiting ? { download, resume: handOff.resume } : null), [handOff, download, waiting]);
  return { target, end };
}
