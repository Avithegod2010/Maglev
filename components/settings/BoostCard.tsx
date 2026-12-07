import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { maglevEngine, type BoostSettings, type BoostStatus } from 'maglev-engine';
import { useSettings } from '../../context/SettingsContext';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { formatDecimalBytes } from '../../constants/format';
import { networkCopy } from '../../constants/copy';
import { boostBlockedReason, ordinalDay } from '../../utils/boost';
import { getBoostIntroSeen, markBoostIntroSeen } from '../../utils/prefs/boostIntro';
import { Button, ListRow, Sheet, Toggle } from '../ui';
import { Caption, Card, ChipGroup, InputSheet, parseIntIn } from './SettingsParts';
import { BoostLimitPicker } from './BoostLimitPicker';

const c = networkCopy.boost;
const PERIOD_OPTIONS = [
  { value: 'day', label: c.perDay },
  { value: 'month', label: c.perMonth },
] as const;
const USED_POLL_MS = 2000;

/** Settings > Speed and sharing > Boost: the switch, the mobile data limit, what Boost used, and the one-time cost sheet. */
export function BoostCard() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { settings, updateSettings } = useSettings();
  const n = settings.network;
  const b = n.boost;
  const [intro, setIntro] = useState(false);
  const [dayInput, setDayInput] = useState(false);
  const [status, setStatus] = useState<BoostStatus | null>(null);

  const setBoost = (patch: Partial<BoostSettings>) =>
    updateSettings((prev) => ({ network: { ...prev.network, boost: { ...prev.network.boost, ...patch } } }));

  // What Boost used comes from the engine; it is read while the card is open and Boost is on.
  const read = () => void maglevEngine.getBoostStatus().then(setStatus, () => {});
  useEffect(() => {
    if (!b.enabled) return;
    read();
    const id = setInterval(read, USED_POLL_MS);
    return () => clearInterval(id);
  }, [b.enabled]);

  const blocked = boostBlockedReason(n);
  const month = b.period === 'month';
  const usedBytes = status?.usedBytes ?? 0;
  // 0 is "No limit": the used line has no "of X" and there is no meter, and the period rows have nothing to count against.
  const capped = b.limitMb > 0;
  const limitBytes = b.limitMb * 1_000_000;
  const pct = capped ? Math.min(100, Math.max(0, (usedBytes / limitBytes) * 100)) : 0;
  const usedLine = capped ? `${formatDecimalBytes(usedBytes)} of ${formatDecimalBytes(limitBytes)}` : formatDecimalBytes(usedBytes);

  const onToggle = (next: boolean) => {
    if (next && !getBoostIntroSeen()) setIntro(true);
    else setBoost({ enabled: next });
  };
  const confirmIntro = () => {
    markBoostIntroSeen();
    setIntro(false);
    setBoost({ enabled: true });
  };

  return (
    <>
      <Card>
        <ListRow
          icon="boost"
          title={networkCopy.boost.title}
          subtitle={c.subtitle}
          accessory={
            <Toggle value={b.enabled && !blocked} onValueChange={onToggle} accessibilityLabel={c.title} disabled={!!blocked} />
          }
        />
        {b.enabled && !blocked ? (
          <>
            <BoostLimitPicker valueMb={b.limitMb} onChange={(v) => setBoost({ limitMb: v })} />
            {capped ? <ChipGroup label={networkCopy.boost.periodLabel} options={PERIOD_OPTIONS} value={b.period} onChange={(v) => setBoost({ period: v })} /> : null}
            {capped && month ? <ListRow title={networkCopy.boost.monthStartTitle} value={ordinalDay(b.monthStartDay)} onPress={() => setDayInput(true)} /> : null}
            <ListRow
              title={networkCopy.boost.chargingTitle}
              subtitle={c.chargingSubtitle}
              accessory={<Toggle value={b.chargingOnly} onValueChange={(v) => setBoost({ chargingOnly: v })} accessibilityLabel={c.chargingTitle} />}
            />
            <View style={styles.used}>
              <Text style={styles.usedText}>
                {month ? c.usedMonth : c.usedDay}:{' '}
                <Text style={styles.usedNum}>
                  {usedLine}
                </Text>
              </Text>
              <Button
                label={c.reset}
                variant="ghost"
                onPress={() => {
                  void maglevEngine.resetBoostCount().then(read, read);
                }}
              />
            </View>
            {capped ? (
              <View
                style={styles.meter}
                accessible
                accessibilityRole="progressbar"
                accessibilityLabel={`${month ? c.usedMonth : c.usedDay}: ${usedLine}`}
              >
                <View style={[styles.meterFill, { width: `${pct}%` }]} />
              </View>
            ) : null}
          </>
        ) : null}
      </Card>
      {blocked ? <Caption>{blocked}</Caption> : b.enabled ? <Caption>{c.caption}</Caption> : null}

      <InputSheet
        visible={dayInput}
        title={c.monthStartSheetTitle}
        subtitle={c.monthStartSheetBody}
        initial={String(b.monthStartDay)}
        numeric
        validate={(raw) => (parseIntIn(raw, 1, 31) === null ? c.monthStartInvalid : null)}
        onClose={() => setDayInput(false)}
        onSubmit={(raw) => {
          const day = parseIntIn(raw, 1, 31);
          if (day !== null) setBoost({ monthStartDay: day });
          setDayInput(false);
        }}
      />
      <Sheet visible={intro} onClose={() => setIntro(false)} title={c.sheetTitle}>
        <View style={styles.sheetBody}>
          <Text style={styles.sheetText}>{c.sheetBody}</Text>
          <Text style={styles.sheetMuted}>{c.sheetNote}</Text>
          <Button label={c.sheetConfirm} size="lg" fullWidth onPress={confirmIntro} />
          <Button label={c.sheetCancel} variant="secondary" size="lg" fullWidth onPress={() => setIntro(false)} />
        </View>
      </Sheet>
    </>
  );
}

const makeStyles = (col: ThemeColors) =>
  StyleSheet.create({
    used: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.lg, paddingRight: spacing.sm, minHeight: 52 },
    usedText: { flex: 1, ...type.body, fontSize: type.size.base, color: col.text },
    usedNum: { ...type.mono, color: col.textMuted },
    meter: { marginHorizontal: spacing.lg, marginBottom: spacing.md, height: 6, borderRadius: radius.sm, backgroundColor: col.surfaceRaised, overflow: 'hidden' },
    meterFill: { height: 6, backgroundColor: col.accent },
    sheetBody: { gap: spacing.md },
    sheetText: { ...type.body, fontSize: type.size.base, color: col.text, lineHeight: 20 },
    sheetMuted: { ...type.body, fontSize: type.size.sm, color: col.textMuted, lineHeight: 17 },
  });
