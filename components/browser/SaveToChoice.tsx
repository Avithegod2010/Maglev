import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { useSettings } from '../../context/SettingsContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { saveTo } from '../../constants/copy';
import { Chip, TextField } from '../ui';
import { friendlyPath } from '../settings/SettingsParts';
import { buildSavePreview } from '../../utils/sortDestination';
import { saveFolder, subfolderName } from './saveTo';

/**
 * "Save to" for one download. The default folder, or a subfolder of the default root. The choice goes to
 * `startDownload` as `folder` and never touches the engine's target, so the next download is not affected.
 * `value` is null for the default folder, else the typed subfolder name.
 */
export function SaveToChoice({
  value,
  onChange,
  root,
  previewFolder = null,
  disabled,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
  root: string;
  previewFolder?: string | null;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { defaultStoragePath, storageStatus } = useMaglevEngine();
  const { settings } = useSettings();
  const sortEnabled = settings.storage.sortByType.enabled;
  const folder = value != null ? saveFolder(root, value) : null;
  const preview = buildSavePreview({
    sortEnabled: sortEnabled && value == null,
    customFolderLabel: null,
    isStagingRoot: settings.downloadFolder?.mode === 'staging',
    previewFolder,
    storageStatus,
    rootDisplay: settings.downloadFolder?.displayName ?? defaultStoragePath,
  });
  const shown = value != null ? friendlyPath(folder ?? root) : preview.destination;
  const noteText = value != null ? saveTo.onlyThis : (preview.note ?? saveTo.onlyThis);
  return (
    <View style={styles.box}>
      <Text style={styles.meta}>{saveTo.title}</Text>
      <Text style={styles.dest} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={`${saveTo.title} ${shown}`}>
        {shown}
      </Text>
      <View style={styles.chips} accessibilityRole="radiogroup">
        <Chip label={saveTo.defaultFolder} role="radio" selected={value == null} disabled={disabled} onPress={() => onChange(null)} />
        <Chip label={saveTo.subfolder} role="radio" selected={value != null} disabled={disabled} onPress={() => onChange(value ?? '')} />
      </View>
      {value != null ? (
        <TextField
          onSurface
          value={value}
          onChangeText={(t) => onChange(t.replace(/[\\/]/g, ''))}
          onBlur={() => onChange(subfolderName(value))}
          editable={!disabled}
          placeholder={saveTo.namePlaceholder}
          mono
          maxLength={64}
          accessibilityLabel={saveTo.namePlaceholder}
        />
      ) : null}
      <Text style={styles.meta}>{noteText}</Text>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    box: { gap: spacing.xs, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: spacing.md },
    meta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    dest: { ...type.mono, fontSize: type.size.md, color: c.text },
    chips: { flexDirection: 'row', gap: spacing.sm, marginVertical: spacing.xs },
  });
