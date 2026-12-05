import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { siteSheetCopy as copy } from '../../constants/copy';
import { radius, spacing, type, type ThemeColors } from '../../constants/theme';
import { useTheme } from '../../context/ThemeContext';
import { redirectRows, type BlockedRedirect } from '../../utils/browser/blockedRedirects';
import { Button, ListRow } from '../ui';

interface BlockedRedirectChoicesProps {
  attempts: readonly BlockedRedirect[];
  onOpen: (attempt: BlockedRedirect) => void;
}

export function BlockedRedirectChoices({ attempts, onOpen }: BlockedRedirectChoicesProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [selection, setSelection] = useState(() => attempts.length === 1 ? attempts[0] : undefined);
  const selected = selection && attempts.includes(selection)
    ? selection
    : attempts.length === 1 ? attempts[0] : undefined;

  return (
    <View style={styles.section}>
      <Text style={styles.heading} accessibilityRole="header">{copy.redirectChoices}</Text>
      <View style={styles.list}>
        {redirectRows(attempts, copy.redirectApp).map(({ attempt, key, title, detail, source }) => {
          const isSelected = attempt === selected;
          const canOpen = attempt.canOpenOnce;
          const subtitle = [detail, source && copy.redirectFrom.replace('{host}', () => source), !canOpen && copy.redirectUnavailable]
            .filter(Boolean).join(' · ');
          return (
            <View key={key}>
              <ListRow
                title={title}
                subtitle={subtitle || undefined}
                onPress={canOpen ? () => setSelection(attempt) : undefined}
                selected={canOpen ? isSelected : undefined}
              />
              {canOpen && isSelected ? (
                <View style={styles.actions}>
                  <Button label={copy.redirectOpenOnce} variant="secondary" onPress={() => onOpen(attempt)} />
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  section: { paddingHorizontal: spacing.lg, gap: spacing.xs },
  heading: { ...type.heading, fontSize: type.size.sm, color: colors.textMuted },
  list: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md },
  actions: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, alignItems: 'flex-start' },
});
