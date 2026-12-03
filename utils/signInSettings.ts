import { signInCopy } from '../constants/copy.ts';
import type { SignInStatusWord } from '../modules/maglev-engine/src/MaglevEngine.types.ts';

/** Shown when a Settings call to the engine fails and there is no code worth turning into words. */
export const SIGN_IN_SETTINGS_FAILED = "That didn't work. Try again.";

/** The caption of Video sites' "Sites that use your account" row: "None yet", "youtube.com" or "youtube.com and 2 more". */
export function signInRowCaption(sites: readonly string[]): string {
  if (sites.length === 0) return signInCopy.settingsRowNone;
  if (sites.length === 1) return sites[0];
  return signInCopy.settingsRowMore(sites[0], sites.length - 1);
}

/** Up to three sites joined with commas and "and", then "and {n} more": "vimeo.com and nebula.tv", "a, b, c and 2 more". */
export function coveredList(sites: readonly string[]): string {
  if (sites.length <= 2) return sites.join(' and ');
  if (sites.length === 3) return `${sites[0]}, ${sites[1]} and ${sites[2]}`;
  return `${sites.slice(0, 3).join(', ')} and ${sites.length - 3} more`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The short date the cookies-file row shows: `2 Dec`. */
export function shortDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The line under the cookies-file button for an import the engine refused, by its code; never the engine's own text. */
export function importErrorLine(code: string | undefined): string {
  const lines = signInCopy.importErrors as Record<string, string>;
  return (code && lines[code]) || signInCopy.importErrors.COOKIES_FILE_UNREADABLE;
}

/** A site row is a warning when the status says the account can't be used yet. */
export function isSignInWarning(word: SignInStatusWord): boolean {
  return word === 'notSignedIn' || word === 'notSignedInYet' || word === 'private';
}
