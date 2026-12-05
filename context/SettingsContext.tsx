import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import {
  DEFAULT_SETTINGS,
  MaglevSettings,
  SpeedPreset,
  ThemeMode,
  maglevEngine,
  setOpenLinks,
  settingsStore,
} from 'maglev-engine';
import { kvGet, kvSet } from '../utils/prefs/kv';
import { getBrowserPrefs, subscribeBrowserPrefs } from '../utils/prefs/browser';
import { getLinkDownloadPrefs, subscribeLinkDownloadPrefs } from '../utils/prefs/linkDownloads';

interface SettingsContextType {
  settings: MaglevSettings;
  theme: ThemeMode;
  isOledBlack: boolean;
  updateSettings: (updater: Partial<MaglevSettings> | ((prev: MaglevSettings) => Partial<MaglevSettings>)) => void;
  resetSettings: () => void;
  setSpeedPreset: (type: 'download' | 'upload', preset: SpeedPreset, customBps?: number) => void;
  loadIpFilter: (content: string) => Promise<number>;
}

const SettingsContext = createContext<SettingsContextType | null>(null);

const WIFI_DEFAULT_KEY = 'maglev.defaults.wifiOnly.v1';

/**
 * A fresh install defaults to Wi-Fi only. This runs once.
 * Anyone who already finished onboarding keeps their value; nothing changes silently.
 */
function readSettingsWithFreshDefaults(): MaglevSettings {
  const current = settingsStore.getSettings();
  if (kvGet(WIFI_DEFAULT_KEY)) return current;
  kvSet(WIFI_DEFAULT_KEY, '1');
  if (current.onboarded || current.network.wifiOnly) return current;
  return settingsStore.updateSettings({ network: { ...current.network, wifiOnly: true } });
}

export const SettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<MaglevSettings>(readSettingsWithFreshDefaults);

  useEffect(() => {
    // Subscribe to store updates (< 1ms dispatch)
    const unsubscribe = settingsStore.subscribe((newSettings) => {
      setSettings(newSettings);
      maglevEngine.applySettings(newSettings);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    // The Video sites defaults live with the browser's prefs (the stream sheet reads the quality too) and set what
    // the Quick card for a shared video link does, which Kotlin reads with no JS running: send them now and on every change.
    const push = () => {
      const p = getBrowserPrefs();
      void maglevEngine.setVideoSitePrefs(p.streamQuality, p.videoType, p.soundLanguage, {
        audioQuality: p.audioQuality,
        audioFormat: p.audioFormat,
        mp3Bitrate: p.mp3Bitrate,
        shareAction: p.shareAction,
      });
    };
    push();
    return subscribeBrowserPrefs(push);
  }, []);

  useEffect(() => {
    // "Open links from other apps" is a manifest alias that Android keeps, so it must be put in line with the pref at start
    // and whenever the pref changes, whoever changed it: the switch, or a backup restored in this session (or after a
    // reinstall, which brings the alias back on). The native side skips a call that would change nothing.
    let sent: boolean | null = null;
    const push = () => {
      const on = getBrowserPrefs().openLinksFromApps;
      if (on === sent) return;
      sent = on;
      if (!setOpenLinks(on)) sent = null; // try again on the next change
    };
    push();
    return subscribeBrowserPrefs(push);
  }, []);

  useEffect(() => {
    // The Parts and Video stream chunks settings are also the default for every download added with no count of its own (Quick card, playlists,
    // feeds), and Kotlin adds those with no JS running: send it now and on every change.
    const push = () => {
      const p = getLinkDownloadPrefs();
      void maglevEngine.setDownloadParts(p.downloadParts);
      void maglevEngine.setStreamChunks(p.streamChunks);
    };
    push();
    return subscribeLinkDownloadPrefs(push);
  }, []);

  // A build from before the "Use debrid" switch may already have an account connected: for those users it starts on. Once
  // decided it is never asked again; an unreadable answer leaves it undecided (off) until the next start.
  const debridUndecided = settings.debrid.enabled === null;
  useEffect(() => {
    if (!debridUndecided) return;
    let alive = true;
    void maglevEngine.debridAccounts().then((res) => {
      if (!alive || !res.ok) return;
      const connected = res.accounts.some((a) => a.connected);
      settingsStore.updateSettings((prev) => (prev.debrid.enabled === null ? { debrid: { ...prev.debrid, enabled: connected } } : {}));
    });
    return () => {
      alive = false;
    };
  }, [debridUndecided]);

  const updateSettings = useCallback(
    (updater: Partial<MaglevSettings> | ((prev: MaglevSettings) => Partial<MaglevSettings>)) => {
      const updated = settingsStore.updateSettings(updater);
      setSettings(updated);
    },
    []
  );

  const resetSettings = useCallback(() => {
    const reset = settingsStore.resetToDefaults();
    setSettings(reset);
  }, []);

  const setSpeedPreset = useCallback(
    (type: 'download' | 'upload', preset: SpeedPreset, customBps?: number) => {
      settingsStore.updateSettings((prev) => {
        if (type === 'download') {
          return {
            bandwidth: {
              ...prev.bandwidth,
              downloadPreset: preset,
              downloadLimitBytesPerSec: preset === 'CUSTOM' ? (customBps || 0) : 0,
            },
          };
        } else {
          return {
            bandwidth: {
              ...prev.bandwidth,
              uploadPreset: preset,
              uploadLimitBytesPerSec: preset === 'CUSTOM' ? (customBps || 0) : 0,
            },
          };
        }
      });
    },
    []
  );

  const loadIpFilter = useCallback(async (content: string) => {
    return await maglevEngine.loadIpFilterDat(content);
  }, []);

  const theme = settings.appearance.theme;
  const isOledBlack = theme === 'PURE_OLED';

  const contextValue = useMemo(
    () => ({
      settings,
      theme,
      isOledBlack,
      updateSettings,
      resetSettings,
      setSpeedPreset,
      loadIpFilter,
    }),
    [settings, theme, isOledBlack, updateSettings, resetSettings, setSpeedPreset, loadIpFilter]
  );

  return <SettingsContext.Provider value={contextValue}>{children}</SettingsContext.Provider>;
};

export function useSettings(): SettingsContextType {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return ctx;
}
