import { useCallback, useEffect, useRef, useState } from 'react';
import { maglevEngine } from 'maglev-engine';

/**
 * State of a download's "Show in notifications" switch. The engine keeps the truth (the big-download rule can turn it
 * on by itself), so the menu reads it each time it opens. The switch flips at once and the engine is told.
 */
export function useFollowToggle(key: string | null, open: boolean): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);
  // A tap made while the opening read was still on its way wins: that older answer must not flip the switch back.
  const tapped = useRef(false);
  useEffect(() => {
    if (!open || !key) return;
    let live = true;
    tapped.current = false;
    void maglevEngine.getFollowed().then((keys) => {
      if (live && !tapped.current) setOn(keys.includes(key));
    });
    return () => {
      live = false;
    };
  }, [open, key]);
  const change = useCallback(
    (next: boolean) => {
      if (!key) return;
      tapped.current = true;
      setOn(next);
      void maglevEngine.setFollowed(key, next);
    },
    [key],
  );
  return [on, change];
}
