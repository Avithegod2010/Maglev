import type {
  AddDebridOptions,
  DebridAccount,
  DebridAccountState,
  DebridCheck,
  DebridConnectStart,
  DebridConnectState,
  DebridJob,
  DebridJobAction,
  DebridJobFile,
  DebridPhase,
  DebridService,
  EngineErrorCode,
  EngineResult,
} from './MaglevEngine.types.ts';
import type { DebridNotCached } from './MaglevSettings.types.ts';
import type { MockDownloads } from './MaglevMockDownloads.ts';
import { parseMagnet } from './magnet.ts';

/**
 * Dev and web simulation of the debrid services. Same answers, error codes and states as the Rust side, with invented
 * accounts and bytes. Never used in a release build (see MaglevNativeBridge: the mock is only required under `__DEV__` or on web).
 *
 * Words steer it so every state can be reached by hand:
 * - the last hex digit of a magnet's hash: 0 to 7 the service has it ("cached"), 8 to f it doesn't; an even digit is one file,
 *   an odd digit is three files (so "Choose files" shows up);
 * - a pasted key that starts with `bad` is refused (`DEBRID_SIGN_IN`);
 * - a magnet name (`dn=`) with `full` in it stops at `DEBRID_LIMIT`, with `plan` at `DEBRID_PLAN`.
 * Only TorBox says whether it has a torrent; the others answer `unknown`, like the real ones.
 */

const SERVICES: readonly DebridService[] = ['torbox', 'alldebrid', 'realdebrid', 'offcloud'];
const FILE_SIZE = 700_000_000;

interface MockAccount {
  connected: boolean;
  state: 'ok' | 'sign_in';
  /** Polls seen in the current sign-in; the third one is the approval. */
  polls: number;
  signingIn: boolean;
}

interface MockJob {
  id: string;
  service: DebridService;
  source: string;
  hash: string;
  name: string;
  phase: DebridPhase;
  /** Set by "choose": file keys, or null for "all". `undefined` until the user chose. */
  chosen: string[] | null | undefined;
  onlyFiles: string[] | undefined;
  folder: string;
  approved: boolean;
  cached: boolean | null;
  cloudProgress: number | null;
  files: { key: string; path: string; size: number }[];
  children: Map<string, string>;
  error: { code: string; message: string } | null;
  addedAt: number;
}

export interface MockDebridHooks {
  folder: () => string;
  changed: () => void;
  notCached: () => DebridNotCached;
  removeDone: () => boolean;
  /** Starts the torrent engine on the same source. Resolves to the new torrent's id. */
  addTorrent: (source: string, folder: string) => Promise<string | null>;
}

const fail = (code: EngineErrorCode, message: string, extra: { id?: string } = {}): EngineResult<any> => ({ ok: false, code, message, ...extra });

const LABEL: Record<DebridService, string> = { torbox: 'TorBox', alldebrid: 'AllDebrid', realdebrid: 'Real-Debrid', offcloud: 'Offcloud' };

function lastDigit(hash: string): number {
  const d = parseInt(hash.slice(-1), 16);
  return Number.isNaN(d) ? 0 : d;
}

function filesFor(name: string, hash: string): { key: string; path: string; size: number }[] {
  if (lastDigit(hash) % 2 === 0) return [{ key: `${name}.mkv`, path: `${name}.mkv`, size: FILE_SIZE }];
  return [
    { key: `${name}/video.mkv`, path: `${name}/video.mkv`, size: FILE_SIZE },
    { key: `${name}/subtitles.srt`, path: `${name}/subtitles.srt`, size: 80_000 },
    { key: `${name}/extras.mkv`, path: `${name}/extras.mkv`, size: FILE_SIZE / 4 },
  ];
}

export class MockDebrid {
  private accounts = new Map<DebridService, MockAccount>(
    SERVICES.map((s) => [s, { connected: false, state: 'ok', polls: 0, signingIn: false }]),
  );
  private jobs = new Map<string, MockJob>();
  private seq = 0;

  private hooks: MockDebridHooks;
  private downloads: MockDownloads;

  constructor(hooks: MockDebridHooks, downloads: MockDownloads) {
    this.hooks = hooks;
    this.downloads = downloads;
  }

  // ---- accounts -------------------------------------------------------------------------------------------

  private accountOf(service: DebridService): DebridAccount {
    const a = this.accounts.get(service)!;
    return {
      service,
      connected: a.connected,
      state: a.connected ? a.state : 'ok',
      name: a.connected ? 'mock-user' : null,
      plan: a.connected ? (service === 'torbox' ? 'free' : 'paid') : 'unknown',
      premiumUntil: a.connected && service === 'alldebrid' ? Math.floor(Date.now() / 1000) + 30 * 86_400 : null,
      isTrial: false,
    };
  }

  list(): DebridAccount[] {
    return SERVICES.map((s) => this.accountOf(s));
  }

  /** The snapshot's `debridAccounts`. */
  states(): DebridAccountState[] {
    return SERVICES.filter((s) => this.accounts.get(s)!.connected).map((s) => ({ service: s, state: this.accounts.get(s)!.state }));
  }

  connectStart(service: DebridService): EngineResult<DebridConnectStart> {
    const a = this.accounts.get(service)!;
    a.signingIn = true;
    a.polls = 0;
    return {
      ok: true,
      userCode: service === 'torbox' ? 'MOCK-4821' : 'MK42',
      verifyUrl: 'https://example.com/mock-sign-in',
      expiresInSec: 600,
      intervalSec: 2,
    };
  }

  connectPoll(service: DebridService): EngineResult<{ state: DebridConnectState; name?: string | null }> {
    const a = this.accounts.get(service)!;
    if (!a.signingIn) return { ok: true, state: 'expired' };
    if (++a.polls < 3) return { ok: true, state: 'waiting' };
    a.signingIn = false;
    a.connected = true;
    a.state = 'ok';
    this.hooks.changed();
    return { ok: true, state: 'connected', name: 'mock-user' };
  }

  connectCancel(service: DebridService): EngineResult {
    this.accounts.get(service)!.signingIn = false;
    return { ok: true };
  }

  saveKey(service: DebridService, key: string): EngineResult<{ name: string | null }> {
    const k = key.trim();
    if (!k || k.startsWith('bad')) return fail('DEBRID_SIGN_IN', `${LABEL[service]} didn't accept that key.`);
    const a = this.accounts.get(service)!;
    a.connected = true;
    a.state = 'ok';
    this.hooks.changed();
    return { ok: true, name: 'mock-user' };
  }

  /** Forgets the key and stops that service's jobs, like Rust's empty-token call. */
  disconnect(service: DebridService): EngineResult {
    const a = this.accounts.get(service)!;
    a.connected = false;
    a.state = 'ok';
    a.signingIn = false;
    for (const j of this.jobs.values()) if (j.service === service && !this.isOver(j.phase)) this.cancelJob(j);
    this.hooks.changed();
    return { ok: true };
  }

  refreshAccount(service: DebridService): EngineResult<{ account: DebridAccount }> {
    return { ok: true, account: this.accountOf(service) };
  }

  private needKey(service: DebridService): EngineResult | null {
    const a = this.accounts.get(service)!;
    return a.connected && a.state === 'ok' ? null : fail('DEBRID_SIGN_IN', `Sign in to ${LABEL[service]} to keep going.`);
  }

  // ---- lookups and jobs ----------------------------------------------------------------------------------

  check(service: DebridService, source: string): EngineResult<DebridCheck> {
    const no = this.needKey(service);
    if (no) return no as EngineResult<DebridCheck>;
    const m = parseMagnet(source);
    if (!m || service !== 'torbox') return { ok: true, cached: 'unknown', files: null };
    const cached = lastDigit(m.infoHash) < 8;
    return {
      ok: true,
      cached: cached ? 'yes' : 'no',
      files: cached ? filesFor(m.name ?? 'Mock torrent', m.infoHash).map((f) => ({ path: f.path, size: f.size })) : null,
    };
  }

  add(source: string, options: AddDebridOptions): EngineResult<{ jobId: string }> {
    if (!SERVICES.includes(options.service)) return fail('INVALID_ARGUMENT', 'Unknown debrid service');
    const no = this.needKey(options.service);
    if (no) return no as EngineResult<{ jobId: string }>;
    const m = parseMagnet(source);
    if (!m) return fail('INVALID_SOURCE', "That isn't a link, magnet link or torrent file.");
    for (const j of this.jobs.values()) {
      if (j.hash === m.infoHash && !this.isOver(j.phase)) return fail('DUPLICATE', 'This torrent is already on its way', { id: j.id });
    }
    const id = `dj_${(++this.seq).toString(16).padStart(8, '0')}`;
    const name = m.name ?? 'Mock torrent';
    this.jobs.set(id, {
      id,
      service: options.service,
      source,
      hash: m.infoHash,
      name,
      phase: 'checking',
      chosen: undefined,
      onlyFiles: options.onlyFiles,
      folder: options.folder || this.hooks.folder(),
      approved: options.approved === true,
      cached: null,
      cloudProgress: null,
      files: [],
      children: new Map(),
      error: null,
      addedAt: Math.floor(Date.now() / 1000),
    });
    this.hooks.changed();
    return { ok: true, jobId: id };
  }

  action(jobId: string, action: DebridJobAction): EngineResult<{ magnet?: string }> {
    const j = this.jobs.get(jobId);
    if (!j) return fail('NOT_FOUND', "That transfer isn't in your list");
    const stuck = () => fail('INVALID_STATE', "This transfer can't do that right now");
    switch (action) {
      case 'fetch':
        if (j.phase !== 'ask') return stuck();
        j.approved = true;
        j.phase = 'cloud';
        j.cloudProgress = 0;
        break;
      case 'retry':
        if (j.phase !== 'failed' && j.phase !== 'sign_in' && j.phase !== 'limit') return stuck();
        j.error = null;
        j.phase = 'checking';
        break;
      case 'cancel':
        if (this.isOver(j.phase)) return stuck();
        this.cancelJob(j);
        break;
      case 'resend':
        if (j.phase !== 'failed' || (j.error?.code !== 'DEBRID_GONE' && j.error?.code !== 'DEBRID_OTHER_ACCOUNT')) return stuck();
        j.error = null;
        j.phase = 'checking';
        break;
      case 'forget':
        if (!this.isOver(j.phase)) return stuck();
        this.jobs.delete(jobId);
        break;
      case 'magnet':
        return { ok: true, magnet: j.source };
      default:
        return fail('INVALID_ARGUMENT', 'Unknown action');
    }
    this.hooks.changed();
    return { ok: true };
  }

  chooseFiles(jobId: string, files: 'all' | string[]): EngineResult {
    const j = this.jobs.get(jobId);
    if (!j) return fail('NOT_FOUND', "That transfer isn't in your list");
    if (this.phaseOf(j) !== 'choose') return fail('INVALID_STATE', "This transfer can't do that right now");
    if (files !== 'all' && (files.length === 0 || files.some((k) => !j.files.some((f) => f.key === k)))) {
      return fail('INVALID_ARGUMENT', "Those files aren't valid");
    }
    j.chosen = files === 'all' ? null : files;
    this.hooks.changed();
    return { ok: true };
  }

  async toTorrent(jobId: string): Promise<EngineResult<{ torrentId: string }>> {
    const j = this.jobs.get(jobId);
    if (!j) return fail('NOT_FOUND', "That transfer isn't in your list");
    if (this.isOver(j.phase)) return fail('INVALID_STATE', "This transfer can't do that right now");
    const torrentId = await this.hooks.addTorrent(j.source, j.folder);
    if (!torrentId) return fail('INTERNAL', 'Maglev could not start this torrent');
    this.cancelJob(j);
    this.hooks.changed();
    return { ok: true, torrentId };
  }

  refreshLink(jobId: string): EngineResult {
    const j = this.jobs.get(jobId);
    if (!j) return fail('NOT_FOUND', "That transfer isn't in your list");
    if (j.phase !== 'downloading' && j.phase !== 'ready') return fail('INVALID_STATE', "This transfer can't do that right now");
    return { ok: true };
  }

  // ---- state ----------------------------------------------------------------------------------------------

  private isOver(p: DebridPhase): boolean {
    return p === 'done' || p === 'cancelled';
  }

  private cancelJob(j: MockJob): void {
    for (const id of j.children.values()) this.downloads.remove(id, true);
    j.children.clear();
    j.phase = 'cancelled';
  }

  /** `ready` with several files and no choice yet reads as `choose`, as in Rust's `phase_name`. */
  private phaseOf(j: MockJob): DebridPhase {
    return j.phase === 'ready' && j.files.length > 1 && j.chosen === undefined && !j.onlyFiles ? 'choose' : j.phase;
  }

  private wanted(j: MockJob): string[] {
    const keys = j.chosen === undefined ? j.onlyFiles : j.chosen;
    return keys ?? j.files.map((f) => f.key);
  }

  private childId(j: MockJob, key: string): string | null {
    const id = j.children.get(key);
    return id && id !== 'pending' ? id : null;
  }

  private fileRows(j: MockJob): DebridJobFile[] {
    const want = new Set(this.wanted(j));
    return j.files.map((f) => ({ key: f.key, path: f.path, size: f.size, chosen: want.has(f.key), downloadId: this.childId(j, f.key) }));
  }

  snapshots(): DebridJob[] {
    return [...this.jobs.values()]
      .sort((a, b) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : 1))
      .map((j) => ({
        id: j.id,
        service: j.service,
        name: j.name,
        phase: this.phaseOf(j),
        cloudProgress: j.phase === 'cloud' ? j.cloudProgress : null,
        noPeers: false,
        files: this.fileRows(j),
        totalSize: j.files.length ? j.files.reduce((n, f) => n + f.size, 0) : null,
        error: j.error,
        retryAtMs: null,
        stillOnService: false,
        addedByMaglev: true,
        addedAt: j.addedAt,
      }));
  }

  /** One second of simulated time. */
  step(): void {
    let changed = false;
    for (const j of this.jobs.values()) {
      const acct = this.accounts.get(j.service)!;
      if (!this.isOver(j.phase) && acct.state === 'sign_in' && j.phase !== 'downloading') {
        j.phase = 'sign_in';
        j.error = { code: 'DEBRID_SIGN_IN', message: `${LABEL[j.service]} signed you out.` };
        changed = true;
        continue;
      }
      changed = this.advance(j) || changed;
    }
    if (changed) this.hooks.changed();
  }

  private advance(j: MockJob): boolean {
    switch (j.phase) {
      case 'checking': {
        const lower = j.name.toLowerCase();
        if (lower.includes('plan')) return this.stop(j, 'failed', 'DEBRID_PLAN', `Your ${LABEL[j.service]} plan doesn't allow this.`);
        if (lower.includes('full')) return this.stop(j, 'limit', 'DEBRID_LIMIT', `Your ${LABEL[j.service]} account is full.`);
        j.files = filesFor(j.name, j.hash);
        j.cached = j.service === 'torbox' ? lastDigit(j.hash) < 8 : null;
        if (j.cached !== false || j.approved) {
          j.phase = j.cached === false ? 'cloud' : 'ready';
          j.cloudProgress = j.cached === false ? 0 : null;
          return true;
        }
        const mode = this.hooks.notCached();
        if (mode === 'fetch') {
          j.phase = 'cloud';
          j.cloudProgress = 0;
        } else if (mode === 'maglev') {
          void this.hooks.addTorrent(j.source, j.folder);
          this.cancelJob(j);
        } else {
          j.phase = 'ask';
        }
        return true;
      }
      case 'cloud':
        j.cloudProgress = Math.min(1, (j.cloudProgress ?? 0) + 0.2);
        if (j.cloudProgress >= 1) j.phase = 'ready';
        return true;
      case 'ready': {
        if (this.phaseOf(j) === 'choose') return false;
        for (const key of this.wanted(j)) {
          const f = j.files.find((x) => x.key === key);
          if (!f || j.children.has(key)) continue;
          const parts = f.path.split('/').map(encodeURIComponent).join('/');
          void this.downloads.add(`https://debrid.mock.invalid/${j.id}/${parts}`, { name: f.path.split('/').pop(), folder: j.folder }).then((r) => {
            if (r.ok && j.phase === 'cancelled') {
              this.downloads.remove(r.id, true);
            } else if (r.ok) {
              this.downloads.tagForDebrid(r.id, j.id, key);
              j.children.set(key, r.id);
              this.hooks.changed();
            }
          });
          j.children.set(key, 'pending');
        }
        j.phase = 'downloading';
        return true;
      }
      case 'downloading': {
        const ids = [...j.children.values()];
        if (ids.length === 0 || ids.includes('pending')) return false;
        if (!ids.every((id) => this.downloads.stateOf(id) === 'finished')) return false;
        j.phase = this.hooks.removeDone() ? 'removing' : 'done';
        return true;
      }
      case 'removing':
        j.phase = 'done';
        return true;
      default:
        return false;
    }
  }

  private stop(j: MockJob, phase: DebridPhase, code: string, message: string): boolean {
    j.phase = phase;
    j.error = { code, message };
    return true;
  }
}
