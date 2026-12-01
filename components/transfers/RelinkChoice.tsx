import React from 'react';
import { StyleSheet, View } from 'react-native';
import { spacing } from '../../constants/theme';
import { Banner, Button } from '../ui';
import { RELINK } from './relink';

/**
 * The choice after a paused download was given a link to another file, or to one the server can't continue:
 * nothing has changed yet. Keep the old link closes it; Start over with this link downloads from 0 on the new link.
 * The download page and the browser's download sheet both show it.
 */
export function RelinkChoice({ message, busy, onKeep, onStartOver }: { message: string; busy: boolean; onKeep: () => void; onStartOver: () => void }) {
  return (
    <View style={styles.box} testID="relink-choice">
      <Banner tone="warning" title={message} body={RELINK.choiceBody} />
      <Button label={RELINK.keepOld} variant="secondary" fullWidth disabled={busy} onPress={onKeep} />
      <Button label={RELINK.startOver} icon="retry" variant="danger" fullWidth loading={busy} onPress={onStartOver} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
});
