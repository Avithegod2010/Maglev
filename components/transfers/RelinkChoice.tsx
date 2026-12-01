import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { spacing, type } from '../../constants/theme';
import { Banner, Button } from '../ui';
import { RELINK } from './relink';

/**
 * The choice after a paused download was given a link to another file, or to one the server can't continue:
 * nothing has changed yet. Keep the old link closes it; Start over with this link downloads from 0 on the new link.
 * The download page and the browser's download sheet both show it.
 */
export function RelinkChoice({ message, link, busy, onKeep, onStartOver }: { message: string; /** The link Start over takes, shown so it is the one you see. */ link: string; busy: boolean; onKeep: () => void; onStartOver: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={styles.box} testID="relink-choice">
      <Banner tone="warning" title={message} body={RELINK.choiceBody} />
      <Text style={[styles.link, { color: colors.textMuted }]} numberOfLines={2} selectable>
        {link}
      </Text>
      <Button label={RELINK.keepOld} variant="secondary" fullWidth disabled={busy} onPress={onKeep} />
      <Button label={RELINK.startOver} icon="retry" variant="danger" fullWidth loading={busy} onPress={onStartOver} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
  link: { ...type.mono, fontSize: type.size.sm },
});
