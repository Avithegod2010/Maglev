import React, { useState } from 'react';
import { Button, Dialog, ListRow } from '../ui';
import { Text } from 'react-native';
import { maglevEngine } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { type } from '../../constants/theme';
import { notificationsCopy } from '../../constants/copy';

/** The Stop Maglev row. Used in Settings and in the Transfers menu. */
export function StopMaglevRow({ onPress }: { onPress: () => void }) {
  return (
    <ListRow
      icon="power-off"
      title={notificationsCopy.stopTitle}
      subtitle={notificationsCopy.stopBody}
      onPress={onPress}
    />
  );
}

/** Asks first, because the row sits in a scrolling list a tap away from stopping every download. */
export function StopMaglevDialog({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    setBusy(true);
    try {
      await maglevEngine.stopMaglev();
    } finally {
      setBusy(false);
      onClose();
    }
  };
  return (
    <Dialog
      visible={visible}
      onClose={onClose}
      title={notificationsCopy.stopConfirmTitle}
      actions={
        <>
          <Button label={notificationsCopy.stopConfirmAction} variant="dangerFilled" fullWidth loading={busy} onPress={() => void stop()} />
          <Button label="Cancel" variant="secondary" fullWidth onPress={onClose} />
        </>
      }
    >
      <Text style={{ ...type.body, color: colors.textMuted }}>{notificationsCopy.stopConfirmBody}</Text>
    </Dialog>
  );
}
