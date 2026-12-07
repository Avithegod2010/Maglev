/**
 * The two Stats privacy sheets: What Stats keeps (what is stored, for how long, and the Forget history button) and the
 * confirm that does the forgetting. Forgetting never touches downloaded files or the transfer list.
 */
import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { statsCopy as C, notices } from '../../constants/copy';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { useEngineActions } from '../../context/EngineContext';
import { Button, Sheet } from '../ui';
import { useStatsStyles } from './cards';
import { forgetHistory } from '../../utils/stats';

export function PrivacySheets({ privacy, onClosePrivacy, onOpenForget, forget, onCloseForget }: {
  privacy: boolean;
  onClosePrivacy: () => void;
  onOpenForget: () => void;
  forget: boolean;
  onCloseForget: () => void;
}) {
  const { s, colors } = useStatsStyles();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useEngineActions();
  const [busy, setBusy] = useState(false);
  const p = C.privacy;
  const row = (r: { title: string; keep: string; what: string }) => (
    <View key={r.title} style={[styles.row, { borderTopColor: colors.border }]} accessible accessibilityLabel={`${r.title}. ${r.keep}. ${r.what}`}>
      <View style={styles.rowTop}>
        <Text style={[styles.rowTitle, { color: colors.text }]}>{r.title}</Text>
        <Text style={s.cap}>{r.keep}</Text>
      </View>
      <Text style={s.cap}>{r.what}</Text>
    </View>
  );
  const doForget = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await forgetHistory();
      showNotice({ message: notices.statsForgotten }, 4000);
    } catch {
      showNotice({ message: notices.statsForgetFailed });
    } finally {
      setBusy(false);
      onCloseForget();
    }
  };
  return (
    <>
      <Sheet visible={privacy} onClose={onClosePrivacy} title={p.title}>
        {row(p.rows)}
        {row(p.days)}
        {row(p.months)}
        <Text style={[s.cap, styles.note]}>{p.names}</Text>
        <Text style={[s.cap, styles.note]}>{p.never}</Text>
        <Text style={[s.cap, styles.note]}>{p.backup}</Text>
        <View style={styles.actions}>
          <Button
            label={p.forget}
            variant="danger"
            fullWidth
            onPress={() => {
              onClosePrivacy();
              onOpenForget();
            }}
          />
          <Button label={p.close} variant="ghost" fullWidth onPress={onClosePrivacy} />
        </View>
      </Sheet>
      <Sheet visible={forget} onClose={onCloseForget} title={C.forget.title}>
        <Text style={s.cap}>{C.forget.body}</Text>
        <View style={styles.actions}>
          <Button label={C.forget.confirm} variant="dangerFilled" fullWidth disabled={busy} onPress={doForget} />
          <Button label={C.forget.cancel} variant="ghost" fullWidth onPress={onCloseForget} />
        </View>
      </Sheet>
    </>
  );
}

const makeStyles = (_c: ThemeColors) =>
  StyleSheet.create({
  row: { gap: 2, paddingVertical: spacing.md, borderTopWidth: 1 },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  rowTitle: { ...type.bodyStrong, fontSize: type.size.base, flex: 1 },
  note: { marginTop: spacing.sm },
  actions: { gap: spacing.sm, paddingTop: spacing.lg },
  });
