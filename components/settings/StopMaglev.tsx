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
  const [failed, setFailed] = useState(false);
  const close = () => {
    setFailed(false);
    onClose();
  };
  // On a phone a successful stop closes the app; where it does not (web, the simulator) the dialog closes so the tap visibly did something. A failure keeps it open with a way to retry.
  const stop = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const r = await maglevEngine.stopMaglev();
      if (!r.ok) setFailed(true);
      else onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      visible={visible}
      onClose={close}
      title={notificationsCopy.stopConfirmTitle}
      actions={
        <>
          <Button label={failed ? notificationsCopy.stopRetry : notificationsCopy.stopConfirmAction} variant="dangerFilled" fullWidth loading={busy} onPress={() => void stop()} />
          <Button label="Cancel" variant="secondary" fullWidth onPress={close} />
        </>
      }
    >
      <Text style={{ ...type.body, color: failed ? colors.danger : colors.textMuted }}>
        {failed ? notificationsCopy.stopFailed : notificationsCopy.stopConfirmBody}
      </Text>
    </Dialog>
  );
}
