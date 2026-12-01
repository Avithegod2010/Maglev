import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DownloadSnapshot } from 'maglev-engine';
import { waitsForLink } from '../transfers/relink';
import type { RelinkTarget } from './FoundDownload';

interface HandOff {
  id: string;
  /** Update link paused this download: run it again when the hand-off ends without a new link. */
  resume: boolean;
  /** The tabs open when it started; the first new one is the tab the page opened in. */
  before: string[];
  tab: string | null;
}

/**
 * The browser's side of "Get a new link from the page" (`specs/link-downloads`). Each open of the browser says
 * whether it is a hand-off (`relink` is the download's id). It lives in this screen's memory only, so Android closing
 * Maglev ends it and the download stays as the engine has it.
 *
 * It ends when the link is used (`end(true)`), and without a link (`end(false)`) when the offer is cancelled, the
 * browser loses focus, the page's tab closes, or another open replaces it. Ending without a link puts back what
 * Update link paused: the download runs again, unless something else paused or moved it meanwhile. It also ends,
 * silently, as soon as the download no longer waits for a link (resumed, removed, finished).
 */
export function useRelinkHandOff(args: {
  open: string | undefined;
  relinkId: string | undefined;
  relinkResume: string | undefined;
  downloads: DownloadSnapshot[];
  tabIds: string[];
  focused: boolean;
  resumeDownload: (id: string) => unknown;
}): { target: RelinkTarget | null; end: (used: boolean) => void } {
  const { open, relinkId, relinkResume, downloads, tabIds, focused, resumeDownload } = args;
  const [handOff, setHandOff] = useState<HandOff | null>(null);
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;
  const tabIdsRef = useRef(tabIds);
  tabIdsRef.current = tabIds;
  const handOffRef = useRef(handOff);
  handOffRef.current = handOff;

  const end = useCallback(
    (used: boolean) => {
      const h = handOffRef.current;
      if (!h) return;
      handOffRef.current = null;
      setHandOff(null);
      if (used || !h.resume) return;
      const d = downloadsRef.current.find((x) => x.id === h.id);
      if (d && d.state === 'paused' && d.pausedBy === 'user') void resumeDownload(d.id);
    },
    [resumeDownload],
  );

  useEffect(() => {
    if (typeof open !== 'string') return;
    // A new open ends the hand-off before it, without a link.
    end(false);
    if (typeof relinkId === 'string' && relinkId) {
      const next = { id: relinkId, resume: relinkResume === '1', before: tabIdsRef.current, tab: null };
      handOffRef.current = next;
      setHandOff(next);
    }
    // Only a new open changes the hand-off; its params arrive with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Learn the page's tab (the page opens in a new one), then end when that tab closes.
  const tabKey = tabIds.join(' ');
  useEffect(() => {
    const h = handOffRef.current;
    if (!h) return;
    if (h.tab == null) {
      const tab = tabIds.find((t) => !h.before.includes(t)) ?? null;
      if (tab) setHandOff({ ...h, tab });
      return;
    }
    if (!tabIds.includes(h.tab)) end(false);
    // tabKey stands for tabIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabKey, handOff?.tab, end]);

  // Leaving the browser for another screen ends it.
  const wasFocused = useRef(focused);
  useEffect(() => {
    if (wasFocused.current && !focused) end(false);
    wasFocused.current = focused;
  }, [focused, end]);

  // So does the screen going away.
  useEffect(() => () => end(false), [end]);

  const download = handOff ? (downloads.find((d) => d.id === handOff.id) ?? null) : null;
  const waiting = waitsForLink(download);
  useEffect(() => {
    if (handOff && !waiting) {
      handOffRef.current = null;
      setHandOff(null);
    }
  }, [handOff, waiting]);

  const target = useMemo(() => (handOff && download && waiting ? { download, resume: handOff.resume } : null), [handOff, download, waiting]);
  return { target, end };
}
