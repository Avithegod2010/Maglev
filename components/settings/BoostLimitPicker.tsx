import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BOOST_LIMIT_MAX_MB, BOOST_LIMIT_MIN_MB } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { networkCopy } from '../../constants/copy';
import { ListRow, TextField, Toggle } from '../ui';

const c = networkCopy.boost;
type Unit = 'MB' | 'GB' | 'TB';
const FACTOR: Record<Unit, number> = { MB: 1, GB: 1000, TB: 1_000_000 };
// KB is left out on purpose: the smallest limit is 50 MB, so a KB amount could never be valid.
const NEXT: Record<Unit, Unit> = { MB: 'GB', GB: 'TB', TB: 'MB' };
const DEFAULT_MB = 1000;

/** The largest unit that keeps the number at 1 or more: 1000 MB reads 1 GB, 1500 reads 1.5 GB, 50 stays 50 MB. */
function tidy(mb: number): { text: string; unit: Unit } {
  const unit: Unit = mb >= FACTOR.TB ? 'TB' : mb >= FACTOR.GB ? 'GB' : 'MB';
  return { text: String(parseFloat((mb / FACTOR[unit]).toFixed(6))), unit };
}

/** Whole MB for what was typed, or null when it is not a number or is outside 50 MB to 1 TB. */
function toMb(text: string, unit: Unit): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const mb = Math.round(Number(t) * FACTOR[unit]);
  return mb >= BOOST_LIMIT_MIN_MB && mb <= BOOST_LIMIT_MAX_MB ? mb : null;
}

/**
 * The mobile data limit: a switch (off is No limit, saved as 0), and when on a typed amount with a unit button that
 * cycles MB, GB, TB. It takes and gives whole MB. A typed amount is a draft: it saves on blur, on submit and when the
 * screen goes away, and only when it is valid. An invalid draft is dropped and the last valid limit stays.
 */
export function BoostLimitPicker({ valueMb, onChange }: { valueMb: number; onChange: (mb: number) => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const on = valueMb > 0;
  const start = tidy(on ? valueMb : DEFAULT_MB);
  const [text, setText] = useState(start.text);
  const [unit, setUnit] = useState<Unit>(start.unit);
  const [invalid, setInvalid] = useState(false);
  // The last limit in use, so turning the switch off and on again brings it back.
  const lastMb = useRef(on ? valueMb : DEFAULT_MB);
  // What this control last saved, so its own save is not mistaken for a change from outside (a backup restore).
  const savedMb = useRef(valueMb);

  useEffect(() => {
    if (valueMb <= 0) return;
    lastMb.current = valueMb;
    if (valueMb === savedMb.current) return;
    savedMb.current = valueMb;
    const t = tidy(valueMb);
    setText(t.text);
    setUnit(t.unit);
    setInvalid(false);
  }, [valueMb]);

  // The latest draft and props, read when the screen goes away: tapping back does not always blur the field first.
  const latest = useRef({ text, unit, on, valueMb, onChange });
  latest.current = { text, unit, on, valueMb, onChange };
  useFocusEffect(
    useCallback(
      () => () => {
        const d = latest.current;
        // Off means the field is hidden, so its leftover text is not a request to turn the limit back on.
        if (!d.on) return;
        const mb = toMb(d.text, d.unit);
        if (mb === null || mb === d.valueMb || mb === savedMb.current) return;
        savedMb.current = mb;
        d.onChange(mb);
      },
      [],
    ),
  );

  const save = (nextText: string, nextUnit: Unit, normalise: boolean) => {
    const mb = toMb(nextText, nextUnit);
    setInvalid(mb === null);
    if (mb === null) return;
    savedMb.current = mb;
    if (mb !== valueMb) onChange(mb);
    if (normalise) {
      const t = tidy(mb);
      setText(t.text);
      setUnit(t.unit);
    }
  };

  const onToggle = (next: boolean) => {
    if (!next) {
      onChange(0);
      return;
    }
    const mb = lastMb.current || DEFAULT_MB;
    const t = tidy(mb);
    setText(t.text);
    setUnit(t.unit);
    setInvalid(false);
    savedMb.current = mb;
    onChange(mb);
  };

  const cycle = () => {
    const nextUnit = NEXT[unit];
    setUnit(nextUnit);
    save(text, nextUnit, false);
  };

  return (
    <>
      <ListRow
        title={c.limitLabel}
        subtitle={on ? undefined : c.noLimit}
        accessory={<Toggle value={on} onValueChange={onToggle} accessibilityLabel={c.limitLabel} />}
      />
      {on ? (
        <View style={styles.entry}>
          <View style={styles.field}>
            <TextField
              value={text}
              onChangeText={(v) => {
                setText(v);
                setInvalid(false);
              }}
              onBlur={() => save(text, unit, true)}
              onSubmitEditing={() => save(text, unit, true)}
              accessibilityLabel={c.limitAmountLabel}
              error={invalid ? c.limitRange : undefined}
              keyboardType="decimal-pad"
              returnKeyType="done"
              mono
              onSurface
              maxLength={12}
            />
          </View>
          <Pressable
            onPress={cycle}
            accessibilityRole="button"
            accessibilityLabel={c.limitUnitLabel(unit)}
            style={({ pressed }) => [styles.unit, pressed && styles.unitPressed]}
          >
            <Text style={styles.unitText}>{unit}</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

const makeStyles = (col: ThemeColors) =>
  StyleSheet.create({
    entry: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
    field: { flex: 1 },
    unit: {
      minWidth: touch.min,
      height: touch.min,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: col.surfaceRaised,
    },
    unitPressed: { opacity: 0.7 },
    unitText: { ...type.mono, fontSize: type.size.base, color: col.text },
  });
