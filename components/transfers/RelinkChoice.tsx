import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { Banner, Button } from '../ui';
import { RELINK, linkReadout } from './relink';

/**
 * The choice after a paused download was given a link to another file, or to one the server can't continue:
 * nothing has changed yet. Keep the old link closes it; Start over with this link downloads from 0 on the new link.
 * The new link shows as its host and file name only, never its query string, which can carry a sign-in token.
 * The Change link sheet and the browser's download sheet both show it.
 */
export function RelinkChoice({ message, link, busy, onKeep, onStartOver }: { message: string; /** The link Start over takes, shown as host and file name so it is the one you see. */ link: string; busy: boolean; onKeep: () => void; onStartOver: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { host, file } = linkReadout(link);
  return (
    <View style={styles.box} testID="relink-choice">
      <Banner tone="warning" title={message} body={RELINK.choiceBody} />
      <View>
        <Text style={styles.label}>{RELINK.newLink}</Text>
        <View style={styles.readout} accessible accessibilityLabel={`${RELINK.newLink}, ${host}${file ? `, ${file}` : ''}`}>
          <Text style={styles.host} numberOfLines={1}>
            {host}
          </Text>
          {file ? (
            <Text style={styles.file} numberOfLines={2}>
              {file}
            </Text>
          ) : null}
        </View>
      </View>
      <Button label={RELINK.keepOld} variant="secondary" fullWidth disabled={busy} onPress={onKeep} />
      <Button label={RELINK.startOver} icon="retry" variant="danger" fullWidth loading={busy} onPress={onStartOver} />
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    box: { gap: spacing.sm },
    label: { ...type.bodyStrong, fontSize: type.size.sm, color: c.text, marginBottom: spacing.xs },
    readout: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
    host: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    file: { ...type.mono, fontSize: type.size.md, color: c.text },
  });
