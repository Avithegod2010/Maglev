import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { IconButton, Toggle } from '../ui';
import { FocusAnchor, rowKey } from './settingsFocus';

/** One part of the row's last line, with its own colour: `danger` for a failure, `download` for a fetch in progress. */
export type FilterMetaPart = { text: string; tone?: 'danger' | 'download' };

export interface FilterListRowProps {
  name: string;
  /** One plain line on what the list blocks, or a region's country codes. Left out when there is nothing to say. */
  line?: string;
  /** "Updated 3 h ago", "Downloading", or a failure. Mono, like other telemetry. */
  meta?: FilterMetaPart[];
  on: boolean;
  onToggle: (on: boolean) => void;
  /** An address added before 1.4 can be removed. */
  onRemove?: () => void;
  removeLabel?: string;
}

/**
 * A filter list on Settings › Filter lists: name, one line, "Updated", and its switch. Three lines, which ListRow
 * doesn't do, so it is its own row; it wraps itself in FocusAnchor by name like ListRow, so Settings search lands on it.
 */
export function FilterListRow({ name, line, meta, on, onToggle, onRemove, removeLabel }: FilterListRowProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  return (
    <FocusAnchor anchorKey={rowKey(name)}>
      <View style={s.row}>
        <View style={s.text}>
          <Text style={s.name} numberOfLines={1}>
            {name}
          </Text>
          {line ? <Text style={s.line}>{line}</Text> : null}
          {meta && meta.length ? (
            <Text style={s.meta}>
              {meta.map((p, i) => (
                <Text key={i} style={p.tone === 'danger' ? s.danger : p.tone === 'download' ? s.download : undefined}>
                  {i > 0 ? ' · ' : ''}
                  {p.text}
                </Text>
              ))}
            </Text>
          ) : null}
        </View>
        {onRemove ? <IconButton icon="close" accessibilityLabel={removeLabel ?? name} onPress={onRemove} /> : null}
        <Toggle value={on} onValueChange={onToggle} accessibilityLabel={name} />
      </View>
    </FocusAnchor>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    row: {
      minHeight: 72,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    text: { flex: 1 },
    name: { ...type.body, fontSize: type.size.lg, color: c.text },
    line: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    meta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted, marginTop: 4 },
    danger: { color: c.danger },
    download: { color: c.download },
  });
