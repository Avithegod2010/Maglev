import { AccessibilityInfo, Platform } from 'react-native';
import { BATCH_UNDO_BASE_MS, setRecommendedUndoTimeout } from './undoWindow';

/** Reads Android's accessibility timeout for the batch Undo window. Quiet when the platform can't say. */
export async function refreshBatchUndoTimeout(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    setRecommendedUndoTimeout(await AccessibilityInfo.getRecommendedTimeoutMillis(BATCH_UNDO_BASE_MS));
  } catch {
    setRecommendedUndoTimeout(null);
  }
}
