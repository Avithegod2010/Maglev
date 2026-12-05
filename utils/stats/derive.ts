/**
 * The extra facts a finished row carries. The recorder calls this once per finish. Until the capture unit fills it in, every
 * field reads unknown, so the recorder never needs to change again.
 */
import type { Origin } from './source.ts';
import type { StatsItem } from './recorder.ts';

export interface DerivedStats {
  via: string | null;
  host: string | null;
  format: string | null;
  durationSecs: number | null;
  batch: string | null;
  boostMobileBytes: number;
  noSite: 0 | 1;
}

export function deriveStats(_item: StatsItem, _origin: Origin): DerivedStats {
  return { via: null, host: null, format: null, durationSecs: null, batch: null, boostMobileBytes: 0, noSite: 0 };
}
