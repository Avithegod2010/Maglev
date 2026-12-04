import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { spacing } from '../../constants/theme';
import { browserSettingsCopy } from '../../constants/browserSettingsCopy';
import { Button, Sheet, TextField } from '../ui';
import type { TextFieldRef } from '../ui/TextField';
import { validateEngineName, validateSearchTemplate, type CustomEngine } from '../../utils/browserUrl';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** The engine being edited, or null to add a new one. */
  editing: CustomEngine | null;
  onSave: (name: string, template: string) => void;
}

/**
 * Add or edit a custom search engine: Name and Search address. Save stays off until both are valid.
 * A field shows its error once it has been touched, so an empty sheet opens quiet.
 */
export function SearchEngineSheet({ visible, onClose, editing, onSave }: Props) {
  const copy = browserSettingsCopy.general;
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [touched, setTouched] = useState({ name: false, address: false });
  const field = useRef<TextFieldRef>(null);

  useEffect(() => {
    if (visible) {
      setName(editing?.name ?? '');
      setAddress(editing?.template ?? '');
      setTouched({ name: false, address: false });
    }
  }, [visible, editing]);

  const n = validateEngineName(name);
  const t = validateSearchTemplate(address);
  const valid = n.ok && t.ok;

  const save = () => {
    if (!n.ok || !t.ok) {
      setTouched({ name: true, address: true });
      return;
    }
    onSave(n.name, t.template);
    onClose();
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={editing ? copy.editEngine : copy.addEngine} onOpened={() => field.current?.focus()}>
      <View style={s.body}>
        <TextField
          ref={field}
          label={copy.nameField}
          value={name}
          onChangeText={(v) => {
            setName(v);
            setTouched((x) => ({ ...x, name: true }));
          }}
          placeholder={copy.namePlaceholder}
          error={touched.name && !n.ok ? n.error : undefined}
          onSurface
          returnKeyType="next"
        />
        <TextField
          label={copy.addressField}
          help={copy.addressHelper}
          value={address}
          onChangeText={(v) => {
            setAddress(v);
            setTouched((x) => ({ ...x, address: true }));
          }}
          placeholder="https://example.com/search?q=%s"
          error={touched.address && !t.ok ? t.error : undefined}
          mono
          onSurface
          keyboardType="url"
          returnKeyType="done"
          onSubmitEditing={save}
        />
        <Button label={copy.save} variant="primary" fullWidth disabled={!valid} onPress={save} />
      </View>
    </Sheet>
  );
}

const s = StyleSheet.create({
  body: { gap: spacing.md, paddingBottom: spacing.lg },
});
