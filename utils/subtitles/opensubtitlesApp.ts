/**
 * App wiring for OpenSubtitles prefs & provider runtime hooks:
 * expo-sqlite kv for non-secret metadata, expo-secure-store for the API key and optional Bearer token.
 */
import { useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import { settingsStore } from 'maglev-engine';
import { kvGet, kvSet } from '../prefs/kv';
import { listSubtitleEntries } from '../lists/store';
import { createOpenSubtitlesPrefsStore, type OpenSubtitlesPrefs } from './opensubtitlesPrefs';
import { providerEnabled } from './providers';
import { openSubtitlesProvider, registerOpenSubtitlesRuntime, setOpenSubtitlesVersion } from './providers/opensubtitles';

export const openSubtitlesPrefs = createOpenSubtitlesPrefsStore(
  { getItem: kvGet, setItem: kvSet },
  {
    get: (name) => SecureStore.getItemAsync(name),
    set: (name, value) => SecureStore.setItemAsync(name, value),
    remove: (name) => SecureStore.deleteItemAsync(name),
  },
);

registerOpenSubtitlesRuntime({
  store: openSubtitlesPrefs,
  hasConsent: () => settingsStore.getSettings().subtitles.privacyAck,
  isSourceEnabled: () => {
    const sub = settingsStore.getSettings().subtitles;
    return sub.enabled && providerEnabled(openSubtitlesProvider, sub, listSubtitleEntries());
  },
});

setOpenSubtitlesVersion(Constants.expoConfig?.version ?? '');

void openSubtitlesPrefs.load();

const get = () => openSubtitlesPrefs.get();

export function useOpenSubtitlesPrefs(): OpenSubtitlesPrefs {
  return useSyncExternalStore(openSubtitlesPrefs.subscribe, get, get);
}
