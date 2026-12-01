// The daily background filter list job lives in Kotlin (WorkManager) and runs with Maglev closed, so it can't read the
// app's settings. This hands it the on/off switch; which lists are on reaches native through utils/filters.
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

let Native: { listsConfigure?: (enabled: boolean) => Promise<unknown> } | null = null;
try {
  Native = Platform.OS === 'android' ? requireOptionalNativeModule('MaglevEngine') : null;
} catch {
  Native = null;
}

/** Schedules (on) or cancels (off) the daily job. Never throws; the next app start sends it again. */
export async function configureListWork(enabled: boolean): Promise<void> {
  try {
    if (typeof Native?.listsConfigure === 'function') await Native.listsConfigure(enabled);
  } catch {
    // Applied again at the next start or change.
  }
}
