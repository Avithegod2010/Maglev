import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { aboutExtrasCopy } from '../../constants/aboutCopy';
import { PixelIcon } from '../PixelIcon';
import { TicketShell } from './TicketShell';

const t = aboutExtrasCopy.support.ticket;

/** The second About ticket. Tapping it brings the Support card into view. */
export function SupportTicket({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignSelf: 'stretch' }}>
      <TicketShell
        top={t.top}
        title={t.title}
        body={t.body}
        stub={t.stub}
        stubIcon={<PixelIcon name="card-text" size={24} color={colors.onAccent} />}
        label={t.label}
        hint={t.hint}
        onPress={onPress}
      />
    </View>
  );
}
