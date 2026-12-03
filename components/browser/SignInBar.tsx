import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { signInCopy } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { Button } from '../ui';

export interface SignInBarProps {
  /** Private browsing is on: a muted line says this tab is not private, so the sign-in stays. */
  privateOn: boolean;
  /** True while the answer to the tap is pending, so a second tap does nothing. */
  busy: boolean;
  /** The tap: the screen records the sign-in, closes the sign-in tabs and goes back to where it was opened. */
  onDone(): void;
}

/**
 * The fixed bar at the bottom of a sign-in tab and of any pop-up it opened. It stays while the person moves between the
 * site's pages, because the sign-in page is not the page they came for and nothing else tells them how to get back.
 */
export function SignInBar({ privateOn, busy, onDone }: SignInBarProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={styles.bar}>
      {privateOn ? <Text style={styles.line}>{signInCopy.tabNotPrivate}</Text> : null}
      <Button
        label={signInCopy.tabBar}
        fullWidth
        loading={busy}
        onPress={() => {
          haptic('tap');
          onDone();
        }}
      />
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    bar: {
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      backgroundColor: c.surface,
      borderTopWidth: 1,
      borderTopColor: c.border,
    },
    line: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
  });
