/**
 * Milestone rules, as one pure helper. The store runs it inside the finish write, once after a start and once after a restore,
 * and stamps whatever the data now reaches. A milestone is stamped once and its date never moves. The longest streak is not a
 * milestone here: it is worked out from the daily rows.
 */
import { dayNumber, localParts } from './time.ts';

/** In the order Records shows them. */
export const MILESTONE_KEYS = ['gb100', 'dl1000', 'first4k', 'firstDebrid', 'night50', 'tb1', 'dl5000'] as const;
export type MilestoneKey = (typeof MILESTONE_KEYS)[number];

const GB = 1024 ** 3;
/** Sizes use binary units, like every size in the app, so "1 TB" is 1,024 GB. */
export const MILESTONE_BYTES = { gb100: 100 * GB, tb1: 1024 * GB } as const;
export const MILESTONE_COUNTS = { dl1000: 1000, dl5000: 5000 } as const;
export const NIGHT_TARGET = 50;
/** First hour (0 to 4, local) counts as "after midnight". */
const NIGHT_LAST_HOUR = 4;

export interface MilestoneInput {
  /** Every daily row, any order. */
  daily: readonly { day: string; downloaded: number; finished: number }[];
  /** Detail rows that carry a format or came by debrid. */
  rows: readonly { finishedAt: number; format: string | null; via: string | null }[];
  /** Finish time (unix seconds) of every detail row, for the night count. */
  finishes: readonly number[];
  /** Parts of folded months: only the `format`, `via` and `wkhr` dims are read. */
  parts: readonly { dim: string; key: string; count: number }[];
}

export const isMilestoneKey = (k: string): k is MilestoneKey => (MILESTONE_KEYS as readonly string[]).includes(k);

/** The pixel height of a format like `2160p`, or 0 when it is not a video height. */
const heightOf = (format: string | null): number => {
  const m = /^(\d{3,4})p$/.exec(format ?? '');
  return m ? Number(m[1]) : 0;
};

/** Noon of a local day as unix seconds, so the date reads right in any zone. */
function dayStamp(day: string, tz?: number): number {
  const off = typeof tz === 'number' ? tz : -new Date(dayNumber(day) * 86_400_000 + 43_200_000).getTimezoneOffset();
  return dayNumber(day) * 86_400 + 43_200 - off * 60;
}

/** Running totals: the first day the running sum of `pick` reaches `target`, or null. */
function reachedOn(daily: MilestoneInput['daily'], pick: (d: MilestoneInput['daily'][number]) => number, target: number): string | null {
  let sum = 0;
  for (const d of [...daily].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    sum += pick(d);
    if (sum >= target) return d.day;
  }
  return null;
}

/**
 * The milestones the data reaches that are not stamped yet, each with the time it was reached: the day of the running sum
 * (`gb100`, `dl1000`, `tb1`, `dl5000`), the row's own finish (`first4k`, `firstDebrid`, `night50`), or `nowSec` when only a
 * folded month shows it. `tz` is minutes east of UTC.
 */
export function checkMilestones(input: MilestoneInput, stamped: ReadonlySet<string>, nowSec: number, tz?: number): { key: MilestoneKey; at: number }[] {
  const out: { key: MilestoneKey; at: number }[] = [];
  const hit = (key: MilestoneKey, at: number | null) => {
    if (at !== null && !stamped.has(key)) out.push({ key, at });
  };
  const fromDay = (key: MilestoneKey, pick: (d: MilestoneInput['daily'][number]) => number, target: number) => {
    if (stamped.has(key)) return;
    const day = reachedOn(input.daily, pick, target);
    hit(key, day === null ? null : dayStamp(day, tz));
  };
  fromDay('gb100', (d) => d.downloaded, MILESTONE_BYTES.gb100);
  fromDay('dl1000', (d) => d.finished, MILESTONE_COUNTS.dl1000);
  fromDay('tb1', (d) => d.downloaded, MILESTONE_BYTES.tb1);
  fromDay('dl5000', (d) => d.finished, MILESTONE_COUNTS.dl5000);

  if (!stamped.has('first4k')) {
    const rows = input.rows.filter((r) => heightOf(r.format) >= 2160).map((r) => r.finishedAt);
    if (rows.length > 0) hit('first4k', Math.min(...rows));
    else if (input.parts.some((p) => p.dim === 'format' && heightOf(p.key) >= 2160 && p.count > 0)) hit('first4k', nowSec);
  }
  if (!stamped.has('firstDebrid')) {
    const rows = input.rows.filter((r) => r.via === 'debrid').map((r) => r.finishedAt);
    if (rows.length > 0) hit('firstDebrid', Math.min(...rows));
    else if (input.parts.some((p) => p.dim === 'via' && p.key === 'debrid' && p.count > 0)) hit('firstDebrid', nowSec);
  }
  if (!stamped.has('night50')) {
    const base = input.parts.filter((p) => p.dim === 'wkhr' && Number(p.key) % 24 <= NIGHT_LAST_HOUR).reduce((s, p) => s + p.count, 0);
    if (base >= NIGHT_TARGET) hit('night50', nowSec);
    else {
      let n = base;
      for (const at of [...input.finishes].sort((a, b) => a - b)) {
        if (localParts(at * 1000, tz).hour > NIGHT_LAST_HOUR) continue;
        if (++n >= NIGHT_TARGET) {
          hit('night50', at);
          break;
        }
      }
    }
  }
  return out;
}
