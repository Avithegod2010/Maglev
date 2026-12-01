import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { aboutExtrasCopy } from '../../constants/aboutCopy';
import { PixelSprite, TicketShell } from './TicketShell';

const HEART_ROWS = ['.###..###.', '##########', '##########', '##########', '.########.', '.########.', '..######..', '...####...', '....##....', '....##....'];

const t = aboutExtrasCopy.support.ticket;

/** The second About ticket. Tapping it brings the Support card into view. */
export function SupportTicket({ onPress, minHeight }: { onPress: () => void; minHeight?: number }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignSelf: 'stretch' }}>
      <TicketShell
        top={t.top}
        title={t.title}
        body={t.body}
        stub={t.stub}
        stubIcon={<PixelSprite rows={HEART_ROWS} color={colors.onAccent} />}
        label={t.label}
        hint={t.hint}
        onPress={onPress}
        minHeight={minHeight}
      />
    </View>
  );
}
