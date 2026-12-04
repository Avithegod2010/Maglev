/**
 * Update check helpers. Pure: no React Native imports, so Node tests run it.
 *
 * On a phone the check is the native picker (`checkUpdate`, UpdatePicker.kt), which reads each release's signed
 * manifest. `checkForUpdate` below is 1.1.2's list reader by tag; the app runs it only where there is no native
 * module (dev and web). The request carries no token and nothing but the app version in its User-Agent.
 */

/**
 * The 20 most recent releases, not `/releases/latest`: a newest release with a tag this version can't read, or with
 * no APK for this phone, must not hide an older one it can install. GitHub doesn't document the order, so we compare versions instead of taking the first.
 */
const RELEASES_URL = 'https://api.github.com/repos/Kaos599/Maglev/releases?per_page=20';
const ISSUES_URL = 'https://github.com/Kaos599/Maglev/issues/new';
const CHECK_TIMEOUT_MS = 15_000;
const NOTES_MAX_CHARS = 4000;
/** versionCode % 10 per plugins/withAbiSplits.js. */
const ABI_BY_DIGIT: Readonly<Record<number, Abi>> = { 4: 'arm64-v8a', 1: 'armeabi-v7a', 3: 'x86_64', 0: 'universal' };

export type Abi = 'arm64-v8a' | 'armeabi-v7a' | 'x86_64' | 'universal';

export interface UpdateInfo {
  /** "0.23" or "1.0.1" */
  version: string;
  /** "v0.23" or "v1.0.1" */
  tag: string;
  /** Release notes, markdown, at most 4,000 characters. */
  notes: string;
  pageUrl: string;
  apkUrl: string;
  /** 64 lowercase hex characters. */
  sha256: string;
  size: number;
  /** The APK's versionCode (base × 10 + ABI digit). Absent from 1.1.2's list reader and from finds saved by 1.1.2. */
  versionCode?: number;
  /** The release's minSdk from its signed manifest; absent when unknown. */
  minSdk?: number;
  /**
   * How it was found: `signed` (a verified manifest), `backup` (1.1.2's list reader, because the signed check
   * crashed) or `manual` (Check for updates another way). Absent means unsigned. Only a signed find may
   * install on its own or be skipped.
   */
  mode?: 'signed' | 'backup' | 'manual';
}

/** True only for a find that came from a verified manifest. */
export function isSigned(info: Pick<UpdateInfo, 'mode'>): boolean {
  return info.mode === 'signed';
}

/** The base versionCode (major × 10,000 + minor × 100 + patch) of a find, or null when it can't be told. */
export function baseCodeOf(info: Pick<UpdateInfo, 'versionCode' | 'tag'>): number | null {
  if (typeof info.versionCode === 'number' && info.versionCode > 0) return Math.floor(info.versionCode / 10);
  const t = parseTag(info.tag);
  return t && t.minor < 100 && t.patch < 100 ? t.major * 10_000 + t.minor * 100 + t.patch : null;
}

/**
 * What "Skip this version" stores and the checks compare: the base versionCode when the find knows it, else the
 * version name. The background job's `skipKey` in UpdateCheckWorker.kt is the same rule.
 */
export function skipKey(info: Pick<UpdateInfo, 'versionCode' | 'version'>): string {
  return typeof info.versionCode === 'number' && info.versionCode > 0 ? String(Math.floor(info.versionCode / 10)) : info.version;
}

/**
 * True when a saved find is newer than the installed copy: by versionCode when both are known (the new updater never
 * reads the tag, which may have any shape), else by tag as 1.1.2 did.
 */
export function isNewerFind(info: Pick<UpdateInfo, 'versionCode' | 'tag'>, installed: { version: string; versionCode: number | null }): boolean {
  if (typeof info.versionCode === 'number' && info.versionCode > 0 && typeof installed.versionCode === 'number' && installed.versionCode > 0) {
    return info.versionCode > installed.versionCode;
  }
  return isNewer(info.tag, installed.version);
}

export interface Installed {
  /** app.json version, "0.21" or "1.0.1". */
  version: string;
  /** The installed versionCode (base * 10 + ABI digit). */
  versionCode: number;
}

class CheckError extends Error {
  readonly kind: 'network' | 'status' | 'parse';
  constructor(kind: 'network' | 'status' | 'parse', message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface ParsedVersion {
  major: number;
  minor: number;
  /** 0 when the version has no third part: 1.1 and 1.1.0 are the same version. */
  patch: number;
  /** True for a dev or pull request build of this version, which is older than the release. */
  build?: boolean;
}

/** `^v(\d+)\.(\d+)(\.\d+)?$`. Anything else, such as `v0.21-beta`, is ignored. */
export function parseTag(tag: unknown): ParsedVersion | null {
  if (typeof tag !== 'string') return null;
  const m = /^v(\d+)\.(\d+)(?:\.(\d+))?$/.exec(tag);
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: m[3] === undefined ? 0 : Number(m[3]) } : null;
}

/**
 * app.json versions are `<major>.<minor>` or `<major>.<minor>.<patch>`. A dev or pull request build adds `-dev.<run>`
 * or `-pr.<run>` (plugins/withAbiSplits.js); `build` is then true, and the build counts as older than its own release.
 */
export function parseVersion(version: unknown): ParsedVersion | null {
  if (typeof version !== 'string') return null;
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?(-(?:dev|pr)\.\d+)?$/.exec(version);
  if (!m) return null;
  const parsed: ParsedVersion = { major: Number(m[1]), minor: Number(m[2]), patch: m[3] === undefined ? 0 : Number(m[3]) };
  if (m[4] !== undefined) parsed.build = true;
  return parsed;
}

/** True when the tag is greater than the installed version, comparing each part as a number (a missing part is 0). */
export function isNewer(tag: unknown, installedVersion: unknown): boolean {
  const t = parseTag(tag);
  const i = parseVersion(installedVersion);
  if (!t || !i) return false;
  if (t.major !== i.major) return t.major > i.major;
  if (t.minor !== i.minor) return t.minor > i.minor;
  if (t.patch !== i.patch) return t.patch > i.patch;
  // 1.4-dev.7 is older than 1.4: the release the build was cut for is the update.
  return i.build === true;
}

export function abiForVersionCode(versionCode: unknown): Abi | null {
  if (typeof versionCode !== 'number' || !Number.isInteger(versionCode) || versionCode < 0) return null;
  return ABI_BY_DIGIT[versionCode % 10] ?? null;
}

interface RawAsset {
  name?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
  size?: unknown;
}

/** The asset `Maglev-<tag>-<abi>.apk` with a `sha256:<64 hex>` digest, or null. */
function chooseAsset(
  assets: unknown,
  tag: string,
  abi: Abi | null,
): { apkUrl: string; sha256: string; size: number } | null {
  if (!abi || !Array.isArray(assets)) return null;
  const wanted = `Maglev-${tag}-${abi}.apk`;
  const a = (assets as RawAsset[]).find((x) => x && x.name === wanted);
  if (!a || typeof a.browser_download_url !== 'string') return null;
  const d = typeof a.digest === 'string' ? /^sha256:([0-9a-fA-F]{64})$/.exec(a.digest) : null;
  if (!d) return null;
  const size = typeof a.size === 'number' && a.size > 0 ? a.size : 0;
  return { apkUrl: a.browser_download_url, sha256: d[1].toLowerCase(), size };
}

/** Release JSON to `UpdateInfo`, or null when it is not newer, not a plain tag, or has no usable asset for this phone. */
export function parseRelease(json: unknown, installed: Installed): UpdateInfo | null {
  if (!json || typeof json !== 'object') return null;
  const r = json as Record<string, unknown>;
  if (r.draft === true || r.prerelease === true) return null;
  const tag = r.tag_name;
  if (typeof tag !== 'string' || !parseTag(tag) || !isNewer(tag, installed.version)) return null;
  const asset = chooseAsset(r.assets, tag, abiForVersionCode(installed.versionCode));
  if (!asset) return null;
  const notes = typeof r.body === 'string' ? r.body.slice(0, NOTES_MAX_CHARS) : '';
  return {
    version: tag.slice(1),
    tag,
    notes,
    pageUrl: typeof r.html_url === 'string' ? r.html_url : `https://github.com/Kaos599/Maglev/releases/tag/${tag}`,
    apkUrl: asset.apkUrl,
    sha256: asset.sha256,
    size: asset.size,
  };
}

/**
 * The highest release in a list that `parseRelease` would offer, or null. Drafts, prereleases, tags it can't read,
 * versions not newer than the installed one, and releases with no usable APK for this phone are skipped.
 */
export function pickRelease(list: readonly unknown[], installed: Installed): UpdateInfo | null {
  let best: UpdateInfo | null = null;
  for (const r of list) {
    const info = parseRelease(r, installed);
    if (info && (!best || isNewer(info.tag, best.version))) best = info;
  }
  return best;
}

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal; credentials?: 'omit' | 'same-origin' | 'include' }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * GET the recent releases and offer the newest one this phone can install. Throws [CheckError] on a network, status
 * or parse failure (a body that isn't a list counts as a parse failure); the caller shows only
 * "Couldn't check. Try again." and never the detail.
 */
export async function checkForUpdate(
  fetchImpl: FetchLike,
  installed: Installed,
  timeoutMs: number = CHECK_TIMEOUT_MS,
): Promise<UpdateInfo | null> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    let res;
    try {
      res = await fetchImpl(RELEASES_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Maglev/${installed.version}` },
        signal: controller?.signal,
        // Never send the browser's github.com cookies.
        credentials: 'omit',
      });
    } catch {
      throw new CheckError('network', 'request failed');
    }
    if (!res.ok) throw new CheckError('status', `status ${res.status}`);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new CheckError('parse', 'unreadable response');
    }
    if (!Array.isArray(json)) throw new CheckError('parse', 'not a list of releases');
    return pickRelease(json, installed);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Android's version number for an API level: 24 → "7", 27 → "8.1", 32 → "12L", 36 → "16". */
export function androidName(api: number): string {
  const names: Readonly<Record<number, string>> = {
    21: '5', 22: '5.1', 23: '6', 24: '7', 25: '7.1', 26: '8', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16',
  };
  return names[api] ?? (api > 36 ? String(api - 20) : String(api));
}

/** Release notes as plain text: markdown marks removed, trimmed, at most [max] characters. */
export function plainNotes(markdown: string, max = NOTES_MAX_CHARS): string {
  return markdown
    .replace(/\r\n?/g, '\n')
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/** Maker and model for the bug form, without repeating the maker when the model already starts with it ("motorola motorola edge"). */
export function deviceLabel(manufacturer: string | undefined, model: string | undefined): string {
  const make = (manufacturer ?? '').trim();
  const name = (model ?? '').trim();
  if (make && name.toLowerCase().startsWith(make.toLowerCase())) return name;
  return [make, name].filter(Boolean).join(' ');
}

/** The bug form with version and phone filled in. Every value is URL-encoded. */
export function buildIssueUrl(v: { version: string; android: string; device: string }): string {
  const q = [
    ['template', 'bug.yml'],
    ['version', v.version],
    ['android', v.android],
    ['device', v.device],
  ]
    .map(([k, val]) => `${k}=${encodeURIComponent(val)}`)
    .join('&');
  return `${ISSUES_URL}?${q}`;
}
