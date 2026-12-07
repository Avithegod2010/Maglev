import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { PixelIcon, PixelIconName } from '../PixelIcon';
import { PressableScale } from './PressableScale';
import { ExperimentalTag } from './ExperimentalTag';
import { FocusAnchor, rowKey } from '../settings/settingsFocus';
import { RowTitleScope, useDebugButton } from '../../utils/debug/debugControls';

export interface ListRowProps {
  title: string;
  /** Shows the Experimental tag after the title, and says it to screen readers. */
  experimental?: boolean;
  subtitle?: string;
  /** 'danger' paints the subtitle in the danger colour (an error the row can't fix itself). */
  subtitleTone?: 'danger';
  icon?: PixelIconName;
  /** 'accent' paints the icon in the accent colour, for the one row that should stand out. */
  iconTone?: 'accent';
  /** Muted trailing text; shown with a chevron when the row is pressable. */
  value?: string;
  /** Trailing control (e.g. Toggle). Replaces value and chevron. */
  accessory?: React.ReactNode;
  onPress?: () => void;
  destructive?: boolean;
  /** Radio semantics: shows a check on the selected row and no chevron. Pass true/false to opt in. */
  selected?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  /** Ref to the row's pressable, so a sheet it opens can return screen reader focus to it. */
  pressableRef?: React.Ref<any>;
}

export function ListRow(props: ListRowProps) {
  return (
    <FocusAnchor anchorKey={rowKey(props.title)}>
      <ListRowBody {...props} />
    </FocusAnchor>
  );
}

function ListRowBody({
  title,
  experimental,
  subtitle,
  subtitleTone,
  icon,
  iconTone,
  value,
  accessory,
  onPress,
  destructive,
  selected,
  disabled,
  accessibilityLabel,
  accessibilityHint,
  testID,
  pressableRef,
}: ListRowProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const tint = destructive ? colors.danger : colors.text;
  useDebugButton(title, disabled ? undefined : onPress);

  const body = (
    <>
      {icon ? (
        <View style={styles.tile}>
          <PixelIcon name={icon} size={16} color={destructive ? colors.danger : iconTone === 'accent' ? colors.accent : colors.textMuted} />
        </View>
      ) : null}
      <View style={styles.text}>
        {/* Two lines, like the subtitle: a long title, or any title at a large font size, would otherwise lose its end. */}
        {experimental ? (
          <View style={styles.titleLine}>
            <Text style={[styles.title, styles.titleShrink, { color: tint }]} numberOfLines={2}>
              {title}
            </Text>
            <ExperimentalTag />
          </View>
        ) : (
          <Text style={[styles.title, { color: tint }]} numberOfLines={2}>
            {title}
          </Text>
        )}
        {subtitle ? (
          <Text style={[styles.subtitle, subtitleTone === 'danger' && { color: colors.danger }]} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {selected !== undefined ? (
        <View style={styles.check}>{selected ? <PixelIcon name="check" size={20} color={colors.accentText} /> : null}</View>
      ) : accessory ? (
        <View>
          <RowTitleScope.Provider value={title}>{accessory}</RowTitleScope.Provider>
        </View>
      ) : (
        <>
          {value ? (
            <Text style={styles.value} numberOfLines={1}>
              {value}
            </Text>
          ) : null}
          {onPress ? (
            <View>
              <PixelIcon name="chevron-right" size={16} color={colors.textFaint} />
            </View>
          ) : null}
        </>
      )}
    </>
  );

  if (!onPress) {
    return (
      <View
        style={styles.row}
        testID={testID}
        accessible={!accessory}
        accessibilityLabel={accessibilityLabel ?? [title, experimental ? 'Experimental' : null, subtitle].filter(Boolean).join(', ')}
      >
        {body}
      </View>
    );
  }
  return (
    <PressableScale
      pressableRef={pressableRef}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole={selected !== undefined ? 'radio' : 'button'}
      accessibilityLabel={accessibilityLabel ?? [title, experimental ? 'Experimental' : null, value, subtitle].filter(Boolean).join(', ')}
      accessibilityHint={accessibilityHint}
      accessibilityState={selected !== undefined ? { disabled: !!disabled, selected, checked: selected } : { disabled: !!disabled }}
      style={(pressed) => [styles.row, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {body}
    </PressableScale>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    row: {
      minHeight: 56,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      borderRadius: radius.md,
    },
    pressed: { backgroundColor: c.surfaceRaised },
    disabled: { opacity: 0.4 },
    tile: {
      width: 32,
      height: 32,
      borderRadius: radius.md,
      backgroundColor: c.surfaceRaised,
      alignItems: 'center',
      justifyContent: 'center',
    },
    text: { flex: 1 },
    check: { width: 20, height: 20 },
    title: { ...type.body, fontSize: type.size.lg },
    titleLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
    titleShrink: { flexShrink: 1 },
    subtitle: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    value: { ...type.body, fontSize: type.size.md, color: c.textMuted, maxWidth: '45%' },
  });
