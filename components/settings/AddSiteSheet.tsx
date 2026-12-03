import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { maglevEngine } from 'maglev-engine';
import { spacing } from '../../constants/theme';
import { signInCopy } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { Button, Sheet, TextField } from '../ui';
import type { TextFieldRef } from '../ui/TextField';
import { SIGN_IN_SETTINGS_FAILED } from '../../utils/signInSettings';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** Sites already listed: adding one of them opens its sheet instead of making a second entry. */
  listed: readonly string[];
  /** The engine accepted the site (the list changed). */
  onAdded: (site: string) => void;
  /** The site was already listed. */
  onOpenExisting: (site: string) => void;
}

/** The Add a site sheet: one field, `Site`, and Add. A bad entry shows its error under the field. */
export function AddSiteSheet({ visible, onClose, listed, onAdded, onOpenExisting }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const field = useRef<TextFieldRef>(null);

  useEffect(() => {
    if (visible) {
      setText('');
      setError(undefined);
      setBusy(false);
    }
  }, [visible]);

  const add = async () => {
    const entry = text.trim();
    if (!entry || busy) return;
    setBusy(true);
    try {
      const r = await maglevEngine.signInAddSite(entry);
      if (r.ok) {
        haptic('done');
        if (listed.includes(r.site)) onOpenExisting(r.site);
        else onAdded(r.site);
        onClose();
      } else {
        haptic('fail');
        setError(r.code === 'SIGN_IN_BAD_SITE' ? signInCopy.siteBad : SIGN_IN_SETTINGS_FAILED);
      }
    } catch {
      setError(SIGN_IN_SETTINGS_FAILED);
    }
    setBusy(false);
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={signInCopy.addSite} onOpened={() => field.current?.focus()}>
      <View style={s.body}>
        <TextField
          ref={field}
          label={signInCopy.siteField}
          value={text}
          onChangeText={(t) => {
            setText(t);
            if (error) setError(undefined);
          }}
          placeholder="youtube.com"
          error={error}
          mono
          onSurface
          keyboardType="url"
          returnKeyType="done"
          onSubmitEditing={add}
        />
        <Button label={signInCopy.add} variant="primary" fullWidth disabled={!text.trim() || busy} onPress={add} />
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { gap: spacing.md, paddingBottom: spacing.lg },
});
