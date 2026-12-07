import type { DebridJob, DownloadSnapshot, TorrentTelemetry } from 'maglev-engine';
import type { SortKey, TransferSort } from '../../utils/prefs/transfers';
import { formatBytes, formatCompactAmount, formatSpeed } from '../../constants/format.ts';
import { resolvingLine } from '../detail/fileHealthMachine.ts';
import { reasonFor, wifiOverrideAllowed, type BlockContext } from '../../utils/blocks/reasons.ts';
import { downloadProgress } from '../../utils/downloadCopy.ts';
import { doneLead } from '../../utils/stats/format.ts';
import { existingFilesCopy, sortByTypeCopy } from '../../constants/copy.ts';
import { QUIET_MS } from './flowClock.ts';
import { actionsFor } from '../detail/errorActions.ts';
import { ERROR_ACTION_KIND, debridActionLabel, debridDetailCopy, debridErrorCopy, debridRowCopy, type DebridRowActionKind } from '../../utils/debridCopy.ts';

export type TransferFilter = 'all' | 'downloading' | 'seeding' | 'paused' | 'done' | 'errors';

export const FILTERS: readonly { id: TransferFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'downloading', label: 'Downloading' },
  { id: 'seeding', label: 'Seeding' },
  { id: 'paused', label: 'Paused' },
  { id: 'done', label: 'Done' },
  { id: 'errors', label: 'Errors' },
];

export const SORT_LABELS: Record<SortKey, string> = {
  name: 'Name',
  progress: 'Progress',
  downSpeed: 'Download speed',
  upSpeed: 'Upload speed',
  eta: 'ETA',
  size: 'Size',
  added: 'Date added',
  recent: 'Newest first',
  ratio: 'Ratio',
};

/** Done means the files are all here: completed, seeding, finished seeding (`seed_limit`) or seeding that waits for Wi-Fi (`seed_metered`). */
export function matchesFilter(t: TorrentTelemetry, f: TransferFilter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'downloading':
      return t.state === 'DOWNLOADING' || t.state === 'QUEUED' || t.state === 'INITIALIZING' || t.state === 'CHECKING';
    case 'seeding':
      return t.state === 'SEEDING';
    case 'paused':
      return t.state === 'PAUSED' && t.pausedBy !== 'seed_limit' && t.pausedBy !== 'seed_metered';
    case 'done':
      return t.state === 'COMPLETED' || t.state === 'SEEDING' || (t.state === 'PAUSED' && (t.pausedBy === 'seed_limit' || t.pausedBy === 'seed_metered'));
    case 'errors':
      return t.state === 'ERROR';
  }
}

/** Link downloads in the matching state. There is no "seeding" for a link, and a link that needs a new link is an error. */
export function downloadMatchesFilter(d: DownloadSnapshot, f: TransferFilter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'downloading':
      return d.state === 'resolving' || d.state === 'queued' || d.state === 'downloading' || d.state === 'verifying';
    case 'seeding':
      return false;
    case 'paused':
      return d.state === 'paused';
    case 'done':
      return d.state === 'finished';
    case 'errors':
      return d.state === 'error' || d.state === 'needs_link';
  }
}

/** Counts torrents, link downloads and debrid jobs together, with the same rule as the list. */
export function countByFilter(
  list: readonly TorrentTelemetry[],
  downloads: readonly DownloadSnapshot[] = [],
  debrid: readonly DebridRow[] = [],
): Record<TransferFilter, number> {
  const out: Record<TransferFilter, number> = { all: list.length + downloads.length + debrid.length, downloading: 0, seeding: 0, paused: 0, done: 0, errors: 0 };
  for (const r of debrid) out[debridFilterOf(r)] += 1;
  for (const t of list) {
    for (const f of FILTERS) if (f.id !== 'all' && matchesFilter(t, f.id)) out[f.id] += 1;
  }
  for (const d of downloads) {
    for (const f of FILTERS) if (f.id !== 'all' && downloadMatchesFilter(d, f.id)) out[f.id] += 1;
  }
  return out;
}

function value(t: TorrentTelemetry, key: SortKey): number {
  switch (key) {
    case 'progress':
      return t.progressPercent;
    case 'downSpeed':
      return t.downloadSpeedBytes;
    case 'upSpeed':
      return t.uploadSpeedBytes;
    case 'eta':
      // Unknown ETA sorts last in ascending order.
      return t.etaSeconds > 0 && Number.isFinite(t.etaSeconds) ? t.etaSeconds : Number.MAX_SAFE_INTEGER;
    case 'size':
      return t.totalSizeBytes;
    case 'added':
      return t.addedAt ?? 0;
    case 'ratio':
      return t.ratio;
    default:
      return 0;
  }
}

/**
 * When an item last became new to the user: the time it finished, or the time it was added while it is still
 * running. Null when neither is known, so such items sort last in either direction instead of looking
 * oldest (ascending) or newest (descending).
 */
function recentTime(finishedAt: number | undefined, addedAt: number | undefined): number | null {
  if (finishedAt && finishedAt > 0) return finishedAt;
  return addedAt && addedAt > 0 ? addedAt : null;
}

/** Orders two optional times so an unknown one is last. Returns null when both are known and the caller compares them. */
function unknownLast(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return null;
}

/** Tie-break for every sort: the more recent item first, an unknown time last. */
function newestFirst(ta: number | null, tb: number | null): number {
  return unknownLast(ta, tb) ?? (tb as number) - (ta as number);
}

export function sortTorrents<T extends TorrentTelemetry>(list: readonly T[], sort: TransferSort): T[] {
  const mul = sort.dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    if (sort.key === 'recent') {
      const ta = recentTime(a.finishedAt, a.addedAt);
      const tb = recentTime(b.finishedAt, b.addedAt);
      const cmp = unknownLast(ta, tb) ?? ((ta as number) - (tb as number)) * mul;
      return cmp !== 0 ? cmp : (b.addedAt ?? 0) - (a.addedAt ?? 0) || a.id.localeCompare(b.id);
    }
    const cmp =
      sort.key === 'name'
        ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
        : value(a, sort.key) - value(b, sort.key);
    if (cmp !== 0) return cmp * mul;
    return newestFirst(recentTime(a.finishedAt, a.addedAt), recentTime(b.finishedAt, b.addedAt)) || a.id.localeCompare(b.id);
  });
}

/** Lowercase info-hash of a magnet link, or null. */
export function magnetHash(magnet: string): string | null {
  const m = /xt=urn(?:%3A|:)btih(?:%3A|:)([a-zA-Z0-9]+)/i.exec(magnet);
  return m ? m[1].toLowerCase() : null;
}

// ---- Card status line (TransferCard) ----

export type StatusTone = 'muted' | 'accent' | 'danger' | 'download';
export type StatusSlot = 'speed' | 'upload' | 'size' | 'amount';

/**
 * One status line. Left: one phrase for what is happening ("12 min left", "Downloading",
 * "Paused", "Checking files") and, last, the percent while the file is not done. Never an amount, never a trailing "…".
 * Right: exactly one value, in order: speed while data flows, else the amount ("320 MB of 2.1 GB"), else the size, else "—".
 */
export interface TorrentStatus {
  /** Whole status for screen readers, with the amount the card may not show. */
  text: string;
  /** Left phrase. Ellipsizes when long. */
  lead: string;
  /** Percent shown after the phrase ("15%"). Its own non-shrinking text, so it stays visible. Absent when done or unknown. */
  pct?: string;
  /** Right side, a number in a fixed-width slot (speed, amount or size). */
  value?: string;
  /** While data flows: the amount ("320 MB of 2.1 GB"), drawn in the normal telemetry colour before the speed in `value`. */
  amount?: string;
  slot?: StatusSlot;
  tone: StatusTone;
  /** A debrid row: the status line starts with a cloud. */
  cloud?: boolean;
}

type StatusRow = Pick<
  TorrentTelemetry,
  | 'state' | 'pausedBy' | 'error' | 'downloadSpeedBytes' | 'uploadSpeedBytes' | 'downloadedBytes' | 'totalSizeBytes'
  | 'includedBytes' | 'progressPercent' | 'etaSeconds' | 'moveProgress' | 'resolvingSecs' | 'peersTotal'
> & Partial<Pick<TorrentTelemetry, 'activeSecs' | 'finishedAt' | 'finished' | 'health' | 'sortFallback' | 'peersConnected' | 'readyFiles'>> & { lastKnown?: boolean };

/** What the torrent is working toward: the files the user kept, or everything when none were deselected. */
function targetBytes(t: Pick<TorrentTelemetry, 'includedBytes' | 'totalSizeBytes'>): number {
  return t.includedBytes && t.includedBytes > 0 ? t.includedBytes : t.totalSizeBytes;
}

/** 0 to 100 against the files the user kept. Falls back to the engine's number when no size is known. */
export function torrentProgressPercent(t: Pick<TorrentTelemetry, 'includedBytes' | 'totalSizeBytes' | 'downloadedBytes' | 'progressPercent'>): number {
  const target = targetBytes(t);
  if (target > 0) return Math.min(100, Math.max(0, (t.downloadedBytes / target) * 100));
  return Math.min(100, Math.max(0, t.progressPercent || 0));
}

/** Every byte of the target is here. The engine's `finished` flag counts too. */
function isFinished(t: Pick<TorrentTelemetry, 'includedBytes' | 'totalSizeBytes' | 'downloadedBytes'> & { finished?: boolean }): boolean {
  const target = targetBytes(t);
  return t.finished === true || (target > 0 && t.downloadedBytes >= target);
}

/**
 * Whole percent, or null when the size is unknown. An unfinished torrent never rounds up to 100 (cap 99);
 * one the engine says is finished is 100, and the card shows no percent for it.
 */
function wholePercent(t: Pick<TorrentTelemetry, 'includedBytes' | 'totalSizeBytes' | 'downloadedBytes' | 'progressPercent'> & { finished?: boolean }): number | null {
  if (!(targetBytes(t) > 0)) return null;
  // Only the engine's own finished flag says 100. Full bytes alone can be the last second before it flips.
  if (t.finished === true) return 100;
  return Math.min(99, Math.round(torrentProgressPercent(t)));
}

/** The card line for a hold: the table's short line, or plain "Paused". */
function pausedReason(pausedBy: string | null | undefined, ctx: BlockContext): string {
  return reasonFor(pausedBy, ctx)?.short ?? 'Paused';
}

/** Percent once something has downloaded and the size is known. */
function startedPct(t: StatusRow): number | null {
  return t.downloadedBytes > 0 ? wholePercent(t) : null;
}

/** Presentation choices the card makes: the speed hold (see speedHold.ts) and a large font. */
export interface StatusOpts {
  /** Data flowed within the last few seconds: keep the speed slot even at 0. */
  speedHold?: boolean;
  /** The amount shortens to what is downloaded. A function gets the full amount's length, for a narrow card. */
  shortAmount?: boolean | ((fullChars: number) => boolean);
  /** How long the current run of 0 speed has lasted (ms), from the flow clock. */
  quietMs?: number;
  /** Visible root download folder leaf name for sort-fallback row copy. */
  rootName?: string;
}

/**
 * Right side when no data flows: the amount once something has downloaded, else the size, else "—".
 * An unknown total shows only what is downloaded. `full` is the longer amount when `short` cut it.
 */
function amountOrSize(t: StatusRow, shortOpt: StatusOpts['shortAmount'] = false, extraChars = 0, compact = false): { value: string; slot: StatusSlot; full?: string } {
  const target = targetBytes(t);
  if (t.downloadedBytes > 0 && target > 0) {
    const full = `${formatBytes(t.downloadedBytes)} of ${formatBytes(target)}`;
    // `extraChars` is what sits beside the amount on the right (" · 2.1 MB/s"), so the narrow-card test sees the whole text.
    const short = typeof shortOpt === 'function' ? shortOpt(full.length + extraChars) : shortOpt;
    if (!short) return { value: full, slot: 'amount' };
    // While data flows, "134/587 MB" first; the amount alone only when that does not fit either.
    if (compact) {
      const text = formatCompactAmount(t.downloadedBytes, target);
      if (typeof shortOpt === 'function' && !shortOpt(text.length + extraChars)) return { value: text, slot: 'amount', full };
    }
    return { value: formatBytes(t.downloadedBytes), slot: 'amount', full };
  }
  if (t.downloadedBytes > 0) return { value: formatBytes(t.downloadedBytes), slot: 'amount' };
  return { value: t.totalSizeBytes > 0 ? formatBytes(t.totalSizeBytes) : '—', slot: 'size' };
}

function line(lead: string, tone: StatusTone, pct: number | null, value?: string, slot?: StatusSlot, extra?: string | null, amount?: string, spokenAmount?: string): TorrentStatus {
  const left = pct == null ? lead : `${lead} · ${pct}%`;
  const head = [left, amount ? spokenAmount ?? amount : null, value].filter(Boolean).join(' · ');
  return { text: extra ? `${head}. ${extra}` : head, lead, pct: pct == null ? undefined : `${pct}%`, value, amount, slot, tone };
}

const CONNECTING_TEXT = 'Connecting to peers';
const WAITING_TEXT = 'Waiting for peers';

/**
 * The connecting line. "Found" counts every address ever heard of, most of which may never answer, so the line says how
 * many of them were reached. Once some are connected and still nothing arrives, it says that instead.
 */
export function connectingLead(t: Pick<TorrentTelemetry, 'peersTotal'> & { peersConnected?: number }): string {
  const live = t.peersConnected ?? 0;
  if (live > 0) return `Connected to ${live.toLocaleString('en-US')} ${live === 1 ? 'peer' : 'peers'}, waiting for data`;
  if (t.peersTotal != null && t.peersTotal > 0) return `${CONNECTING_TEXT} · 0 of ${t.peersTotal.toLocaleString('en-US')} reachable`;
  return CONNECTING_TEXT;
}

/** What a downloading torrent is doing, for the card and the page: data flowing, connecting, waiting, or neither yet. */
export type TorrentSituation = 'flowing' | 'connecting' | 'waiting' | 'quiet';

/**
 * Flowing: speed above 0 or inside the 5 s hold. Connecting: nothing downloaded and not flowing.
 * Waiting: some downloaded and no data for QUIET_MS. Quiet: some downloaded, no data for less than QUIET_MS.
 * Null when the torrent is not downloading, the numbers are the saved ones, or the offline block already says why.
 */
export function torrentSituation(
  t: Pick<TorrentTelemetry, 'state' | 'downloadSpeedBytes' | 'downloadedBytes'> & { lastKnown?: boolean },
  opts: Pick<StatusOpts, 'speedHold' | 'quietMs'> = {},
  ctx: BlockContext = {},
): TorrentSituation | null {
  if (t.state !== 'DOWNLOADING' || t.lastKnown) return null;
  if (ctx.blocks?.some((b) => b.tag === 'offline')) return null;
  if (t.downloadSpeedBytes > 0 || opts.speedHold) return 'flowing';
  if (!(t.downloadedBytes > 0)) return 'connecting';
  return (opts.quietMs ?? 0) >= QUIET_MS ? 'waiting' : 'quiet';
}

/** How long "5 ready · 7 to go" replaces the usual lead after files that were already there were counted. */
export const READY_LEAD_SECS = 60;

/** "5 ready · 7 to go" for the first minute of downloading over files that were already there, else null. */
export function readyLead(t: { readyFiles?: { ready: number; of: number } | null; activeSecs?: number }): string | null {
  const r = t.readyFiles;
  if (!r || r.ready <= 0 || r.of <= r.ready || (t.activeSecs ?? 0) >= READY_LEAD_SECS) return null;
  return existingFilesCopy.readyLead(r.ready, r.of - r.ready);
}

/** The status under the bar. `etaLabel` is the hysteresis-stable time left. */
export function torrentStatus(t: StatusRow, etaLabel: string, ctx: BlockContext = {}, opts: StatusOpts = {}): TorrentStatus {
  const total = t.totalSizeBytes > 0 ? formatBytes(t.totalSizeBytes) : '—';
  const right = amountOrSize(t, opts.shortAmount);
  const held = (lead: string, tone: StatusTone) => line(lead, tone, startedPct(t), right.value, right.slot, right.full);
  switch (t.state) {
    case 'DOWNLOADING': {
      // Torrents never carry `offline`: the engine's block list is how a stalled torrent says why.
      if (!t.lastKnown && ctx.blocks?.some((b) => b.tag === 'offline')) return held(reasonFor('offline')!.short, 'muted');
      const situation = torrentSituation(t, opts, ctx);
      const flowing = situation === 'flowing';
      if (situation === 'connecting') return line(connectingLead(t), 'muted', null, right.value, right.slot, right.full);
      if (situation === 'waiting') return line(WAITING_TEXT, 'muted', startedPct(t), right.value, right.slot, right.full);
      const hasEta = !t.lastKnown && t.etaSeconds >= 0 && etaLabel !== '—';
      const pct = hasEta || flowing ? wholePercent(t) : startedPct(t);
      const lead = readyLead(t) ?? (hasEta ? `${etaLabel} left` : 'Downloading');
      if (flowing) {
        // Right side: the amount in the telemetry colour, then the speed.
        const speed = t.downloadSpeedBytes > 0 ? formatSpeed(t.downloadSpeedBytes) : '—';
        const amt = amountOrSize(t, opts.shortAmount, speed.length + 3, true);
        const full = amountOrSize(t);
        const hasAmount = amt.slot === 'amount';
        return line(lead, 'download', pct, speed, 'speed', null, hasAmount ? amt.value : undefined, hasAmount ? full.value : undefined);
      }
      return line(lead, 'download', pct, right.value, right.slot, right.full);
    }
    case 'SEEDING':
      return line('Done · Seeding', 'accent', null, `↑ ${t.lastKnown ? '—' : formatSpeed(t.uploadSpeedBytes)}`, 'upload');
    case 'PAUSED':
      if (t.pausedBy === 'seed_metered') return line(`Done · ${pausedReason(t.pausedBy, ctx)}`, 'accent', null, total, 'size');
      if (t.pausedBy === 'seed_limit') return line(doneLead(t.activeSecs, t.finishedAt), 'accent', null, total, 'size');
      // A finished torrent never reads 99%. "Done · {reason}", no percent, the size on the right.
      if (t.pausedBy !== 'storage_full' && isFinished(t)) {
        const fileTag = t.health === 'files_changed' || t.health === 'files_missing' || t.health === 'files_foreign' || t.health === 'files_mismatch' ? t.health : null;
        return line(`Done · ${pausedReason(fileTag ?? t.pausedBy, ctx)}`, 'muted', null, total, 'size');
      }
      // Storage full: the card's button ("Free up space") is the way out.
      if (t.pausedBy === 'storage_full') return held(pausedReason(t.pausedBy, ctx), 'danger');
      return held(pausedReason(t.pausedBy, ctx), 'muted');
    case 'COMPLETED':
      return line(
        t.sortFallback ? sortByTypeCopy.transferRow.savedToRoot(opts.rootName || 'Maglev') : doneLead(t.activeSecs, t.finishedAt),
        'accent',
        null,
        total,
        'size',
      );
    case 'MOVING':
      return line('Moving files', 'accent', t.moveProgress != null ? Math.round(t.moveProgress * 100) : null, total, 'size');
    case 'ERROR':
      // Words come from the code (Rust's own text can carry a path or a tracker address); an unknown code reads the fallback.
      return held(actionsFor(t.error?.code ?? '', { pausedBy: t.pausedBy }).message.replace(/\.$/, ''), 'danger');
    case 'QUEUED':
      return held(reasonFor('queued', ctx)!.short, 'muted');
    case 'CHECKING':
      // "2.6 of 4.2 GB" once the check has read some bytes, the size before that.
      return line('Checking', 'muted', t.progressPercent > 0 ? Math.min(99, Math.round(t.progressPercent)) : null, right.value, right.slot, right.full);
    case 'INITIALIZING':
      if (t.resolvingSecs != null) return line(resolvingLine(t.peersTotal, t.resolvingSecs).replace(/…$/, ''), 'muted', null, '—', 'size');
      return line('Getting info', 'muted', null, '—', 'size');
    default:
      return line('Getting info', 'muted', null, '—', 'size');
  }
}

/** Ids of everything that is done: completed, seeding and finished-seeding torrents, finished link downloads and finished debrid jobs. */
export function finishedTransfers(
  list: readonly TorrentTelemetry[],
  downloads: readonly DownloadSnapshot[] = [],
  debrid: readonly DebridRow[] = [],
): { torrents: string[]; downloads: string[]; debrid: string[] } {
  return {
    torrents: list.filter((t) => matchesFilter(t, 'done')).map((t) => t.id),
    downloads: downloads.filter((d) => downloadMatchesFilter(d, 'done')).map((d) => d.id),
    debrid: debrid.filter((r) => debridFilterOf(r) === 'done').map((r) => r.job.id),
  };
}

/** Sheet copy for "Clear finished". Files always stay on the device. */
export function clearFinishedCopy(count: number): { title: string; body: string; confirm: string } {
  return {
    title: `Clear ${count} finished ${count === 1 ? 'transfer' : 'transfers'}?`,
    body: 'Anything still seeding stops. They leave this list. The files stay on your device.',
    confirm: 'Clear',
  };
}

// ---- Resume anyway ----

/** Whether one tap may override the rule for this torrent only. The table decides. */
export function canResumeAnyway(pausedBy: string | null | undefined, ctx: BlockContext = {}): boolean {
  if (pausedBy === 'wifi_only' && !wifiOverrideAllowed(ctx.blocks)) return false;
  return !!reasonFor(pausedBy, ctx)?.override;
}

/** Wi-Fi only is the one with a different name: it means "use mobile data now". */
export function resumeAnywayLabel(pausedBy: string | null | undefined): string {
  return pausedBy === 'wifi_only' ? 'Download now on mobile data' : 'Resume anyway';
}

// ---- Torrent card button ----

/** Holds with no Resume: the rule would pause the torrent again at once. */
const GOVERNANCE_HOLDS: ReadonlySet<string> = new Set(['wifi_only', 'vpn_required', 'network_unvalidated', 'seed_metered']);

export type TorrentCardActionKind = 'pause' | 'resume' | 'keepTrying' | 'open' | 'resumeAnyway' | 'freeSpace' | 'setting' | 'choose' | 'cancelCheck';
export interface TorrentCardAction {
  icon: 'pause' | 'play' | 'retry' | 'external' | 'speed-limit' | 'trash' | 'settings' | 'folder' | 'close';
  label: string;
  kind: TorrentCardActionKind;
  /** The settings screen a `setting` action opens. */
  route?: string;
}

/** True when a file health tag holds the torrent (`files_changed`, `files_missing`, `files_foreign` or `files_mismatch`). Resume is not offered; the torrent's page is where it is fixed. */
export function isHeldByFiles(t: { pausedBy?: string | null; health?: string | null }): boolean {
  const tags = ['files_changed', 'files_missing', 'files_foreign', 'files_mismatch'];
  return (!!t.health && tags.includes(t.health)) || (!!t.pausedBy && tags.includes(t.pausedBy));
}

/** True when the torrent waits for the user to choose what to do with its folder (Needs your choice). */
export function needsChoice(t: { pausedBy?: string | null; health?: string | null }): boolean {
  const tags = ['files_missing', 'files_foreign', 'files_mismatch'];
  return (!!t.health && tags.includes(t.health)) || (!!t.pausedBy && tags.includes(t.pausedBy));
}

/** The card's one button, or null when nothing can be done from the list. */
export function torrentCardAction(t: Pick<TorrentTelemetry, 'state' | 'pausedBy'> & Partial<Pick<TorrentTelemetry, 'health' | 'takingOver'>>, ctx: BlockContext = {}): TorrentCardAction | null {
  switch (t.state) {
    // Another app's files being taken over: Cancel drops the copy in flight and leaves their files as they were.
    case 'CHECKING':
      return t.takingOver ? { icon: 'close', label: existingFilesCopy.checking.cancel, kind: 'cancelCheck' } : null;
    case 'DOWNLOADING':
    case 'SEEDING':
      return { icon: 'pause', label: 'Pause', kind: 'pause' };
    case 'PAUSED': {
      const by = t.pausedBy;
      // Deleted files, or files from an earlier install: the button opens the torrent's page, where the choice is.
      // Files that were there and match nothing: the choice is Skip them or Replace, not a folder.
      if (t.health === 'files_mismatch' || by === 'files_mismatch') return { icon: 'folder', label: 'Choose', kind: 'choose' };
      if (needsChoice(t)) return { icon: 'folder', label: 'Choose folder', kind: 'choose' };
      // Changed files need Recheck on the page, never Resume, even when the user paused it first.
      if (isHeldByFiles(t)) return null;
      if (by === 'no_peers') return { icon: 'retry', label: 'Keep trying', kind: 'keepTrying' };
      // Finished by the seed limit: the button opens the file. Seed again lives in the detail screen.
      if (by === 'seed_limit') return { icon: 'external', label: 'Open', kind: 'open' };
      // Storage full: the card's button opens the list of finished downloads to remove.
      if (by === 'storage_full') return { icon: 'trash', label: 'Free up space', kind: 'freeSpace' };
      if (by === 'files_changed' || by === 'storage_unavailable') return null;
      if (canResumeAnyway(by, ctx)) return { icon: 'play', label: resumeAnywayLabel(by), kind: 'resumeAnyway' };
      // Android stopped the app in the background: a plain Resume starts it again.
      if (by === 'fgs_timeout') return { icon: 'play', label: 'Resume', kind: 'resume' };
      // A rule that Resume would only trip again: the card points at the setting that holds it, or waits for it to clear.
      if (by && GOVERNANCE_HOLDS.has(by)) {
        const setting = reasonFor(by, ctx)?.setting;
        return setting ? { icon: 'settings', label: 'Change in Settings', kind: 'setting', route: setting.route } : null;
      }
      return { icon: 'play', label: 'Resume', kind: 'resume' };
    }
    case 'ERROR':
      return { icon: 'retry', label: 'Retry', kind: 'resume' };
    default:
      return null;
  }
}

// ---- One list ----

export type TransferItem<T extends TorrentTelemetry = TorrentTelemetry> =
  | { kind: 'torrent'; key: string; torrent: T }
  | { kind: 'download'; key: string; download: DownloadSnapshot }
  | { kind: 'debrid'; key: string; row: DebridRow };

function downloadValue(d: DownloadSnapshot, key: SortKey): number {
  switch (key) {
    case 'progress':
      return downloadProgress(d) * 100;
    case 'downSpeed':
      return d.downBps;
    case 'upSpeed':
      return 0;
    case 'eta':
      return d.eta > 0 && Number.isFinite(d.eta) ? d.eta : Number.MAX_SAFE_INTEGER;
    case 'size':
      return d.size ?? 0;
    case 'added':
      return d.addedAt ?? 0;
    default:
      return 0;
  }
}

/** Torrents, link downloads and debrid jobs in one list, ordered by the current sort. Keys are `t:<id>`, `d:<id>` and `b:<jobId>`. */
export function mergeTransfers<T extends TorrentTelemetry>(
  torrents: readonly T[],
  downloads: readonly DownloadSnapshot[],
  sort: TransferSort,
  debrid: readonly DebridRow[] = [],
): TransferItem<T>[] {
  const mul = sort.dir === 'asc' ? 1 : -1;
  const items: TransferItem<T>[] = [
    ...torrents.map((torrent): TransferItem<T> => ({ kind: 'torrent', key: `t:${torrent.id}`, torrent })),
    ...downloads.map((download): TransferItem<T> => ({ kind: 'download', key: `d:${download.id}`, download })),
    ...debrid.map((row): TransferItem<T> => ({ kind: 'debrid', key: `b:${row.job.id}`, row })),
  ];
  const nameOf = (i: TransferItem<T>) => (i.kind === 'torrent' ? i.torrent.name : i.kind === 'download' ? i.download.name : i.row.job.name);
  const valueOf = (i: TransferItem<T>) =>
    i.kind === 'torrent' ? value(i.torrent, sort.key) : i.kind === 'download' ? downloadValue(i.download, sort.key) : debridValue(i.row, sort.key);
  const recentOf = (i: TransferItem<T>) =>
    i.kind === 'torrent'
      ? recentTime(i.torrent.finishedAt, i.torrent.addedAt)
      : i.kind === 'download'
        ? recentTime(i.download.finishedAt, i.download.addedAt)
        : recentTime(undefined, i.row.job.addedAt);
  const addedOf = (i: TransferItem<T>) => (i.kind === 'torrent' ? i.torrent.addedAt : i.kind === 'download' ? i.download.addedAt : i.row.job.addedAt) ?? 0;
  return items.sort((a, b) => {
    if (sort.key === 'recent') {
      const ta = recentOf(a);
      const tb = recentOf(b);
      const cmp = unknownLast(ta, tb) ?? ((ta as number) - (tb as number)) * mul;
      return cmp !== 0 ? cmp : addedOf(b) - addedOf(a) || a.key.localeCompare(b.key);
    }
    const cmp =
      sort.key === 'name'
        ? nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true })
        : valueOf(a) - valueOf(b);
    if (cmp !== 0) return cmp * mul;
    return newestFirst(recentOf(a), recentOf(b)) || a.key.localeCompare(b.key);
  });
}

// ---- Debrid jobs: one row per torrent sent to a service ----

/** A job and the link downloads it started. Those downloads are never rows of their own while the job's row shows. */
export interface DebridRow {
  job: DebridJob;
  children: readonly DownloadSnapshot[];
}

/** Jobs that have a row. A cancelled one has none (its finished files are ordinary downloads again). */
export function visibleDebridJobs(jobs: readonly DebridJob[]): DebridJob[] {
  return jobs.filter((j) => j.phase !== 'cancelled');
}

/** Pairs each visible job with its link downloads, and returns the downloads that belong to no visible job as plain rows. */
export function splitDebridChildren(
  jobs: readonly DebridJob[],
  downloads: readonly DownloadSnapshot[],
): { rows: DebridRow[]; plain: DownloadSnapshot[] } {
  const visible = visibleDebridJobs(jobs);
  const byJob = new Map<string, DownloadSnapshot[]>(visible.map((j) => [j.id, []]));
  const plain: DownloadSnapshot[] = [];
  for (const d of downloads) {
    const kids = d.debridJobId ? byJob.get(d.debridJobId) : undefined;
    if (kids) kids.push(d);
    else plain.push(d);
  }
  return { rows: visible.map((job) => ({ job, children: byJob.get(job.id) ?? [] })), plain };
}

export interface DebridTotals {
  downloaded: number;
  /** The bytes the job works toward, 0 when not known. */
  size: number;
  downBps: number;
  /** Seconds left at the current speed, -1 when unknown. */
  eta: number;
}

/** The job's own numbers: the chosen files' size (else the torrent's) and what its link downloads hold, summed. */
export function debridTotals(job: DebridJob, children: readonly DownloadSnapshot[]): DebridTotals {
  const chosen = job.files.filter((f) => f.chosen);
  const known = chosen.length > 0 && chosen.every((f) => f.size != null);
  const fromFiles = known ? chosen.reduce((sum, f) => sum + (f.size as number), 0) : 0;
  const fromChildren = children.reduce((sum, d) => sum + (d.size ?? 0), 0);
  const size = fromFiles || (job.files.length <= 1 ? job.totalSize ?? 0 : 0) || fromChildren;
  let downloaded = 0;
  let downBps = 0;
  for (const d of children) {
    downloaded += d.state === 'finished' && d.size ? d.size : d.downloaded;
    if (d.state === 'downloading') downBps += d.downBps;
  }
  const left = size - downloaded;
  return { downloaded, size, downBps, eta: downBps > 0 && left > 0 ? left / downBps : -1 };
}

function debridValue(r: DebridRow, key: SortKey): number {
  const t = debridTotals(r.job, r.children);
  switch (key) {
    case 'progress':
      return debridProgress(r) * 100;
    case 'downSpeed':
      return t.downBps;
    case 'eta':
      return t.eta > 0 && Number.isFinite(t.eta) ? t.eta : Number.MAX_SAFE_INTEGER;
    case 'size':
      return t.size || (r.job.totalSize ?? 0);
    case 'added':
      return r.job.addedAt;
    default:
      return 0;
  }
}

/** True when the job has chosen files and every one of their link downloads is finished. */
function filesAllIn(r: DebridRow): boolean {
  return r.children.length > 0 && r.children.every((d) => d.state === 'finished');
}

/** Unfinished link downloads that sit paused (by the user or by a rule). */
function allPaused(r: DebridRow): boolean {
  const open = r.children.filter((d) => d.state !== 'finished');
  return open.length > 0 && open.every((d) => d.state === 'paused');
}

/**
 * Which filter chip holds a row. Nothing moves while a job waits for you (Download all, a question), so those read as
 * Paused; a stop with no way on but a retry or a change is an Error. A debrid row never seeds.
 */
export function debridFilterOf(r: DebridRow): Exclude<TransferFilter, 'all' | 'seeding'> {
  switch (r.job.phase) {
    case 'done':
      return 'done';
    case 'limit':
    case 'sign_in':
    case 'failed':
      return 'errors';
    case 'ask':
    case 'choose':
      return 'paused';
    case 'removing':
      return filesAllIn(r) ? 'done' : 'downloading';
    case 'downloading':
      return allPaused(r) ? 'paused' : 'downloading';
    default:
      return 'downloading';
  }
}

export function debridMatchesFilter(r: DebridRow, f: TransferFilter): boolean {
  if (f === 'all') return true;
  return f !== 'seeding' && debridFilterOf(r) === f;
}

/** 0 to 1: the service's own progress while it fetches, then the bytes that arrived. */
export function debridProgress(r: DebridRow): number {
  const { job } = r;
  if (job.phase === 'done') return 1;
  if (job.phase === 'cloud') return job.cloudProgress ?? 0;
  const t = debridTotals(job, r.children);
  if (t.size <= 0) return 0;
  return Math.min(1, Math.max(0, t.downloaded / t.size));
}

export interface DebridBar {
  progress: number;
  indeterminate: boolean;
  tone: 'download' | 'seed' | 'paused' | 'error';
}

/** The bar of a row. A question or a stop has no progress to show, so its track stays empty. */
export function debridBar(r: DebridRow): DebridBar {
  const { phase } = r.job;
  switch (phase) {
    case 'checking':
    case 'adding':
    case 'ready':
      return { progress: 0, indeterminate: true, tone: 'download' };
    case 'removing':
      return filesAllIn(r) ? { progress: 1, indeterminate: false, tone: 'seed' } : { progress: 0, indeterminate: true, tone: 'download' };
    case 'cloud':
      return r.job.cloudProgress == null
        ? { progress: 0, indeterminate: true, tone: 'download' }
        : { progress: r.job.cloudProgress, indeterminate: false, tone: 'download' };
    case 'downloading':
      return { progress: debridProgress(r), indeterminate: r.children.length === 0, tone: allPaused(r) ? 'paused' : 'download' };
    case 'done':
      return { progress: 1, indeterminate: false, tone: 'seed' };
    case 'limit':
    case 'sign_in':
    case 'failed':
      return { progress: 0, indeterminate: false, tone: 'error' };
    default:
      return { progress: 0, indeterminate: false, tone: 'paused' };
  }
}

/** The service is asked again by itself: a busy service, not a refusal. */
function retrying(job: DebridJob): boolean {
  return job.error?.code === 'DEBRID_UNAVAILABLE';
}

/**
 * The status line of a row. Left: one phrase per phase, then the percent while bytes move. Right: "via TorBox", and the
 * speed or size before it when there is one (a torrent shows its peers in that place).
 */
export function debridStatus(
  r: DebridRow,
  etaLabel: string,
  ctx: BlockContext = {},
  opts: Pick<StatusOpts, 'shortAmount' | 'speedHold'> & { nowMs?: number } = {},
): TorrentStatus {
  const { job, children } = r;
  const svc = job.service;
  const via = debridRowCopy.via(svc);
  const t = debridTotals(job, children);
  const size = t.size > 0 ? formatBytes(t.size) : undefined;
  const mk = (lead: string, tone: StatusTone, pct: number | null = null, value?: string, slot?: StatusSlot): TorrentStatus => {
    const left = pct == null ? lead : `${lead} · ${pct}%`;
    if (value) return { text: [left, value, via].join(' · '), lead, pct: pct == null ? undefined : `${pct}%`, value, amount: via, slot, tone, cloud: true };
    return { text: `${left} · ${via}`, lead, pct: pct == null ? undefined : `${pct}%`, value: via, slot: 'size', tone, cloud: true };
  };
  const note = job.phase === 'done' || job.phase === 'cancelled' ? null : retrying(job) ? debridRowCopy.notAnswering(svc, job.retryAtMs, opts.nowMs ?? Date.now()) : null;
  if (note) return mk(note, 'muted');
  switch (job.phase) {
    case 'checking':
      return mk(debridRowCopy.checking(svc), 'muted');
    case 'adding':
      return mk(debridRowCopy.adding(svc), 'muted');
    case 'ask':
      return mk(debridRowCopy.ask(svc), 'muted');
    case 'limit':
      return mk(debridRowCopy.limit(svc), 'danger');
    case 'cloud':
      if (job.error?.code === 'DEBRID_CHOOSE_ON_SERVICE') return mk(debridRowCopy.chooseOnService(svc), 'muted');
      if (job.noPeers) return mk(debridRowCopy.noPeers(svc), 'muted');
      return mk(debridRowCopy.fetching(svc), 'download', job.cloudProgress == null ? null : Math.min(99, Math.round(job.cloudProgress * 100)));
    case 'choose':
      return mk(debridRowCopy.choose(svc), 'accent', null, size, size ? 'size' : undefined);
    case 'ready':
      return mk(debridRowCopy.ready(svc), 'muted');
    case 'downloading': {
      if (children.length === 0) return mk(debridRowCopy.ready(svc), 'muted');
      if (children.some((d) => d.state === 'needs_link')) return mk(debridRowCopy.freshLink(svc), 'muted');
      const pct = t.size > 0 ? Math.min(99, Math.round(debridProgress(r) * 100)) : null;
      if (allPaused(r)) {
        const by = children.find((d) => d.state === 'paused')?.pausedBy;
        return mk(by === 'offline' ? debridRowCopy.offline : reasonFor(by, ctx)?.short ?? debridRowCopy.paused, 'muted', t.downloaded > 0 ? pct : null, size, size ? 'size' : undefined);
      }
      const hasEta = t.eta >= 0 && etaLabel !== '—';
      const lead = hasEta ? `${etaLabel} left` : 'Downloading';
      if (t.downBps > 0 || opts.speedHold) {
        const amount = t.downloaded > 0 && t.size > 0 ? `${formatBytes(t.downloaded)} of ${formatBytes(t.size)}` : undefined;
        return { ...mk(lead, 'download', pct, t.downBps > 0 ? formatSpeed(t.downBps) : '—', 'speed'), amount: amount ? `${amount} · ${via}` : via };
      }
      return mk(lead, 'download', pct, t.downloaded > 0 && t.size > 0 ? `${formatBytes(t.downloaded)} of ${formatBytes(t.size)}` : size, 'amount');
    }
    case 'sign_in':
      return mk(debridRowCopy.signIn(svc), 'danger');
    case 'failed':
      return mk(job.error ? debridErrorCopy(job.error.code, svc).title : debridRowCopy.failed(svc), 'danger');
    case 'removing':
      return mk(debridRowCopy.removing(svc), 'muted');
    case 'done':
      return mk(debridRowCopy.done, 'accent', null, size, size ? 'size' : undefined);
    default:
      return mk(debridRowCopy.checking(svc), 'muted');
  }
}

export interface DebridRowAction {
  kind: DebridRowActionKind;
  label: string;
  icon: 'cloud' | 'download' | 'trash' | 'retry' | 'file' | 'pause' | 'play' | 'close' | 'external' | 'share' | 'folder' | 'select';
}

const ACTION_ICON: Record<DebridRowActionKind, DebridRowAction['icon']> = {
  fetch: 'cloud',
  maglev: 'download',
  remove: 'trash',
  retry: 'retry',
  chooseFiles: 'select',
  downloadAll: 'download',
  pause: 'pause',
  resume: 'play',
  signIn: 'cloud',
  resend: 'retry',
  disconnect: 'close',
  open: 'external',
  openFolder: 'folder',
  share: 'share',
};

function actionsOf(kinds: readonly DebridRowActionKind[], svc: DebridJob['service']): DebridRowAction[] {
  return kinds.map((kind) => ({ kind, label: debridActionLabel(kind, svc), icon: ACTION_ICON[kind] }));
}

/** The kinds a row's own button may be: working, needs a choice, or done. A stopped row has none; its actions are on its page and in its menu. */
const ROW_BUTTON: ReadonlySet<DebridRowActionKind> = new Set(['pause', 'resume', 'chooseFiles', 'open', 'openFolder']);

/** The one button at the right of a row, or null. */
export function debridRowButton(r: DebridRow): DebridRowAction | null {
  const first = debridActions(r)[0];
  return first && ROW_BUTTON.has(first.kind) ? first : null;
}

/**
 * What a row offers, the first being the card's button. One list for the card, the swipe and the detail screen. Remove
 * is always there except while the job has nothing to remove yet.
 */
export function debridActions(r: DebridRow): DebridRowAction[] {
  const { job } = r;
  const svc = job.service;
  switch (job.phase) {
    case 'checking':
    case 'adding':
    case 'ready':
      return actionsOf(['remove'], svc);
    case 'ask':
      return actionsOf(['fetch', 'maglev', 'remove'], svc);
    case 'limit':
      return actionsOf(['retry', 'maglev', 'remove'], svc);
    case 'cloud':
      return actionsOf(['maglev', 'remove'], svc);
    case 'choose':
      return actionsOf(['chooseFiles', 'downloadAll', 'remove'], svc);
    case 'downloading':
      return actionsOf([allPaused(r) ? 'resume' : 'pause', 'remove'], svc);
    case 'sign_in':
      return actionsOf(['signIn', 'maglev', 'remove'], svc);
    case 'failed': {
      // The error table decides; a bad magnet and an unknown code fall back to the plain way out.
      const copy = job.error ? debridErrorCopy(job.error.code, svc) : null;
      const kinds = copy ? copy.actions.map((a) => ERROR_ACTION_KIND[a]) : (['maglev', 'remove'] as DebridRowActionKind[]);
      return actionsOf(job.error?.code === 'INVALID_SOURCE' ? ['remove'] : kinds.includes('remove') ? kinds : [...kinds, 'remove'], svc);
    }
    case 'removing':
      return [];
    case 'done':
      // Share needs one file; several files open their folder.
      return actionsOf(r.children.length === 1 ? ['open', 'share', 'remove'] : ['openFolder', 'remove'], svc);
    default:
      return [];
  }
}

/** "Saved as they came: 3 .rar files." for a finished job whose files are archives, else null. */
export function debridArchiveLine(job: DebridJob): string | null {
  const counts = new Map<string, number>();
  for (const f of job.files) {
    if (!f.chosen) continue;
    const m = /\.(rar|zip|7z)$/i.exec(f.path);
    if (m) counts.set(`.${m[1].toLowerCase()}`, (counts.get(`.${m[1].toLowerCase()}`) ?? 0) + 1);
  }
  const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return top ? debridDetailCopy.archives(top[1], top[0]) : null;
}

/**
 * Bytes are arriving and part of the torrent's peers sit on mobile data (Boost). Same rule as a link
 * download's `segmentsMobile`, so a torrent wears the Boost chevrons and bolt exactly when a link would.
 * A row still drawn from the saved list has no live numbers, so it never flows.
 */
export function torrentBoosting(t: Pick<TorrentTelemetry, 'state' | 'downloadSpeedBytes' | 'peersMobile'> & { lastKnown?: boolean }): boolean {
  return t.state === 'DOWNLOADING' && !t.lastKnown && t.downloadSpeedBytes > 0 && (t.peersMobile ?? 0) > 0;
}
