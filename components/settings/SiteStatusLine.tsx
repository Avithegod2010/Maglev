import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { PixelIcon } from '../PixelIcon';

/** A site's status word with its icon: a check for a good state, the warning icon and the warning colour otherwise. */
export function SiteStatusLine({ label, warning }: { label: string; warning: boolean }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const tint = warning ? colors.warning : colors.accentText;
  return (
    <View style={s.row}>
      <PixelIcon name={warning ? 'warning' : 'check'} size={16} color={tint} />
      <Text style={[s.text, { color: tint }]}>{label}</Text>
    </View>
  );
}

const makeStyles = (_c: ThemeColors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: 2 },
    text: { ...type.body, fontSize: type.size.sm },
  });
