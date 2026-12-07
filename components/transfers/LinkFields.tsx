import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { Button, TextField } from '../ui';
import { RELINK } from './relink';
import { recognisedLink } from '../../utils/linkRecognised';
import { recognisedCopy } from '../../constants/copy';

/**
 * The paste field and its buttons, the one form for a new link. The Change link sheet shows it, and so does a
 * download page that needs a new link. Paste fills the field; Use this link checks it with the server.
 */
export function LinkFields({
  value,
  error,
  busy,
  canFromPage,
  onChangeText,
  onPaste,
  onUse,
  onFromPage,
  onSurface = false,
}: {
  value: string;
  error?: string | null;
  /** Maglev is asking the server about the link. */
  busy: boolean;
  canFromPage: boolean;
  onChangeText: (text: string) => void;
  onPaste: () => void;
  onUse: () => void;
  onFromPage: () => void;
  /** The form sits on a sheet's surface: the field fills with the background so it stays visible. */
  onSurface?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // The same "Recognised: …" line as Add a link, so a new link is read back the same way wherever it is typed.
  const recognised = recognisedLink(value);
  return (
    <View style={styles.stack}>
      <TextField
        label={RELINK.fieldLabel}
        value={value}
        onChangeText={onChangeText}
        placeholder="https://…"
        mono
        onSurface={onSurface}
        editable={!busy}
        returnKeyType="go"
        onSubmitEditing={() => {
          if (!busy && value.trim()) onUse();
        }}
        error={error ?? undefined}
        help={recognised ? recognisedCopy.line(recognised) : undefined}
        accessibilityLabel={RELINK.fieldLabel}
        trailing={<Button label={RELINK.pasteLabel} icon="clipboard" variant="ghost" disabled={busy} onPress={onPaste} testID="link-paste" />}
      />
      {busy ? (
        <Text style={styles.checking} accessibilityLiveRegion="polite">
          {RELINK.checking}
        </Text>
      ) : null}
      <Button label={RELINK.use} fullWidth loading={busy} disabled={!value.trim() || busy} onPress={onUse} testID="link-use" />
      {canFromPage ? <Button label={RELINK.fromPage} icon="external" variant="secondary" fullWidth disabled={busy} onPress={onFromPage} testID="link-from-page" /> : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    stack: { gap: spacing.sm },
    checking: { ...type.body, fontSize: type.size.md, color: c.textMuted },
  });
