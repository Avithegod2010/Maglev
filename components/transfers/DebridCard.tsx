import React, { memo, useMemo, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, alpha, radius, spacing, touch, type } from '../../constants/theme';
import { formatEta } from '../../utils/rates';
import { debridActionLabel, type DebridRowActionKind } from '../../utils/debridCopy';
import { downloadCardGlyph } from '../../utils/cardIcon';
import { PixelIcon } from '../PixelIcon';
import { StatusLine } from './StatusLine';
import { FinishFlip, useFinishMoment } from './FinishFlip';
import { useStatusOpts } from './useStatusOpts';
import { IconButton, PressableScale, ProgressBar } from '../ui';
import { CARD_HEIGHT, NAME_LINE, cardMinHeights } from '../TransferCard';
import { DEFAULT_NAME_LINES, type NameLines } from '../../utils/prefs/transfers';
import { useBlockContext } from '../../utils/blocks/useActiveBlocks';
import { SwipeRow } from './SwipeRow';
import { swipePlan } from './swipe';
import { debridActions, debridBar, debridRowButton, debridProgress, debridStatus, debridTotals, type DebridRow } from './model';

export interface DebridCardProps {
  row: DebridRow;
  /** Opens the job's page. */
  onPress: (id: string) => void;
  /** Runs one of the row's actions. Remove goes to `onRemove`, which asks first. */
  onAction: (row: DebridRow, kind: DebridRowActionKind) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onLongPress?: (id: string) => void;
  /** Swipe left and the Remove action: the screen asks before it removes, because nothing here can be undone. */
  onRemove?: (id: string) => void;
  swipeEnabled?: boolean;
  showFileIcon?: boolean;
  nameLines?: NameLines;
}

/** Same card as a link download: name, one bar, one status line, one button. A job never seeds, so there is no upload. */
function DebridCardImpl({ row, onPress, onAction, selectionMode = false, selected = false, onLongPress, onRemove, swipeEnabled = false, showFileIcon = true, nameLines = DEFAULT_NAME_LINES }: DebridCardProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const heights = useMemo(() => cardMinHeights(nameLines), [nameLines]);
  const { job } = row;
  const totals = debridTotals(job, row.children);
  const etaRef = useRef<string | null>(null);
  const etaLabel = formatEta(job.phase === 'downloading' ? totals.eta : -1, etaRef.current);
  etaRef.current = etaLabel === '—' ? null : etaLabel;
  const blockCtx = useBlockContext();
  const actions = debridActions(row);
  const action = debridRowButton(row);
  const statusOpts = useStatusOpts(`b:${job.id}`, totals.downBps, { hasRail: selectionMode || showFileIcon, hasPlay: false, hasAction: !!action && !selectionMode }, job.phase === 'downloading');
  const baseStatus = debridStatus(row, etaLabel, blockCtx, { ...statusOpts, nowMs: Date.now() });
  // Bytes are arriving from the debrid service right now.
  const serving = job.phase === 'downloading' && totals.downBps > 0;
  const status = serving && baseStatus.slot === 'speed' ? { ...baseStatus, bolt: true } : baseStatus;
  const bar = debridBar(row);
  const pct = Math.round(debridProgress(row) * 100);
  const [finishing, endFinish] = useFinishMoment(`b:${job.id}`, job.phase === 'downloading', job.phase === 'done', selectionMode);
  const run = (kind: DebridRowActionKind) => (kind === 'remove' ? onRemove?.(job.id) : onAction(row, kind));

  // The card's own button only counts for swipe when it is Pause or Resume; Remove is the left swipe.
  const swipe = swipePlan({ action, busy: false, selectionMode, enabled: swipeEnabled });
  const card = (
    <View style={[styles.card, { minHeight: heights.card }, selected && styles.cardSelected]}>
      <PressableScale
        onPress={() => onPress(job.id)}
        onLongPress={onLongPress ? () => onLongPress(job.id) : undefined}
        scaleTo={0.99}
        accessibilityRole="button"
        accessibilityLabel={`${job.name}, ${status.text}, ${pct} percent${selectionMode && selected ? ', selected' : ''}`}
        accessibilityActions={[
          { name: 'activate', label: selectionMode ? (selected ? 'Deselect' : 'Select') : 'Open' },
          ...(action && !selectionMode ? [{ name: action.kind, label: action.label }] : []),
          ...(onRemove && !selectionMode ? [{ name: 'remove', label: debridActionLabel('remove', job.service) }] : []),
        ]}
        accessibilityState={{ selected: selectionMode ? selected : undefined }}
        onAccessibilityAction={(e) => {
          const name = e.nativeEvent.actionName;
          if (name === 'activate') onPress(job.id);
          else if (name === 'remove') onRemove?.(job.id);
          else if (action && name === action.kind) run(action.kind);
        }}
        style={styles.press}
      >
        {selectionMode ? (
          <View style={styles.rail}>
            <PixelIcon name={selected ? 'select' : 'checkbox-empty'} size={24} color={selected ? colors.accentText : colors.textMuted} />
          </View>
        ) : showFileIcon ? (
          <View style={styles.rail} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <PixelIcon name={downloadCardGlyph(job.name, false)} size={24} color={colors.textMuted} />
          </View>
        ) : null}
        <View style={styles.body}>
          <Text style={[styles.name, { minHeight: heights.name }]} numberOfLines={nameLines === 0 ? undefined : nameLines} ellipsizeMode="tail">
            {job.name || 'Torrent'}
          </Text>
          <ProgressBar progress={bar.progress} tone={bar.tone} indeterminate={bar.indeterminate} decorative resetKey={job.id} flow={serving ? 'debrid' : null} />
          <StatusLine status={status} />
        </View>
      </PressableScale>
      {(action || finishing) && !selectionMode ? (
        <View style={styles.actionAnchor}>
          {action ? <IconButton icon={action.icon} accessibilityLabel={`${action.label} ${job.name}`} onPress={() => run(action.kind)} /> : null}
          {finishing ? <FinishFlip key={job.id} color={colors.accentText} cover={colors.surface} onDone={endFinish} /> : null}
        </View>
      ) : null}
    </View>
  );
  return swipeEnabled ? (
    <SwipeRow
      id={`b:${job.id}`}
      right={swipe.right}
      left={swipe.left && !!onRemove && job.phase !== 'removing'}
      enabled={!selectionMode}
      onRight={() => action && run(action.kind)}
      onLeft={() => onRemove?.(job.id)}
    >
      {card}
    </SwipeRow>
  ) : (
    card
  );
}

function sameFile(a: DebridRow['job']['files'][number], b: DebridRow['job']['files'][number]): boolean {
  return a.key === b.key && a.chosen === b.chosen && a.downloadId === b.downloadId && a.size === b.size;
}

function same(a: DebridCardProps, b: DebridCardProps): boolean {
  const x = a.row.job;
  const y = b.row.job;
  if (
    a.onPress !== b.onPress ||
    a.onAction !== b.onAction ||
    a.selectionMode !== b.selectionMode ||
    a.selected !== b.selected ||
    a.onLongPress !== b.onLongPress ||
    a.onRemove !== b.onRemove ||
    a.swipeEnabled !== b.swipeEnabled ||
    a.showFileIcon !== b.showFileIcon ||
    a.nameLines !== b.nameLines
  ) {
    return false;
  }
  if (
    x.id !== y.id ||
    x.name !== y.name ||
    x.phase !== y.phase ||
    x.service !== y.service ||
    x.cloudProgress !== y.cloudProgress ||
    x.noPeers !== y.noPeers ||
    x.totalSize !== y.totalSize ||
    x.retryAtMs !== y.retryAtMs ||
    x.error?.code !== y.error?.code ||
    x.files.length !== y.files.length ||
    !x.files.every((f, i) => sameFile(f, y.files[i]))
  ) {
    return false;
  }
  // The sums the line reads. A child that only moves bytes changes `downloaded`; the others change what the card offers.
  const p = a.row.children;
  const q = b.row.children;
  return (
    p.length === q.length &&
    p.every((d, i) => {
      const e = q[i];
      return d.id === e.id && d.state === e.state && d.pausedBy === e.pausedBy && d.downloaded === e.downloaded && d.size === e.size && d.downBps === e.downBps && d.fileMissing === e.fileMissing;
    })
  );
}

export const DebridCard = memo(DebridCardImpl, same);

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    card: {
      minHeight: CARD_HEIGHT,
      marginHorizontal: spacing.lg,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.lg,
      overflow: 'hidden',
    },
    press: {
      flexGrow: 1,
      flexDirection: 'row',
      gap: spacing.md,
      paddingLeft: spacing.lg,
      paddingRight: touch.min + spacing.sm,
      paddingVertical: spacing.md,
    },
    rail: { width: 24, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
    body: { flex: 1, gap: spacing.sm, justifyContent: 'space-between' },
    actionAnchor: { position: 'absolute', right: spacing.sm, top: '50%', marginTop: -22, width: touch.min, height: touch.min },
    cardSelected: { borderColor: c.accent, backgroundColor: alpha(c.accent, 0.08) },
    name: { ...type.mono, fontSize: type.size.md, lineHeight: NAME_LINE, color: c.text, flex: 1 },
  });
