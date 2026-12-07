import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { maglevEngine, type BoostStatus } from 'maglev-engine';
import { useSettings } from '../../context/SettingsContext';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { networkCopy } from '../../constants/copy';
import { boostStripModel } from '../../utils/boost';
import { PixelIcon } from '../PixelIcon';
import { Button } from '../ui';

const POLL_MS = 1500;
const c = networkCopy.boost;

/** The engine's Boost status, read every couple of seconds while the screen is in front and Boost is on. */
function useBoostStatus(enabled: boolean): [BoostStatus | null, () => void] {
  const focused = useIsFocused();
  const [status, setStatus] = useState<BoostStatus | null>(null);
  const read = useCallback(() => {
    void maglevEngine.getBoostStatus().then(setStatus, () => {});
  }, []);
  useEffect(() => {
    if (!enabled || !focused) return;
    read();
    const id = setInterval(read, POLL_MS);
    return () => clearInterval(id);
  }, [enabled, focused, read]);
  return [enabled ? status : null, read];
}

/**
 * One row above the transfer list, under the rule banners: what Boost is doing while something downloads on Wi-Fi.
 * It says nothing when Boost is off, idle, stopped, or blocked by a rule the settings already explain.
 */
export function BoostStrip({ oneConnection = false }: { oneConnection?: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { settings } = useSettings();
  const enabled = settings.network.boost.enabled;
  const [status, read] = useBoostStatus(enabled);
  const model = boostStripModel(enabled, status, oneConnection);
  if (!model) return null;

  const onButton = () => {
    if (model.button === 'stop') void maglevEngine.boostStop().then(read, read);
    else if (model.button === 'changeLimit') router.push({ pathname: '/settings/network', params: { focus: 'network-boost-limit' } } as never);
    else if (model.button === 'openSettings') void Linking.openSettings();
  };
  const label = model.button === 'stop' ? c.stop : model.button === 'changeLimit' ? c.changeLimit : c.openSettings;
  const off = model.icon === 'boostOff';

  return (
    <View style={styles.wrap} testID="boost-strip">
      <View style={styles.card}>
        <PixelIcon name={model.icon} size={20} color={off ? colors.textMuted : colors.accentText} />
        <View style={styles.text}>
          <Text style={styles.title}>{model.title}</Text>
          {model.line ? (
            <Text style={[styles.line, model.mono && styles.mono]}>
              {model.speed ? <Text style={{ color: colors.download }}>{model.speed} </Text> : null}
              {model.line}
            </Text>
          ) : null}
        </View>
        {model.button ? <Button label={label} variant="ghost" onPress={onButton} /> : null}
      </View>
    </View>
  );
}

const makeStyles = (col: ThemeColors) =>
  StyleSheet.create({
    wrap: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: 60,
      paddingVertical: spacing.sm,
      paddingLeft: spacing.lg,
      paddingRight: spacing.sm,
      backgroundColor: col.surface,
      borderWidth: 1,
      borderColor: col.border,
      borderRadius: radius.lg,
    },
    text: { flex: 1, minWidth: 0 },
    title: { ...type.bodyStrong, fontSize: type.size.base, color: col.text },
    line: { ...type.body, fontSize: type.size.sm, lineHeight: 17, color: col.textMuted, marginTop: 2 },
    mono: { ...type.mono },
  });
