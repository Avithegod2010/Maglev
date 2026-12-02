import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { maglevEngine } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { useSettings } from '../../context/SettingsContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { notices, sortByTypeCopy } from '../../constants/copy';
import { pickFolderForThisDownload } from '../../utils/downloadFolder';
import { buildSavePreview } from '../../utils/sortDestination';
import { Button } from '../ui';

/**
 * "Save to · Change" for a single download sheet: uses `pickFolder()` so it only sets this download's
 * folder and leaves the user's default folder untouched.
 */
export function SaveToRow({
  folderLabel: controlledLabel,
  onPickFolder,
  previewFolder = null,
  disabled,
  onError,
}: {
  folderLabel?: string | null;
  onPickFolder?: (picked: { path: string; label: string } | null) => void;
  previewFolder?: string | null;
  disabled?: boolean;
  onError?: (message: string) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { defaultStoragePath, storageStatus } = useMaglevEngine();
  const { settings } = useSettings();
  const [internalLabel, setInternalLabel] = useState<string | null>(null);
  const label = controlledLabel !== undefined ? controlledLabel : internalLabel;

  const change = async () => {
    haptic('tap');
    try {
      const res = await pickFolderForThisDownload(() => maglevEngine.pickFolder());
      if (res.kind === 'cancelled') return;
      if (res.kind === 'unsupported') {
        onError?.(notices.inline.folderNotDirect);
        return;
      }
      setInternalLabel(res.label);
      onPickFolder?.({ path: res.path, label: res.label });
    } catch {
      onError?.(notices.inline.folderPickerFailed);
    }
  };

  const preview = buildSavePreview({
    sortEnabled: settings.storage.sortByType.enabled,
    customFolderLabel: label,
    customNote: sortByTypeCopy.preview.oneDownloadCustom,
    isStagingRoot: settings.downloadFolder?.mode === 'staging',
    previewFolder,
    storageStatus,
    rootDisplay: settings.downloadFolder?.displayName ?? defaultStoragePath,
  });

  return (
    <View style={styles.row}>
      <View style={styles.text}>
        <Text style={styles.meta}>Save to</Text>
        <Text style={styles.dest} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={`Save to ${preview.destination}`}>
          {preview.destination}
        </Text>
        {label != null || preview.note ? (
          <Text style={styles.meta}>{label != null ? sortByTypeCopy.preview.oneDownloadCustom : preview.note}</Text>
        ) : null}
      </View>
      <Button label="Change" variant="secondary" disabled={disabled} onPress={() => void change()} />
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      padding: spacing.md,
      minHeight: touch.min,
    },
    text: { flex: 1 },
    meta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    dest: { ...type.mono, fontSize: type.size.md, color: c.text, marginTop: 2 },
  });
