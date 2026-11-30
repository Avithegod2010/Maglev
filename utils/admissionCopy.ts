// Caption under the Add torrent preview. Pure: no React.
// The budget is free space minus what the user's other downloads still need minus a 200 MB margin, so the
// caption says so when other downloads are pending; otherwise "Free on device" and "Leaves" would not add up.
import { formatBytes } from '../constants/format.ts';
import { ADMISSION_RESERVE_BYTES, type AdmissionOutcome } from './admission.ts';

const MB = 1024 * 1024;
const SPARE = `${ADMISSION_RESERVE_BYTES / MB} MB`;

/**
 * How much the user must free for a DoesntFit selection to be let in: need minus budget, rounded up to a whole MB
 * so freeing the amount shown is always enough. The same rule is in the share card (QuickShareAdd.lowSpace).
 */
export function shortfallBytes(out: AdmissionOutcome): number {
  return Math.ceil(Math.max(1, out.need - out.budget) / MB) * MB;
}

/**
 * What to do when a selection doesn't fit, in one line. It names one number, the space to free, and not a "free"
 * figure: Maglev keeps part of the phone's free space for the phone, so any "free" number here would disagree with
 * the one in Android's Settings. With other downloads pending, it says they hold the rest.
 */
export function freeUpLine(out: AdmissionOutcome, pendingNeed: number): string {
  const line = `Free up ${formatBytes(shortfallBytes(out))} to download this.`;
  return pendingNeed > 0 ? `${line} Your other downloads are using the rest.` : line;
}

/** The caption for a Tight or DoesntFit outcome, or null when the selection fits comfortably. */
export function admissionCaption(out: AdmissionOutcome, pendingNeed: number): string | null {
  const others = pendingNeed > 0;
  if (out.result === 'DoesntFit') return freeUpLine(out, pendingNeed);
  if (out.result === 'Tight') {
    return others
      ? `Leaves ${formatBytes(out.leftAfter)} free after your other downloads finish (${formatBytes(pendingNeed)} still to come, ${SPARE} kept spare)`
      : `Leaves ${formatBytes(out.leftAfter)} free (${SPARE} kept spare)`;
  }
  return null;
}

/** The body of the "Not enough space" banner on the link sheets: the space to free, and why when other downloads hold it. */
export function noSpaceBody(out: AdmissionOutcome, pendingNeed: number): string {
  return freeUpLine(out, pendingNeed);
}
