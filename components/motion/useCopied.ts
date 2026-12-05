import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import { COPIED_MS } from '../../constants/touches';

/**
 * Copy buttons say "copied" with their own icon: it turns into a check for a moment, with no toast.
 * Screen readers get the same news as an announcement, since a changed icon is not read out.
 * Returns whether the check is showing, and the function to call once the text is on the clipboard.
 */
export function useCopied(): [boolean, (announcement: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const flash = useCallback((announcement: string) => {
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    AccessibilityInfo.announceForAccessibility(announcement);
  }, []);
  return [copied, flash];
}
