/** Whether the one-time "Turn on Boost?" sheet has been answered. Once per install, so it is not part of a backup. */
import { kvGet, kvSet } from './kv.ts';

export const BOOST_INTRO_KEY = 'maglev.boost.introSeen.v1';

let seen: boolean | null = null;

export function getBoostIntroSeen(): boolean {
  if (seen !== null) return seen;
  try {
    seen = kvGet(BOOST_INTRO_KEY) === '1';
  } catch {
    seen = false;
  }
  return seen;
}

export function markBoostIntroSeen(): void {
  seen = true;
  try {
    kvSet(BOOST_INTRO_KEY, '1');
  } catch {
    // Kept in memory for this session.
  }
}
