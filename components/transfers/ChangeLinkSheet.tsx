import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { Button, Sheet } from '../ui';
import { useCopied } from '../motion';
import { copiedCopy } from '../../constants/copy';
import { LinkFields } from './LinkFields';
import { RelinkChoice } from './RelinkChoice';
import { RELINK } from './relink';

/**
 * The Change link sheet on a download's page. One sheet for the whole job, so the page never grows: the current
 * link with Copy link, then the paste form, and when the engine says the new link is another file (or can't continue)
 * the choice takes the form's place. `pausedWhile` says Maglev paused the download for this, and that closing the
 * sheet runs it again.
 */
export function ChangeLinkSheet({
  visible,
  host,
  pausedWhile,
  value,
  error,
  busy,
  canFromPage,
  choice,
  onClose,
  onChangeText,
  onPaste,
  onUse,
  onFromPage,
  onCopy,
  onStartOver,
}: {
  visible: boolean;
  host: string;
  pausedWhile: boolean;
  value: string;
  error: string | null;
  busy: boolean;
  canFromPage: boolean;
  choice: { message: string; url: string } | null;
  /** Cancel, the backdrop, Back and Keep the old link all end here. */
  onClose: () => void;
  onChangeText: (text: string) => void;
  onPaste: () => void;
  onUse: () => void;
  onFromPage: () => void;
  /** Resolves true when the link is on the clipboard: the button then shows its check instead of a toast. */
  onCopy: () => Promise<boolean>;
  onStartOver: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [copied, flashCopied] = useCopied();
  return (
    <Sheet visible={visible} onClose={onClose} title={RELINK.sheetTitle} subtitle={pausedWhile ? RELINK.pausedWhile : undefined} stableHeight testID="change-link-sheet">
      <View style={styles.stack}>
        {choice ? null : (
          <View style={styles.current} accessible={false}>
            <View style={styles.currentText}>
              <Text style={styles.currentLabel}>{RELINK.currentLink}</Text>
              <Text style={styles.currentHost} numberOfLines={1}>
                {host}
              </Text>
            </View>
            <Button
              label={RELINK.copyLink}
              icon={copied ? 'check' : 'copy'}
              variant="secondary"
              disabled={busy}
              onPress={() => void onCopy().then((ok) => ok && flashCopied(copiedCopy.link))}
              testID="link-copy"
            />
          </View>
        )}
        {choice ? (
          <RelinkChoice message={choice.message} link={choice.url} busy={busy} onKeep={onClose} onStartOver={onStartOver} />
        ) : (
          <>
            <LinkFields onSurface value={value} error={error} busy={busy} canFromPage={canFromPage} onChangeText={onChangeText} onPaste={onPaste} onUse={onUse} onFromPage={onFromPage} />
            <Button label="Cancel" variant="ghost" fullWidth disabled={busy} onPress={onClose} />
          </>
        )}
      </View>
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    stack: { gap: spacing.md },
    current: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: c.bg,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      paddingLeft: spacing.md,
      paddingRight: spacing.sm,
      paddingVertical: spacing.sm,
    },
    currentText: { flex: 1, minWidth: 0 },
    currentLabel: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    currentHost: { ...type.body, fontSize: type.size.md, color: c.text },
  });
