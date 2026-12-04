/**
 * What the Debrid services page and the Settings row show about each account, and the small engine calls behind them.
 * The key never reaches this file: `debridAccounts()` answers names, plan and state only.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { maglevEngine } from 'maglev-engine';
import type { DebridAccount, DebridPhase, DebridService } from 'maglev-engine';
import { debridSettingsCopy as copy } from '../constants/debridSettingsCopy';
import { DEBRID_NAMES } from './debridCopy';

/** The services the UI offers, in this order. All are marked Experimental (`DEBRID_EXPERIMENTAL`). */
export const DEBRID_SERVICES: readonly DebridService[] = ['torbox', 'alldebrid', 'realdebrid', 'offcloud'];

/**
 * True for a connected TorBox account on its Free plan: TorBox refuses every app call from it except the cache check,
 * so Maglev never offers it. The account stays connected.
 */
export function isFreeTorBox(a: Pick<DebridAccount, 'service' | 'connected' | 'plan'>): boolean {
  return a.service === 'torbox' && a.connected && a.plan === 'free';
}

/** The services Add torrent can send to right now: shown, connected, not signed out, and not a plan apps can't use. */
export function usableServices(accounts: readonly DebridAccount[]): DebridService[] {
  return DEBRID_SERVICES.filter((s) => accounts.some((a) => a.service === s && a.connected && a.state === 'ok' && !isFreeTorBox(a)));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "3 Jan 2027". Written out, so it reads the same on every phone and in every test. */
export function formatPremiumDate(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "Premium until 3 Jan 2027", "Free plan", "Trial", or null when the service did not say. */
export function planText(a: Pick<DebridAccount, 'plan' | 'premiumUntil' | 'isTrial'>): string | null {
  if (a.isTrial) return copy.planTrial;
  if (a.plan === 'free') return copy.planFree;
  if (a.plan === 'paid') return a.premiumUntil ? copy.premiumUntil(formatPremiumDate(a.premiumUntil)) : copy.planPremium;
  return null;
}

/** A service's line in the picker sheet: "Connected · Free plan". */
export function sheetSubtitle(a: DebridAccount): string {
  return ['Connected', planText(a)].filter(Boolean).join(' · ');
}

/** The subtitle of a service's row. */
export function serviceSubtitle(a: DebridAccount): { text: string; danger: boolean } {
  if (!a.connected) return { text: copy.notConnected, danger: false };
  if (a.state === 'sign_in') return { text: copy.signedOut, danger: true };
  return { text: copy.connectedAs(a.name, planText(a)), danger: false };
}

/** The value on the Settings row: "Off" (switch off or nothing connected), "TorBox", "TorBox, AllDebrid", or "Sign in again" when an account is marked bad. */
export function hubValue(accounts: readonly DebridAccount[], enabled = true): string {
  if (!enabled) return copy.hubOff;
  const on = accounts.filter((a) => a.connected);
  if (on.some((a) => a.state === 'sign_in')) return copy.hubSignIn;
  return on.length ? on.map((a) => DEBRID_NAMES[a.service]).join(', ') : copy.hubOff;
}

const ACTIVE: ReadonlySet<DebridPhase> = new Set(['checking', 'adding', 'ask', 'limit', 'cloud', 'choose', 'ready', 'downloading']);

/** How many torrents sent to the service are still going, which is what Disconnect stops. */
export async function activeJobCount(service: DebridService): Promise<number> {
  const res = await maglevEngine.listTorrents();
  if (!res.ok) return 0;
  return (res.debridJobs ?? []).filter((j) => j.service === service && ACTIVE.has(j.phase)).length;
}

/** Account details are asked of the service when the page opens, at most this often (a Free TorBox plan is always asked). */
const REFRESH_EVERY_MS = 10 * 60 * 1000;
const lastRefresh = new Map<DebridService, number>();

/**
 * The accounts as Kotlin saved them (no network). `refresh` asks each connected service for fresh details, at most once
 * every 10 minutes, and reloads. Nothing here calls a service while no account is connected.
 */
export function useDebridAccounts(): {
  accounts: DebridAccount[];
  loaded: boolean;
  /** The last read failed: `accounts` is empty because nothing is known, not because nothing is connected. */
  failed: boolean;
  reload: () => Promise<void>;
  refresh: () => Promise<void>;
} {
  const [accounts, setAccounts] = useState<DebridAccount[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const reload = useCallback(async () => {
    const res = await maglevEngine.debridAccounts();
    if (!alive.current) return;
    setAccounts(res.ok ? res.accounts.filter((a) => DEBRID_SERVICES.includes(a.service)) : []);
    setFailed(!res.ok);
    setLoaded(true);
  }, []);
  const refresh = useCallback(async () => {
    const res = await maglevEngine.debridAccounts();
    if (!res.ok) return;
    const now = Date.now();
    // A Free TorBox account is read every time: an upgrade has to lift the gate as soon as the page is opened again.
    const due = res.accounts.filter(
      (a) => DEBRID_SERVICES.includes(a.service) && a.connected && (isFreeTorBox(a) || now - (lastRefresh.get(a.service) ?? 0) > REFRESH_EVERY_MS),
    );
    // Only an answer counts: a refresh that failed on the network is tried again the next time the page opens.
    await Promise.all(
      due.map(async (a) => {
        const r = await maglevEngine.debridRefreshAccount(a.service);
        if (r.ok) lastRefresh.set(a.service, now);
      }),
    );
    await reload();
  }, [reload]);
  return { accounts, loaded, failed, reload, refresh };
}
