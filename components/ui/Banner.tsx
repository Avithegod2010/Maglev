import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, alpha, radius, spacing, type } from '../../constants/theme';
import { PixelIcon, PixelIconName } from '../PixelIcon';
import { Button } from './Button';
import { IconButton } from './IconButton';

/** `neutral` is a solid card (surface + hairline border): for notices that float over content, such as a web page. */
export type BannerTone = 'info' | 'warning' | 'danger' | 'success' | 'neutral';

export interface BannerProps {
  tone?: BannerTone;
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  /** Sits next to the action button, for example a "+2 more" button that belongs to this banner. */
  extraAction?: React.ReactNode;
  /**
   * The banner floats over other content, such as a web page. A tinted tone's fill is mostly see-through, so it gets a
   * solid surface underneath: the page doesn't show through the text and the tone's colour still reads.
   */
  floating?: boolean;
  testID?: string;
}

const ICONS: Record<BannerTone, PixelIconName> = {
  info: 'about',
  warning: 'warning',
  danger: 'warning',
  success: 'check',
  neutral: 'about',
};

export function Banner({ tone = 'info', title, body, actionLabel, onAction, onDismiss, extraAction, floating, testID }: BannerProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const tint = { info: colors.download, warning: colors.warning, danger: colors.danger, success: colors.success, neutral: colors.textMuted }[tone];
  const surface = tone === 'neutral' ? { backgroundColor: colors.surface, borderColor: colors.border } : { backgroundColor: alpha(tint, 0.1), borderColor: alpha(tint, 0.4) };
  const banner = (
    <View
      style={[styles.wrap, surface]}
      testID={testID}
      accessibilityRole={tone === 'danger' || tone === 'warning' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'danger' ? 'assertive' : 'polite'}
    >
      <View style={styles.icon}>
        <PixelIcon name={ICONS[tone]} size={20} color={tint} />
      </View>
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        {/* Balanced line breaks: a two-line body splits evenly instead of leaving one word on the last line. */}
        {body ? <Text style={styles.body} textBreakStrategy="balanced">{body}</Text> : null}
        {(actionLabel && onAction) || extraAction ? (
          <View style={styles.action}>
            {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} variant="secondary" /> : null}
            {extraAction}
          </View>
        ) : null}
      </View>
      {onDismiss ? <IconButton icon="close" size={16} onPress={onDismiss} accessibilityLabel="Dismiss" /> : null}
    </View>
  );
  // The neutral tone is already a solid card.
  return floating && tone !== 'neutral' ? <View style={styles.backing}>{banner}</View> : banner;
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      padding: spacing.lg,
      borderRadius: radius.md,
      borderWidth: 1,
    },
    // Same radius as the banner so the solid fill never peeks out at the corners.
    backing: { backgroundColor: c.surface, borderRadius: radius.md },
    icon: { paddingTop: 1 },
    text: { flex: 1 },
    title: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    body: { ...type.body, fontSize: type.size.md, color: c.textMuted, marginTop: 2, lineHeight: 18 },
    action: { marginTop: spacing.md, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  });
