import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DebridService } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { debridAddCopy as copy } from '../../constants/debridAddCopy';
import { DEBRID_NAMES, isExperimentalService } from '../../utils/debridCopy';
import type { DownloadChoice } from '../../utils/debridAdd';
import { ListRow, SegmentedControl, Sheet } from '../ui';
import { PixelIcon } from '../PixelIcon';

/** The line under the choice. Plain text: no spinner and no pulsing dot while it waits. */
export type DebridStatus = 'checking' | 'ready' | 'checkFailed' | 'willCheck' | 'fileOnly' | null;

type Side = 'direct' | 'debrid';

interface LineProps {
  /** The services that can be chosen. Empty hides the whole control (nothing is connected). */
  services: readonly DebridService[];
  value: DownloadChoice;
  onChange: (next: DownloadChoice) => void;
  /** A line under each service in the sheet, such as "Connected · Free plan". */
  subtitles?: Partial<Record<DebridService, string>>;
  /** The muted caption that follows the choice. Pass false where the screen has its own words. */
  caption?: boolean;
}

/**
 * The one-line choice: Direct, or Debrid with the service named. Tapping a segment picks it; the chevron inside the
 * Debrid segment opens the list of connected services (a sheet of radio rows, as in the assistant's model picker).
 * Add torrent and Settings › Default for new torrents both use it.
 */
export function DebridChoiceLine({ services, value, onChange, subtitles, caption = true }: LineProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  // The service the Debrid segment names while Direct is picked: the last one used, else the first connected.
  const [last, setLast] = useState<DebridService | null>(null);
  const named: DebridService | null = value !== 'maglev' && services.includes(value) ? value : last && services.includes(last) ? last : services[0] ?? null;
  const pickSide = useCallback(
    (side: Side) => {
      if (side === 'direct') onChange('maglev');
      else if (named) onChange(named);
    },
    [named, onChange],
  );
  const pickService = useCallback(
    (service: DebridService) => {
      setLast(service);
      setOpen(false);
      onChange(service);
    },
    [onChange],
  );
  if (services.length === 0 || !named) return null;
  // A saved service that is not connected any more reads as Direct, which is what an add would do.
  const side: Side = value !== 'maglev' && services.includes(value) ? 'debrid' : 'direct';
  const name = DEBRID_NAMES[named];
  return (
    <View style={s.wrap}>
      <SegmentedControl<Side>
        options={[
          { value: 'direct', label: copy.directLabel },
          {
            value: 'debrid',
            label: copy.debridLabel(name),
            icon: 'cloud',
            trailing: { onPress: () => setOpen(true), accessibilityLabel: copy.chooseService },
          },
        ]}
        value={side}
        onChange={pickSide}
        accessibilityLabel={copy.choiceLabel}
      />
      {caption ? <Text style={s.caption}>{side === 'direct' ? copy.directCaption : copy.debridCaption(name)}</Text> : null}
      <Sheet visible={open} onClose={() => setOpen(false)} title={copy.serviceSheetTitle}>
        {services.map((id) => (
          <ListRow
            key={id}
            icon="cloud"
            title={DEBRID_NAMES[id]}
            experimental={isExperimentalService(id)}
            subtitle={subtitles?.[id]}
            selected={named === id}
            onPress={() => pickService(id)}
            testID={`debrid-service-${id}`}
          />
        ))}
      </Sheet>
    </View>
  );
}

interface Props extends Omit<LineProps, 'caption'> {
  status: DebridStatus;
  /** The service the status is about. */
  service: DebridService | null;
}

/**
 * Add torrent's choice: the one-line control, the caption that follows it, and what the service answered. It sits above the
 * file list on the preview and above Get info on the input step.
 */
export function DebridChoice({ services, value, onChange, subtitles, status, service }: Props) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  if (services.length === 0) return null;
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
            : status === 'fileOnly' && service
              ? copy.fileOnly(name)
              : null;
  return (
    <View style={s.wrap}>
      <DebridChoiceLine services={services} value={value} onChange={onChange} subtitles={subtitles} />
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
    caption: { ...type.body, fontSize: type.size.md, color: c.textMuted },
  });
