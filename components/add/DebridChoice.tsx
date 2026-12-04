import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DebridService } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { debridAddCopy as copy } from '../../constants/debridAddCopy';
import { DEBRID_NAMES } from '../../utils/debridCopy';
import type { DownloadChoice } from '../../utils/debridAdd';
import { ChipGroup } from '../settings/SettingsParts';
import { PixelIcon } from '../PixelIcon';

/** The line under the chips. Plain text: no spinner and no pulsing dot while it waits. */
export type DebridStatus = 'checking' | 'ready' | 'checkFailed' | 'willCheck' | 'chooseFirst' | null;

interface Props {
  /** The services that can be chosen. Empty hides the whole group (nothing is connected). */
  services: readonly DebridService[];
  value: DownloadChoice;
  onChange: (next: Exclude<DownloadChoice, null>) => void;
  status: DebridStatus;
  /** The service the status is about. */
  service: DebridService | null;
}

/**
 * "Download with": This phone, then each connected service, and the status of the service's answer. It sits above the
 * file list on the preview and above Get info on the input step.
 */
export function DebridChoice({ services, value, onChange, status, service }: Props) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  if (services.length === 0) return null;
  const options = [
    { value: 'maglev', label: copy.thisPhone },
    ...services.map((id) => ({ value: id, label: DEBRID_NAMES[id] })),
  ] as const;
  const name = service ? DEBRID_NAMES[service] : '';
  const line =
    status === 'checking'
      ? copy.checking(name)
      : status === 'ready'
        ? copy.ready(name)
        : status === 'checkFailed'
          ? copy.checkFailed(name)
          : status === 'willCheck'
            ? copy.willCheck(name)
            : status === 'chooseFirst'
              ? copy.chooseFirst
              : null;
  return (
    <View style={s.wrap}>
      <ChipGroup label={copy.chipsLabel} options={options} value={value} onChange={onChange} />
      {line ? (
        <View style={s.status} accessibilityLiveRegion="polite">
          {status === 'ready' ? <PixelIcon name="check" size={16} color={colors.accent} /> : null}
          <Text style={[s.line, status === 'ready' && { color: colors.accent }]}>{line}</Text>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { gap: spacing.sm },
    status: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    line: { ...type.body, fontSize: type.size.md, color: c.textMuted, flexShrink: 1 },
  });
