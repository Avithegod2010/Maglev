import React, { useMemo } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SvgXml } from 'react-native-svg';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { UPI_ID, UPI_URL, aboutExtrasCopy } from '../../constants/aboutCopy';
import { UPI_QR_TILE, UPI_QR_XML } from '../../constants/upiQr';
import { Button, Sheet } from '../ui';

const copy = aboutExtrasCopy.support.upi;
const QR_SIZE = 200;

async function copyId(): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(UPI_ID);
    return true;
  } catch {
    return false;
  }
}

/** The UPI payment options: a QR to scan, the ID to copy, and a button that hands the payment link to a UPI app. */
export function UpiSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useMaglevEngine();

  const onCopy = async () => {
    showNotice({ message: (await copyId()) ? copy.copied : copy.copyFailed });
  };
  // Some phones have no UPI app, and openURL then rejects. The ID is the way out, so copy it and say so.
  const onOpen = () => {
    Linking.openURL(UPI_URL).catch(async () => {
      showNotice({ message: (await copyId()) ? copy.noApp : copy.noAppNoCopy });
    });
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={copy.sheetTitle}>
      <View style={s.body}>
        <View style={s.tile} accessible accessibilityRole="image" accessibilityLabel={copy.qrLabel}>
          <SvgXml xml={UPI_QR_XML} width={QR_SIZE} height={QR_SIZE} />
        </View>
        <Text style={s.id} selectable>
          {UPI_ID}
        </Text>
        <Button label={copy.copy} fullWidth onPress={() => void onCopy()} />
        <Button label={copy.open} variant="secondary" fullWidth onPress={onOpen} />
        <Text style={s.note}>{copy.note}</Text>
      </View>
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { gap: spacing.md, alignItems: 'stretch' },
    tile: { alignSelf: 'center', backgroundColor: UPI_QR_TILE, borderRadius: radius.md, overflow: 'hidden' },
    id: { ...type.mono, fontSize: type.size.md, color: c.text, textAlign: 'center' },
    note: { ...type.body, fontSize: type.size.sm, lineHeight: 17, color: c.textMuted, textAlign: 'center' },
  });
