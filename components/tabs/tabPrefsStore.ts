/** Tab prefs, persisted in the kv store (UI only: never sent to the engine) and read through a hook. */
import { useSyncExternalStore } from 'react';
import { kvGet, kvSet } from '../../utils/prefs/kv.ts';
import { defaultTabPrefs, migrateTabPrefs, normalizeTabPrefs, type TabPrefs } from './tabPrefs.ts';

const KEY = 'maglev.tabs.prefs.v1';
/** Set once the Browser-tab step has run (or was not needed), so a Browser the user hides later stays hidden. */
const MIGRATED_KEY = 'maglev.tabs.browserShown.v1';

let cache: TabPrefs | null = null;
const listeners = new Set<() => void>();

export function getTabPrefs(): TabPrefs {
  if (cache) return cache;
  let parsed: unknown = null;
  try {
    const raw = kvGet(KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    // Unreadable: use defaults for this session.
  }
  try {
    const migrated = kvGet(MIGRATED_KEY) === '1';
    if (parsed && !migrated) {
      cache = migrateTabPrefs(normalizeTabPrefs(parsed));
      kvSet(KEY, JSON.stringify(cache));
    } else {
      cache = parsed ? normalizeTabPrefs(parsed) : defaultTabPrefs();
    }
    // A new install starts with Browser on already; saved prefs just got it. Either way it never runs again.
    if (!migrated) kvSet(MIGRATED_KEY, '1');
  } catch {
    cache ??= parsed ? normalizeTabPrefs(parsed) : defaultTabPrefs();
  }
  return cache;
}

export function setTabPrefs(next: TabPrefs | ((prev: TabPrefs) => TabPrefs)): void {
  const value = normalizeTabPrefs(typeof next === 'function' ? next(getTabPrefs()) : next);
  cache = value;
  try {
    kvSet(KEY, JSON.stringify(value));
    kvSet(MIGRATED_KEY, '1');
  } catch {
    // Kept in memory only.
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useTabPrefs(): TabPrefs {
  return useSyncExternalStore(subscribe, getTabPrefs, getTabPrefs);
}
