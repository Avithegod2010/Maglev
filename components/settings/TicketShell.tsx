import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { PressableScale } from '../ui';

// A floor, not a fixed height: large font sizes must grow the ticket instead of clipping its text.
const TICKET_MIN_HEIGHT = 112;
const NOTCH = 18;
const DASHES = 9;

const SPRITE_PX = 2.4;

/** A 10x10 pixel sprite drawn with Views: the brand fonts have no star or heart glyph, and every ticket stub shares this size and position. */
export function PixelSprite({ rows, color }: { rows: readonly string[]; color: string }) {
  return (
    <View style={{ width: SPRITE_PX * 10, height: SPRITE_PX * 10 }} accessible={false}>
      {rows.flatMap((row, y) =>
        row.split('').map((ch, x) =>
          ch === '#' ? (
            <View key={`${x}-${y}`} style={{ position: 'absolute', left: x * SPRITE_PX, top: y * SPRITE_PX, width: SPRITE_PX + 0.2, height: SPRITE_PX + 0.2, backgroundColor: color }} />
          ) : null,
        ),
      )}
    </View>
  );
}

export interface TicketShellProps {
  top: string;
  title: string;
  body: string;
  /** Stub caption under the stub icon. */
  stub: string;
  /** The glyph above the caption. Drawn in the on-accent colour by the caller. */
  stubIcon: React.ReactNode;
  label: string;
  hint: string;
  onPress: () => void;
  /** Floor for the height, so tickets side by side in a carousel match and it never jumps. */
  minHeight?: number;
}

/** The lime ticket body shared by every About ticket: main text, perforation, stub and the two notches. The whole ticket is one button. */
export function TicketShell({ top, title, body, stub, stubIcon, label, hint, onPress, minHeight }: TicketShellProps) {
  const { colors, dark } = useTheme();
  const s = useMemo(() => makeStyles(colors, dark), [colors, dark]);
  return (
    <PressableScale
      onPress={onPress}
      haptic="tap"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={[s.ticket, minHeight ? { minHeight } : null]}
    >
      <View style={s.main}>
        <Text style={s.top} numberOfLines={1}>
          {top}
        </Text>
        <Text style={s.title} numberOfLines={2} adjustsFontSizeToFit>
          {title}
        </Text>
        <Text style={s.body}>{body}</Text>
      </View>
      <View style={s.dashes}>
        {Array.from({ length: DASHES }, (_, i) => (
          <View key={i} style={s.dash} />
        ))}
      </View>
      <View style={s.stub}>
        {stubIcon}
        <Text style={s.stubLabel}>{stub}</Text>
      </View>
      <View style={[s.notch, s.notchLeft]} />
      <View style={[s.notch, s.notchRight]} />
    </PressableScale>
  );
}

// On the dark themes the lime fill gives dark text high contrast, so the top line and body can sit softer.
// On light the fill is the darker accent and white text needs full opacity.
const makeStyles = (c: ThemeColors, dark: boolean) =>
  StyleSheet.create({
    ticket: {
      flexDirection: 'row',
      alignItems: 'stretch',
      backgroundColor: c.accent,
      borderRadius: radius.md,
      minHeight: TICKET_MIN_HEIGHT,
    },
    main: { flex: 1, minWidth: 0, paddingVertical: spacing.md, paddingLeft: spacing.xl, paddingRight: spacing.md, gap: spacing.xs, justifyContent: 'center' },
    top: { ...type.brand, fontSize: 9, letterSpacing: 0.5, color: c.onAccent, opacity: dark ? 0.7 : 1 }, // design-exception: ticket label in a fixed-size stub, 9 px Silkscreen
    title: { ...type.bodyStrong, fontSize: type.size.xl, lineHeight: 22, color: c.onAccent },
    body: { ...type.body, fontSize: type.size.sm, lineHeight: 16, color: c.onAccent, opacity: dark ? 0.8 : 1 },
    dashes: { width: 2, marginVertical: spacing.md, justifyContent: 'space-between' },
    dash: { width: 2, height: 4, backgroundColor: c.onAccent, opacity: 0.45 },
    stub: { width: 76, alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
    stubLabel: { ...type.brand, fontSize: type.size.xs, color: c.onAccent },
    notch: { position: 'absolute', top: '50%', marginTop: -NOTCH / 2, width: NOTCH, height: NOTCH, borderRadius: NOTCH / 2, backgroundColor: c.bg },
    notchLeft: { left: -NOTCH / 2 },
    notchRight: { right: -NOTCH / 2 },
  });
