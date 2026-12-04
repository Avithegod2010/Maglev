import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { maglevEngine } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useSettings } from '../../context/SettingsContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, alpha, radius, spacing, type, touch } from '../../constants/theme';
import { Banner, Button, Chip, IconButton, ListRow, PressableScale, Sheet, TextField } from '../ui';
import { useListsVersion } from '../../utils/lists/hooks';
import { listSubtitleEntries } from '../../utils/lists';
import { enabledProviders, providerEnabled } from '../../utils/subtitles/providers';
import { buildQuery, searchSubtitles, type PreparedSubtitle } from '../../utils/subtitles/search';
import { acceptPrivacy, effectiveLanguages, needsPrivacyNotice } from '../../utils/subtitles/prefs';
import { LANGUAGES, languageName } from '../../utils/subtitles/languages';
import {
  CANCEL_EDIT_BUTTON,
  CLEAR_NAME_LABEL,
  downloadButton,
  DOWNLOAD_PICK,
  DOWNLOAD_WAIT,
  HEARING_IMPAIRED_TAG,
  COPIES_FULL_TITLE,
  KEEP_BOTH_NOTE,
  NO_OTHER_ROWS,
  NAME_TAKEN_ACTIONS,
  NAME_TAKEN_TITLE,
  FITS_THIS_FILE,
  NOT_THIS_RELEASE,
  PROBABLY_FITS,
  NOTICE_CONTINUE,
  NOTICE_NOT_NOW,
  CHANGE_NAME_LABEL,
  ROW_BUTTONS,
  SEARCH_FOR_LABEL,
  SEARCHING_FOR_LABEL,
  SEARCH_BUTTON,
  TIMING_MAY_BE_OFF,
  TYPE_A_TITLE,
  USE_FILE_NAME,
  OTHER_LANGUAGE_TAB,
  SHEET_TITLE,
  alreadyHasCopy,
  errorCopy,
  noResultsDetail,
  noSubtitlesFound,
  offSourcesLine,
  privacyNotice,
  searchEndLine,
  searchingSources,
  turnOnMoreSources,
} from '../../utils/subtitles/copy';
import { looksLikeAnime } from '../../utils/subtitles/offSources';
import { useSubtitleOffSources } from './useSubtitleEntry';
import { SUBTITLE_PROVIDERS } from '../../utils/subtitles/providers';
import { useOpenSubtitlesPrefs } from '../../utils/subtitles/opensubtitlesApp';
import { effectiveAllowance } from '../../utils/subtitles/opensubtitlesMachine';
import { formatResetClock } from '../../utils/subtitles/opensubtitlesPrefs';
import { openSubtitlesProvider } from '../../utils/subtitles/providers/opensubtitles';
import { subtitleSettingsCopy } from '../../constants/copy';
import {
  downloadAndSave,
  errorFromThrown,
  hashIfComplete,
  looksOffline,
  noAnswerCount,
  savedToast,
  toFlowError,
  type SaveRunResult,
  type SubtitleTarget,
} from './flow';
import { CLOSED, canDownload, cardStateFor, draftTitleOk, handBackOf, isSaveStageError, nothingLooksRight, rowHas, rowKey, rowsOf, searchNote, searchText, selectedRow, sheetReducer, showsDownload, showsList, tabStatus, tabsOf, type SheetState } from './sheetMachine';
import { SubtitleSkeleton } from './SubtitleSkeleton';
import { forgetState, recordState } from './stateStore';
import { beginWrite, handBack, holdVideo, markSaved, writesDone } from '../../utils/subtitles/requests';
import { hasExistingSubtitle } from '../../utils/subtitles/existing';

interface Props {
  /** The video to find subtitles for, or null when the sheet is closed. */
  target: SubtitleTarget | null;
  onClose: () => void;
  /** How it opens: on the results (default), or with the "Searching for" field already open. */
  initial?: 'results' | 'edit-name';
}

/** The folder toast's words. The engine's own text is never shown: it can carry a path. */
const CANT_OPEN_FOLDER = "Maglev can't open this folder.";

const nameOf = (id: string): string => SUBTITLE_PROVIDERS.find((p) => p.id === id)?.name ?? id;

/**
 * The result sheet: one-time notice, language tabs, grouped results, Download subtitle, and the plain
 * errors. All rules live in `sheetMachine.ts` and `flow.ts`; this component runs the search and the save.
 */
export function SubtitleSheet({ target, onClose, initial = 'results' }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { height } = useWindowDimensions();
  const { settings, updateSettings } = useSettings();
  const { showNotice } = useMaglevEngine();
  const listsVersion = useListsVersion();
  const [state, dispatch] = useReducer(sheetReducer, CLOSED);
  const [picker, setPicker] = useState(false);
  // "Turn on more sources" hides the sheet while Settings is open; coming back runs the search again.
  const [away, setAway] = useState<string | null>(null);
  const blurred = useRef(false);
  const focused = useIsFocused();
  const [runKey, setRunKey] = useState(0);
  const [dlKey, setDlKey] = useState(0);
  const prevPhase = useRef(state.phase);
  const stateRef = useRef(state);
  stateRef.current = state;
  const prepared = useRef<{ key: string; value: PreparedSubtitle } | null>(null);
  const queryRef = useRef<ReturnType<typeof buildQuery> | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  // The video the last OPEN was for, and the sheet's state while open for it: what a close hands back.
  const openFor = useRef<string | null>(null);
  const lastOpen = useRef<{ videoPath: string; state: SheetState } | null>(null);
  if (state.phase !== 'closed' && openFor.current) lastOpen.current = { videoPath: openFor.current, state };

  const osPrefs = useOpenSubtitlesPrefs();
  const osAllowance = effectiveAllowance(osPrefs, Date.now());
  const sub = settings.subtitles;
  const osSourceOn = sub.enabled && providerEnabled(openSubtitlesProvider, sub, listSubtitleEntries());
  const providers = useMemo(
    () => enabledProviders(sub, listSubtitleEntries()),
    // The signed list can change without the settings changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sub, listsVersion],
  );
  const languages = useMemo(() => effectiveLanguages(sub), [sub]);
  const offSources = useSubtitleOffSources(looksLikeAnime(target?.fileName ?? ''));
  const providersRef = useRef(providers);
  providersRef.current = providers;

  // Open: reset the machine for this video. The sheet never opens with the switch off or no source on.
  const targetKey = target?.videoPath ?? null;
  useEffect(() => {
    if (!targetKey) {
      openFor.current = null;
      dispatch({ type: 'CLOSE' });
      return;
    }
    if (!sub.enabled || providersRef.current.length === 0) {
      onClose();
      return;
    }
    prepared.current = null;
    openFor.current = targetKey;
    setPicker(false);
    // The field opens on the same words the row shows, "(2026)" and all.
    dispatch({ type: 'OPEN', languages, needsNotice: needsPrivacyNotice(sub), editName: initial === 'edit-name' ? searchText(targetRef.current?.fileName ?? '', null) : undefined });
    setRunKey((k) => k + 1);
    // Re-run only when the video changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  // While open, the sheet owns the video: an automatic search for it stops and none starts. Closing without a save
  // gives the automatic run what this sheet found, so its row never stays on "Getting subtitles…".
  useEffect(() => {
    const t = targetRef.current;
    if (!t) return;
    const release = holdVideo(t.ownerKey, t.videoPath);
    return () => {
      const last = lastOpen.current?.videoPath === t.videoPath ? lastOpen.current.state : null;
      lastOpen.current = null;
      const back = last ? handBackOf(last, t.complete) : null;
      const written = back ? handBack(t.ownerKey, t.videoPath, t.existing?.videoPath ?? null, back) : null;
      if (written === 'needs-pick' || written === 'none') {
        recordState(t, { state: written === 'needs-pick' ? 'needs-look' : 'none', lang: back?.otherLang ?? last?.languages[0] ?? '', file: '', savedAt: Date.now() });
      }
      release();
    };
  }, [targetKey]);

  // Search: runs on entering the searching phase.
  useEffect(() => {
    const t = targetRef.current;
    if (!t || stateRef.current.phase !== 'searching') return;
    const ctl = new AbortController();
    void (async () => {
      // Only a finished file is read for its fingerprint, and a typed name never sends one.
      const typed = stateRef.current.searchName;
      const h = typed ? { videoBytes: t.videoBytes, missing: false, hash: undefined } : await hashIfComplete(t, maglevEngine);
      if (ctl.signal.aborted) return;
      if (h.missing) {
        dispatch({ type: 'SEARCH_FAILED', error: toFlowError('missing') });
        return;
      }
      const file = { fileName: t.fileName, videoBytes: h.videoBytes, hash: h.hash, searchName: typed ?? undefined };
      queryRef.current = buildQuery(file, stateRef.current.languages);
      try {
        const res = await searchSubtitles(file, {
          providers: providersRef.current,
          languages: stateRef.current.languages,
          hearingImpaired: sub.hearingImpaired,
          signal: ctl.signal,
          onUpdate: (u) => {
            if (!ctl.signal.aborted) dispatch({ type: 'SEARCH_UPDATE', ranked: u.ranked, sources: u.sources, done: u.done });
          },
        });
        if (ctl.signal.aborted) return;
        const answered = res.sources.some((s) => s.state === 'done' || s.state === 'empty');
        if (!answered && res.sources.length > 0) {
          const first = res.sources[0];
          const code = looksOffline(res.sources) ? 'offline' : first.state === 'limit' ? 'limit' : first.state === 'timeout' ? 'timeout' : 'error';
          dispatch({ type: 'SEARCH_FAILED', error: toFlowError(code, { source: nameOf(first.providerId) }) });
        }
      } catch (e) {
        if (!ctl.signal.aborted) dispatch({ type: 'SEARCH_FAILED', error: errorFromThrown(e) });
      }
    })();
    return () => ctl.abort();
    // The search restarts only on a new run key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runKey]);

  // Download and save: runs on entering downloading (also after Replace / Keep both).
  useEffect(() => {
    const t = targetRef.current;
    const s = stateRef.current;
    if (!t || s.phase !== 'downloading') return;
    const row = selectedRow(s);
    // The row's sources, best first: the first that works is used.
    const copies = row ? row.sources.flatMap((c) => {
      const p = providersRef.current.find((x) => x.id === c.providerId);
      return p ? [{ candidate: c, provider: p }] : [];
    }) : [];
    if (!row || copies.length === 0) {
      dispatch({ type: 'DOWNLOAD_FAILED', error: toFlowError('error') });
      return;
    }
    const ctl = new AbortController();
    const key = rowKey(row);
    void (async () => {
      // One writer per video: a write still under way (an automatic save, or this sheet's from before) ends first.
      await writesDone(t.ownerKey, t.videoPath);
      if (ctl.signal.aborted) return;
      const endWrite = beginWrite(t.ownerKey, t.videoPath);
      const q = queryRef.current ?? buildQuery({ fileName: t.fileName, videoBytes: t.videoBytes }, s.languages);
      const reuse = prepared.current?.key === key ? prepared.current.value : null;
      let out: SaveRunResult = { status: 'failed', error: toFlowError('error') };
      try {
        for (const [i, copy] of copies.entries()) {
          out = await downloadAndSave(
            {
              candidate: copy.candidate,
              provider: copy.provider,
              sourceName: copy.provider.name,
              target: t,
              query: q,
              choice: s.pendingChoice ?? 'normal',
              // Replace or Keep both reuses the file already downloaded; the copies of one row share language and format.
              prepared: i === 0 ? reuse : null,
              signal: ctl.signal,
            },
            { unzip: (b64) => maglevEngine.unzipSubtitles(b64), save: (v, n, b64, r) => maglevEngine.saveSubtitle(v, n, b64, r) },
          );
          // Another source of the same release is tried only when this one's download failed, not the save.
          if (ctl.signal.aborted || out.status !== 'failed' || isSaveStageError(out.error.code) || reuse) break;
        }
      } finally {
        endWrite();
      }
      if (ctl.signal.aborted) {
        // The sheet was closed while the native save was running. The file is on disk, so the
        // card still gets its saved state (and the toast) even though the sheet no longer listens.
        if (out.status === 'saved') {
          recordState(t, { state: 'saved', lang: out.language, file: out.fileName, savedAt: Date.now() });
          markSaved(t.ownerKey, t.existing?.videoPath ?? null);
          showNotice({ message: savedToast(out.language) }, 4000);
        }
        return;
      }
      if (out.status === 'saved') {
        dispatch({ type: 'SAVED', fileName: out.fileName, language: out.language });
      } else if (out.status === 'copies-full') {
        dispatch({ type: 'COPIES_FULL', fileName: out.fileName });
      } else if (out.status === 'name-taken') {
        prepared.current = { key, value: out.prepared };
        dispatch({ type: 'NAME_TAKEN', fileName: out.fileName });
      } else {
        dispatch({ type: 'DOWNLOAD_FAILED', error: out.error });
      }
    })();
    return () => ctl.abort();
    // Restarts for a new download attempt only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dlKey]);

  // Keep the card icon in step with the phase, and confirm a save with a toast.
  useEffect(() => {
    const t = targetRef.current;
    const prev = prevPhase.current;
    prevPhase.current = state.phase;
    if (!t) return;
    const w = cardStateFor(prev, state, Date.now());
    if (w === 'clear') forgetState(t);
    else if (w) {
      recordState(t, w);
      // The request for this video follows, so a later "name taken" never wipes the saved mark.
      if (w.state === 'saved') markSaved(t.ownerKey, t.existing?.videoPath ?? null);
    }
    if (state.phase === 'saved') {
      showNotice({ message: savedToast(state.savedLang ?? state.language) }, 4000);
      // The sheet closes on a save: stop asking the sources still out, so they cost no more data.
      setRunKey((k) => k + 1);
      onClose();
    }
    // The phase is what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  // Back from Settings: search again once, and only when the set of sources on has changed.
  useEffect(() => {
    if (away === null) return;
    if (!focused) {
      blurred.current = true;
      return;
    }
    if (!blurred.current) return;
    blurred.current = false;
    const changed = providers.map((p) => p.id).join(',') !== away;
    setAway(null);
    if (changed && providers.length > 0 && stateRef.current.phase !== 'closed') send({ type: 'RETRY_SEARCH' });
    // Only the focus matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, away]);

  const send = useCallback((e: Parameters<typeof dispatch>[0]) => {
    dispatch(e);
    if (e.type === 'NOTICE_CONTINUE' || e.type === 'RETRY_SEARCH' || e.type === 'SEARCH_NAME' || e.type === 'USE_FILE_NAME') setRunKey((k) => k + 1);
    if (e.type === 'DOWNLOAD' || e.type === 'CHOOSE') setDlKey((k) => k + 1);
  }, []);

  const close = useCallback(() => {
    // Closing during a download or the name question forgets the "getting" state.
    const t = targetRef.current;
    if (t && (stateRef.current.phase === 'downloading' || stateRef.current.phase === 'name-taken')) forgetState(t);
    dispatch({ type: 'CLOSE' });
    // New keys end the running search and stop the download's wait. A save already handed to the native side still
    // finishes; the download effect records it for the card.
    setRunKey((k) => k + 1);
    setDlKey((k) => k + 1);
    onClose();
  }, [onClose]);

  // Back, the backdrop and a drag step back first: from the language list to the sheet, from the edit mode to the
  // list. Only from the list do they close the sheet.
  const pickerRef = useRef(picker);
  pickerRef.current = picker;
  const requestClose = useCallback(() => {
    if (pickerRef.current) setPicker(false);
    else if (stateRef.current.editing) send({ type: 'CANCEL_EDIT' });
    else close();
  }, [close, send]);

  const continueNotice = () => {
    updateSettings(acceptPrivacy());
    send({ type: 'NOTICE_CONTINUE' });
  };

  const openFolder = () => {
    const key = target?.ownerKey ?? '';
    const id = key.slice(2);
    const call = key.startsWith('d:') ? maglevEngine.openDownloadFolder(id) : maglevEngine.openFolder(id);
    void call.then((r) => {
      if (!r.ok) showNotice({ message: CANT_OPEN_FOLDER });
    });
  };

  const runAction = (kind: string) => {
    switch (kind) {
      case 'retry':
        if (state.phase === 'failed') send({ type: 'RETRY_SEARCH' });
        else send({ type: 'DOWNLOAD' });
        break;
      case 'other-language':
        setPicker(true);
        break;
      case 'more-sources':
        blurred.current = false;
        setAway(providers.map((p) => p.id).join(','));
        router.push('/settings/subtitle-sources' as never);
        break;
      case 'opensubtitles-settings':
        blurred.current = false;
        setAway(providers.map((p) => p.id).join(','));
        router.push('/settings/opensubtitles' as never);
        break;
      case 'other-source':
        close();
        router.push('/settings/subtitles' as never);
        break;
      case 'open-folder':
        openFolder();
        break;
      case 'pick-another':
        // A row that failed is not picked again in this sheet.
        send({ type: 'PICK_ANOTHER' });
        break;
      case 'keep-both':
        // Save a second copy when Replace is refused.
        send({ type: 'CHOOSE', choice: 'keep-both' });
        break;
      default:
        close();
    }
  };

  const visible = !!target && state.phase !== 'closed' && away === null;
  const tabs = tabsOf(state);
  const rows = rowsOf(state);
  const status = tabStatus(state);
  const noAnswer = noAnswerCount(state.sources);
  const asked = state.sources.filter((s) => s.state !== 'searching').length;
  const maxList = Math.round(height * 0.42);
  const busy = state.phase === 'downloading';
  const listed = showsList(state.phase);

  // The "Searching for" row and the edit mode.
  const detectedTyping = target ? searchText(target.fileName, null, true) : '';
  const shownText = target ? searchText(target.fileName, state.searchName) : '';
  const draftOk = draftTitleOk(state.draft);
  const draftBad = state.draft.trim() !== '' && !draftOk;
  // The field holds the same words the row shows, "(2026)" included.
  const startEdit = () => send({ type: 'EDIT_NAME', draft: shownText });
  const submitName = () => {
    if (draftOk) send({ type: 'SEARCH_NAME', detected: detectedTyping });
  };
  const note = target && state.searchDone ? searchNote(state, target.complete) : null;
  const hasCopy = !!target?.existing && hasExistingSubtitle(target.existing.videoPath, state.language, target.existing.files);

  const chips = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabs} accessibilityRole="tablist">
      {tabs.map((code) => (
        <Chip key={code} label={languageName(code)} role="radio" selected={code === state.language} disabled={busy} onPress={() => send({ type: 'PICK_TAB', language: code })} />
      ))}
      <Chip label={OTHER_LANGUAGE_TAB} disabled={busy} onPress={() => setPicker(true)} />
    </ScrollView>
  );

  const body = () => {
    if (state.phase === 'notice') {
      return (
        <View style={styles.stack}>
          <Text style={styles.body}>{privacyNotice(providers.map((p) => p.name))}</Text>
          <Button label={NOTICE_CONTINUE} fullWidth onPress={continueNotice} />
          <Button label={NOTICE_NOT_NOW} variant="ghost" fullWidth onPress={close} />
        </View>
      );
    }
    if (state.phase === 'name-taken') {
      return (
        <View style={styles.stack}>
          <Text style={styles.heading}>{state.copiesFull ? COPIES_FULL_TITLE : NAME_TAKEN_TITLE}</Text>
          <Text style={styles.mono} numberOfLines={2} ellipsizeMode="middle">
            {state.takenName}
          </Text>
          <Button label={NAME_TAKEN_ACTIONS.replace} fullWidth onPress={() => send({ type: 'CHOOSE', choice: 'replace' })} />
          {state.copiesFull ? null : (
            <>
              <Button label={NAME_TAKEN_ACTIONS.keepBoth} variant="secondary" fullWidth onPress={() => send({ type: 'CHOOSE', choice: 'keep-both' })} />
              <Text style={styles.hint}>{`Keep both saves a second file. ${KEEP_BOTH_NOTE}`}</Text>
            </>
          )}
          <Button label={NAME_TAKEN_ACTIONS.cancel} variant="ghost" fullWidth onPress={() => send({ type: 'CHOOSE', choice: 'cancel' })} />
        </View>
      );
    }
    if (state.phase === 'failed' && state.error) {
      return (
        <View style={styles.stack}>
          <Banner tone="danger" title={state.error.message} actionLabel={state.error.action} onAction={() => runAction(state.error!.actionKind)} />
          <Button label="Close" variant="ghost" fullWidth onPress={close} />
        </View>
      );
    }
    if (picker) {
      return (
        // The list gives up height to the Back button under it, so its last row scrolls clear of the button.
        <View style={[styles.stack, styles.shrink]}>
          <ScrollView style={[styles.shrink, { maxHeight: maxList + 80 }]} contentContainerStyle={styles.pickerList} keyboardShouldPersistTaps="handled">
            {LANGUAGES.map((l) => (
              <ListRow
                key={l.code}
                title={l.name}
                subtitle={l.native !== l.name ? l.native : undefined}
                selected={l.code === state.language}
                onPress={() => {
                  setPicker(false);
                  send({ type: 'PICK_OTHER', language: l.code });
                }}
              />
            ))}
          </ScrollView>
          <Button label="Back" variant="ghost" fullWidth onPress={() => setPicker(false)} />
        </View>
      );
    }
    if (state.editing) {
      // The edit mode: only the new search. The list and the Download bar come back on Search or Cancel.
      return (
        <View style={[styles.stack, styles.shrink]}>
          <View style={styles.editHead}>
            <Text style={[styles.hint, draftBad && styles.hintDanger]}>{draftBad ? TYPE_A_TITLE : SEARCH_FOR_LABEL}</Text>
            <Button label={CANCEL_EDIT_BUTTON} variant="ghost" onPress={() => send({ type: 'CANCEL_EDIT' })} />
          </View>
          <TextField
            onSurface
            size="lg"
            value={state.draft}
            onChangeText={(t) => send({ type: 'DRAFT_CHANGE', draft: t })}
            placeholder={TYPE_A_TITLE}
            mono
            clearable
            clearLabel={CLEAR_NAME_LABEL}
            returnKeyType="search"
            onSubmitEditing={submitName}
            autoCorrect={false}
            autoFocus
            accessibilityLabel={SEARCH_FOR_LABEL}
          />
          <View style={styles.quietAction}>
            <Button label={USE_FILE_NAME} variant="ghost" onPress={() => send({ type: 'USE_FILE_NAME' })} />
          </View>
          {chips}
          <Button label={SEARCH_BUTTON} fullWidth disabled={!draftOk} onPress={submitName} />
        </View>
      );
    }
    return (
      // flexShrink lets the result list give up height on short screens, so Download stays on screen.
      <View style={[styles.stack, styles.shrink]}>
        {/* The "Searching for" row: the name the search runs on. The pencil turns on the edit mode. */}
        <View style={styles.nameRow}>
          <View style={styles.nameText}>
            <Text style={styles.hint}>{SEARCHING_FOR_LABEL}</Text>
            <Text style={styles.searchText} numberOfLines={1} ellipsizeMode="tail">
              {shownText}
            </Text>
          </View>
          {/* Pixelarticons' pencil points left; mirrored, it leans the way a hand writes. */}
          <View style={styles.mirror}>
            <IconButton icon="pencil" accessibilityLabel={CHANGE_NAME_LABEL} disabled={busy} onPress={startEdit} />
          </View>
        </View>

        {chips}

        {/* One slot above the rows: how far the search is, then, once done, the timing warning when nothing fits. */}
        {!state.searchDone && status !== 'nothing' ? (
          <Text style={styles.hint} accessibilityLiveRegion="polite">
            {searchingSources(asked, state.sources.length)}
          </Text>
        ) : null}
        {state.searchDone && status === 'rows' && nothingLooksRight(state) ? (
          <Text style={styles.hint}>
            {`${NOT_THIS_RELEASE} `}
            <Text style={styles.warn}>{TIMING_MAY_BE_OFF}</Text>
          </Text>
        ) : null}

        {status === 'searching' ? <SubtitleSkeleton /> : null}

        {status === 'nothing' ? (
          <View style={styles.stack}>
            <Text style={styles.heading}>{hasCopy ? alreadyHasCopy(state.language) : noSubtitlesFound(state.language)}</Text>
            <Text style={styles.hint}>{noResultsDetail(shownText, state.sources.length, noAnswer)}</Text>
            <View style={styles.actions}>
              <Button label={ROW_BUTTONS.editName} variant="secondary" onPress={startEdit} />
              <Button label={errorCopy('nothing').action} variant="secondary" onPress={() => setPicker(true)} />
              {offSources.count > 0 && !hasCopy ? (
                <Button
                  label={turnOnMoreSources(offSources.count)}
                  variant="secondary"
                  accessibilityLabel={`${turnOnMoreSources(offSources.count)}. ${offSourcesLine(offSources.count, offSources.animeName)}`}
                  onPress={() => runAction('more-sources')}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        {status === 'rows' ? (
          <ScrollView style={[styles.shrink, { maxHeight: maxList }]} contentContainerStyle={styles.rows} keyboardShouldPersistTaps="handled">
            {rows.map((r) => {
              const key = rowKey(r);
              const on = state.selectedKey !== null && rowHas(r, state.selectedKey);
              const c = r.candidate;
              const tag = r.group === 'fits' ? FITS_THIS_FILE : r.group === 'probably' ? PROBABLY_FITS : null;
              const names = Array.from(new Set(r.sources.map((x) => nameOf(x.providerId))));
              const rest = [c.hearingImpaired ? HEARING_IMPAIRED_TAG : null, ...names].filter(Boolean).join(' · ');
              return (
                <PressableScale
                  key={key}
                  testID="subtitle-result"
                  onPress={() => send({ type: 'SELECT', key })}
                  disabled={busy}
                  scaleTo={0.99}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on, disabled: busy }}
                  accessibilityLabel={[c.releaseName, tag, rest].filter(Boolean).join(', ')}
                  style={[styles.row, on && styles.rowOn]}
                >
                  <Text style={styles.release} numberOfLines={2} ellipsizeMode="middle">
                    {c.releaseName}
                  </Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {tag ? <Text style={r.group === 'fits' ? styles.fit : undefined}>{tag}</Text> : null}
                    {tag && rest ? ' · ' : ''}
                    {rest}
                  </Text>
                </PressableScale>
              );
            })}
          </ScrollView>
        ) : null}
        {/* The end of the search: one quiet line under the rows. */}
        {status === 'rows' && state.searchDone ? <Text style={styles.hint}>{searchEndLine(state.sources.length, rows.length, noAnswer)}</Text> : null}

        {osSourceOn && osPrefs.keyState === 'rejected' && listed ? (
          <Banner
            tone="danger"
            title={subtitleSettingsCopy.opensubtitles.sheet.rejectedTitle}
            actionLabel={subtitleSettingsCopy.opensubtitles.sheet.openSettings}
            onAction={() => runAction('opensubtitles-settings')}
          />
        ) : osSourceOn && osAllowance.state === 'exhausted' && listed ? (
          <Banner
            tone="warning"
            title={subtitleSettingsCopy.opensubtitles.sheet.quotaUsedUp(formatResetClock(osAllowance.resetAt))}
            actionLabel={subtitleSettingsCopy.opensubtitles.sheet.openSettings}
            onAction={() => runAction('opensubtitles-settings')}
          />
        ) : null}

        {state.error && listed ? (
          <Banner tone="danger" title={state.error.message} actionLabel={state.error.action} onAction={() => runAction(state.error!.actionKind)} />
        ) : null}
        {state.noneLeft && listed ? <Text style={styles.hint}>{NO_OTHER_ROWS}</Text> : null}
        {state.keepBothNote && busy ? <Text style={styles.hint}>{KEEP_BOTH_NOTE}</Text> : null}
        {/* One muted line under the results. */}
        {note && listed && status === 'rows' ? <Text style={styles.hint}>{note}</Text> : null}
        {osSourceOn && osPrefs.keyState === 'working' && osAllowance.remaining !== null && osAllowance.limit !== null && listed && status === 'rows' ? (
          <Text style={styles.hint}>{subtitleSettingsCopy.opensubtitles.sheet.quotaLeft(osAllowance.remaining, osAllowance.limit)}</Text>
        ) : null}

        {/* The Download bar, in the same place throughout: greyed until a row is chosen, gone when nothing was found. */}
        {showsDownload(state) ? (
          <Button
            label={canDownload(state) || busy ? downloadButton(languageName(state.language)) : state.searchDone ? DOWNLOAD_PICK : DOWNLOAD_WAIT}
            fullWidth
            loading={busy}
            disabled={!canDownload(state) && !busy}
            onPress={() => send({ type: 'DOWNLOAD' })}
          />
        ) : null}
      </View>
    );
  };

  return (
    <Sheet visible={visible} onClose={requestClose} title={SHEET_TITLE} subtitle={target?.fileName} subtitleBreakAnywhere stableHeight scroll={false}>
      {body()}
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    stack: { gap: spacing.sm },
    shrink: { flexShrink: 1 },
    tabsScroll: { flexGrow: 0, flexShrink: 0 },
    hintDanger: { color: c.danger },
    body: { ...type.body, fontSize: type.size.lg, color: c.text },
    heading: { ...type.bodyStrong, fontSize: type.size.lg, color: c.text },
    mono: { ...type.mono, fontSize: type.size.md, color: c.textMuted },
    hint: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    warn: { color: c.warning },
    fit: { color: c.success },
    tabs: { gap: spacing.sm, paddingVertical: spacing.xs },
    rows: { gap: spacing.xs },
    pickerList: { paddingBottom: spacing.sm },
    row: { minHeight: 56, justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface },
    rowOn: { borderColor: c.accent, backgroundColor: alpha(c.accent, 0.08) },
    release: { ...type.mono, fontSize: type.size.md, color: c.text },
    meta: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: touch.min },
    nameText: { flex: 1, justifyContent: 'center' },
    searchText: { ...type.mono, fontSize: type.size.md, color: c.text },
    mirror: { transform: [{ scaleX: -1 }] },
    editHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    quietAction: { alignItems: 'flex-start' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  });
