import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { consumeTrustedShare, maglevEngine, sanitizeFileName, type SignInMode, type SignInUse } from 'maglev-engine';
import { useTheme } from '../context/ThemeContext';
import { useMaglevEngine } from '../context/EngineContext';
import { useSettings } from '../context/SettingsContext';
import { ThemeColors, radius, spacing, type } from '../constants/theme';
import { haptic } from '../constants/haptics';
import { audioCopy, banners, empty, mobileDataLine, notices, photoCopy, videoReadErrorTitle } from '../constants/copy';
import { hostOf } from '../utils/browserUrl';
import { ArrivalSlide, useArrival } from '../components/ui/ArrivalSlide';
import { Banner, Button, EmptyBlock, ExperimentalTag, ListRow, MorphButton, ProgressBar, RadioCard, Screen, SegmentedControl, Sheet, TextField, Toggle, useMorphSettle } from '../components/ui';
import { Checkbox } from '../components/detail/Checkbox';
import { ChipGroup } from '../components/settings/SettingsParts';
import { pickFolderForThisDownload } from '../utils/downloadFolder';
import { buildSavePreview } from '../utils/sortDestination';
import { useDownloadAdmission } from '../utils/useDownloadAdmission';
import { START_ENGINE_LABEL, engineStoppedBody, isEngineStopped } from '../utils/addErrorNotice';
import { effectiveLanguages } from '../utils/subtitles/prefs';
import { isPlaylistUrl } from '../utils/videoPlaylist';
import { openBrowser } from '../utils/browser/openBrowser';
import { useBrowserPrefs } from '../utils/prefs/browser';
import { audioFormatOf, statsOption, videoFormat } from '../utils/stats/tag';
import { photoFormatOf } from '../utils/stats/media';
import { NextTimeQuestion, SignInErrorBlock, useNextTimeQuestion } from '../components/videoSites/SignInBlock';
import { isSignInCode, openSignInTab, startFailureText } from '../utils/signIn';
import { signInCopy } from '../constants/copy';
import {
  OPTIONS_COPY as C, activeModeOf, allQueueQuality, answerIsFresh, containerName, modeChoices, modeOptions, msLeftOfReadLimit, msUntilStale, mp3RowLabel, optionKey, splitSubtitles,
  subtitleSummary, youllGet, type DownloadMode,
} from '../utils/downloadOptions';
import {
  MP3_BITRATES, OPUS_NOTE, audioLadder, audioOptionFor, audioSaveOf, effectiveFormat, fallbackNote, formatsOffered, mp3AboveSource, mp3Kbps,
  pickRung, resolvedFormat, rungEstimate, rungLabel, sourceFor, type AudioFormatPref, type AudioRung, type AudioSave, type Mp3BitratePref,
} from '../utils/audioLadder';
import { coverPath, dropCover, fetchCover } from '../utils/audioCover';
import {
  applySoundQuality, baseNameProblem, buildVideoSiteInfo, defaultSoundQuality, defaultVideoOption, defaultSubtitlePicks, engineHeaders, errorEndsHere,
  languageName, partsOption, phoneTrackKey, soundAfterLanguageChange, soundLanguageLabel, soundLanguageName, soundLanguageTag, suggestedBaseName,
  videoSiteErrorAction, videoSiteErrorMessage, siteDisplayName, photoBaseName, photoPage, postLink, type SoundQuality, type VideoSiteErrorDetails,
  type VideoSiteOption, type VideoSitePhoto, type VideoSitePostVideo,
} from '../utils/videoSites';
import { startVideoSiteStream } from '../utils/videoSiteStream';
import { partsSegments } from '../utils/prefs/linkDownloads';

/** `ask`: a link nothing vouched for waits for a tap. `reading`: a read is running. `open`: the choices. `error`: the read failed. */
type Phase = 'ask' | 'reading' | 'open' | 'error';

/** The text of a duration in seconds, "4:12" or "1:02:03". */
function clock(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The switch's words for each kind. */
const MODE_LABEL: Record<DownloadMode, string> = { all: photoCopy.allLabel, video: C.video, audio: C.audio, photo: photoCopy.label };

/** The extension of a file name with its dot, or "". */
const dotExt = (ext: string) => (ext ? `.${ext}` : '');

/**
 * Download options: every choice for one video link (picture quality, sound language and quality, subtitles, file
 * name, folder). Opened by the Quick card's More options (`?url=&holder=`, which takes over the card's running read) or
 * from a link. The read is killed when the screen is left, and it never waits more than 3 minutes. Choices apply to
 * this download only.
 */
export default function DownloadOptionsScreen() {
  const params = useLocalSearchParams<{ url?: string; holder?: string; since?: string; signInTicket?: string; from?: string; account?: string; private?: string }>();
  const router = useRouter();
  const url = typeof params.url === 'string' ? params.url.trim() : '';
  const ticket = typeof params.signInTicket === 'string' ? params.signInTicket.trim() : '';
  // The Quick card's Sign in to {site} arrives with a one-shot ticket. The ticket leaves the route first, so a remount,
  // a rotation or the read after Back to the video never fires it again; then the engine says which site it was for.
  const ticketTaken = useRef(false);
  useEffect(() => {
    if (!ticket || ticketTaken.current) return;
    ticketTaken.current = true;
    router.setParams({ signInTicket: undefined });
    void maglevEngine.signInTakeTicket(ticket).then((res) => {
      if (res.ok && res.site) openSignInTab(router, res.site, url);
    });
  }, [ticket, router, url]);
  const holder = typeof params.holder === 'string' && params.holder ? params.holder : null;
  const since = typeof params.since === 'string' && /^\d{1,15}$/.test(params.since) ? Number(params.since) : null;
  // A second link opened while this screen is on top may only change the params: the key starts the screen over, so
  // one video's answer is never used for another link.
  // Add a link hands a post with photos over with `from=add-link`. The app's own links never carry `from` from outside
  // (the native intent strips it), so it vouches for the link like the Quick card does: the read starts without a second tap.
  // `account=on` is the account choice that read already succeeded with, and `private=1` keeps the host out of Stats.
  const handoff = params.from === 'add-link';
  return (
    <DownloadOptions
      key={`${url}|${holder ?? ''}`}
      url={url}
      holder={holder}
      since={since}
      handoff={handoff}
      account={handoff && params.account === 'on' ? 'on' : null}
      privateOpen={params.private === '1'}
    />
  );
}

function DownloadOptions({ url, holder, since, handoff, account, privateOpen }: { url: string; holder: string | null; since: number | null; handoff: boolean; account: SignInMode | null; privateOpen: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { defaultStoragePath, storageStatus, probeStream, startDownload, showNotice, onMeteredNetwork, restartEngine } = useMaglevEngine();
  const { settings } = useSettings();
  // The Video sites defaults are where this screen starts; every change below is for this download only.
  const [videoPrefs] = useBrowserPrefs();

  const [phase, setPhase] = useState<Phase>(url ? 'ask' : 'error');
  const [errorCode, setErrorCode] = useState<string | null>(url ? null : 'SITE_FAILED');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<VideoSiteErrorDetails | null>(null);
  // The trimmed read and when it was read. The info is rebuilt from it when the sound language changes.
  const [raw, setRaw] = useState<unknown>(null);
  const [readAt, setReadAt] = useState(0);
  const [trackKey, setTrackKey] = useState<string | null>(null);
  const [tier, setTier] = useState<SoundQuality | null>(null);
  const [pickKey, setPickKey] = useState<string | null>(null);
  const [mode, setMode] = useState<DownloadMode>(videoPrefs.videoType);
  // Audio only: the format, the rung and the MP3 bitrate the person picked on this screen. Null means "still the setting",
  // so a format the video can't make falls back with a note instead of being treated as a pick.
  const [formatPick, setFormatPick] = useState<AudioFormatPref | null>(null);
  const [rungPick, setRungPick] = useState<{ kbps: number | null; lossless: boolean } | null>(null);
  const [mp3Pick, setMp3Pick] = useState<Mp3BitratePref | null>(null);
  // Photo and All: the places in the post you unticked (every photo and video starts ticked).
  const [itemOff, setItemOff] = useState<number[]>([]);
  // The switch was tapped on this screen: until then a post with photos and videos stays on All, whatever Save as says.
  const [modeTouched, setModeTouched] = useState(false);
  // A thumbnail that failed to load is left out, so the head never shows an empty box beside the title.
  const [failedThumb, setFailedThumb] = useState<string | null>(null);
  const [baseName, setBaseName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [subsOn, setSubsOn] = useState(false);
  const [subLangs, setSubLangs] = useState<string[]>([]);
  const [langOpen, setLangOpen] = useState(false);
  const [subsOpen, setSubsOpen] = useState(false);
  const [folderLabel, setFolderLabel] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addStopped, setAddStopped] = useState(false);
  // A read again behind the open form: `checking` while it runs, `updated` when Download asked for it and it landed.
  const [refresh, setRefresh] = useState<'checking' | null>(null);
  // Your account: what the last read said, whether the Your account row shows, and the person's pick for this screen.
  const [signInUse, setSignInUse] = useState<SignInUse | null>(null);
  const [accountSite, setAccountSite] = useState<string | null>(null);
  const [accountOn, setAccountOn] = useState(false);
  // The account mode later reads keep (the stale-answer read must not undo a pick); null until the person picks one.
  const accountModeRef = useRef<SignInMode | null>(null);
  const nextTime = useNextTimeQuestion(signInUse);

  // One read at a time: a new start kills the old read and makes its late answer count for nothing.
  const token = useRef(0);
  const readIdRef = useRef<string | null>(null);
  const limitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addingRef = useRef(false);
  const settleMorph = useMorphSettle();
  const refreshingRef = useRef(false);
  // Download was tapped while the answer was being checked again: it starts by itself when the new answer is in, so a
  // tap is never lost and never runs on links the check is about to replace.
  const startAfterReadRef = useRef(false);
  const [startAfterRead, setStartAfterRead] = useState(false);
  const [startTick, setStartTick] = useState(0);
  // Read when an answer lands: a re-read must not undo what you typed or ignore your subtitle languages, and the
  // callbacks below are created once.
  const nameTouchedRef = useRef(nameTouched);
  nameTouchedRef.current = nameTouched;
  const subtitleSettingsRef = useRef(settings.subtitles);
  subtitleSettingsRef.current = settings.subtitles;

  const dropLimit = () => {
    if (limitTimer.current) clearTimeout(limitTimer.current);
    limitTimer.current = null;
  };

  /** Kills the read this screen holds (`YouLeaveOptions`, and the start of a newer read). */
  const cancelRead = useCallback(() => {
    // An answer already on its way must not count after this (a playlist would still open its picker).
    token.current++;
    dropLimit();
    const id = readIdRef.current;
    readIdRef.current = null;
    if (id) void maglevEngine.videoSitesCancel(id);
  }, []);

  useEffect(() => cancelRead, [cancelRead]);

  const info = useMemo(() => (raw ? buildVideoSiteInfo(raw, { track: trackKey }) : null), [raw, trackKey]);
  const displayed = useMemo(() => (info ? (tier ? applySoundQuality(info, tier) : info.options) : []), [info, tier]);
  const photos: VideoSitePhoto[] = info?.photos ?? [];
  const videoItems = info?.videoItems ?? [];
  const choices = modeChoices(displayed, photos.length, videoItems.length);
  // A video with no audio row can't be saved as Audio, one with no picture row can only be, and a post of photos only is Photo.
  const activeMode: DownloadMode = activeModeOf(mode, choices, modeTouched);
  // Photo and All save items of the post (through the queue when there are several), not one row of the list below.
  const itemMode = activeMode === 'photo' || activeMode === 'all';
  // The item rows slide in as the list arrives, like the files of a torrent.
  const itemsArriving = useArrival(itemMode);
  // A single photo has no tick to untick: entering Photo from All, where it was unticked, still saves it.
  const photoPicks = photos.length === 1 && activeMode === 'photo' ? photos : photos.filter((p) => !itemOff.includes(p.position));
  const videoPicks = activeMode === 'all' ? videoItems.filter((v) => !itemOff.includes(v.position)) : [];
  const itemCount = photoPicks.length + videoPicks.length;
  const audioRow = displayed.find((o) => o.audioOnly) ?? null;
  const videoRows = displayed.filter((o) => !o.audioOnly);
  // Audio: every sound-only file the site offers becomes a ladder of rungs; a site with none (the sound is taken out of
  // a video) keeps the single Audio only row with M4A and MP3.
  const sources = info?.audioSources ?? [];
  const ladderMode = sources.length > 0;
  const formats: AudioFormatPref[] = ladderMode ? formatsOffered(sources) : ['m4a', 'mp3'];
  const audioFormat = effectiveFormat(formatPick ?? videoPrefs.audioFormat, sources);
  const formatFallback = ladderMode && formatPick === null ? fallbackNote(videoPrefs.audioFormat, audioFormat) : null;
  const mp3Rate: Mp3BitratePref = mp3Pick ?? videoPrefs.mp3Bitrate;
  const ladder: AudioRung[] = ladderMode ? audioLadder(sources, audioFormat) : [];
  const rung: AudioRung | null =
    (rungPick ? ladder.find((r) => r.kbps === rungPick.kbps && r.lossless === rungPick.lossless) : null) ?? pickRung(ladder, videoPrefs.audioQuality);
  const durationSec = info?.durationSec ?? null;
  const audioSource = rung ? sourceFor(rung) : null;
  const audioSave: AudioSave | null = audioSource ? audioSaveOf(audioSource, audioFormat, mp3Rate) : null;
  const audioEst = rung ? rungEstimate(rung, audioFormat, mp3Rate, durationSec) : null;
  // The picked row carries the estimate of what is saved (an MP3 is not the source's size), so the footer, the
  // mobile-data note and the free-space check all read one number.
  const audioPicked: VideoSiteOption | null =
    info && rung && audioSource && audioSave && audioEst
      ? { ...audioOptionFor(info, audioSource, audioSave, rungLabel(rung, audioFormat, mp3Rate, durationSec)), estBytes: audioEst.bytes, sizeExact: audioEst.exact }
      : null;
  const picked: VideoSiteOption | null =
    activeMode === 'audio' ? (ladderMode ? audioPicked : audioRow) : (videoRows.find((o) => optionKey(o) === pickKey) ?? defaultVideoOption(displayed, videoPrefs.streamQuality) ?? displayed[0] ?? null);
  const activeTier: SoundQuality = tier ?? defaultSoundQuality(picked, info?.audioOptions ?? []);
  const track = info?.audioTracks.find((t) => t.key === info.trackKey) ?? null;
  // A photo's size is not known before it downloads, so Photo has no space check here (the engine still has its own).
  const { doesntFit, noSpace } = useDownloadAdmission(itemMode ? null : (picked?.estBytes ?? null), phase === 'open');

  /**
   * Starts the read (`YouTapMoreOptions` with a [takeOver] holder, `OptionsReadsAgain` when the answer went stale,
   * `YouRetryOptions` after an error). Only one runs: a newer start kills the older one. A 3-minute timer kills a read
   * that never answers (`OptionsHardLimit`). A [quiet] read goes on behind the open form (the typing, sheets and
   * choices stay); it only shows an error when [fromDownload], because the person tapped Download for it.
   */
  const startRead = useCallback(
    async (fresh: boolean, takeOver: string | null, quiet = false, fromDownload = false, mode?: SignInMode) => {
      // A check never starts under a Download that is already adding: it would replace the links that add is using.
      if (quiet && addingRef.current) return;
      cancelRead();
      const mine = ++token.current;
      const readId = `options-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      readIdRef.current = readId;
      let timedOut = false;
      refreshingRef.current = quiet;
      if (quiet) setRefresh('checking');
      else {
        setRefresh(null);
        setPhase('reading');
      }
      setAddError(null);
      // A read handed over by the card has used part of its 3 minutes already.
      const limit = takeOver ? msLeftOfReadLimit(since, Date.now()) : msLeftOfReadLimit(null, Date.now());
      limitTimer.current = setTimeout(() => {
        if (mine !== token.current) return;
        timedOut = true;
        const id = readIdRef.current;
        readIdRef.current = null;
        if (id) void maglevEngine.videoSitesCancel(id);
      }, limit);
      if (mode) accountModeRef.current = mode;
      const res = await maglevEngine.videoSitesOptions(url, readId, takeOver, fresh, takeOver ? since : null, accountModeRef.current ?? undefined);
      if (mine !== token.current) return;
      dropLimit();
      if (readIdRef.current === readId) readIdRef.current = null;
      refreshingRef.current = false;
      const fail = (code: string, details?: VideoSiteErrorDetails | null) => {
        if (startAfterReadRef.current) {
          startAfterReadRef.current = false;
          setStartAfterRead(false);
        }
        if (quiet && !fromDownload && !mode) {
          // The form stays as it is; the next Download tries again.
          setRefresh(null);
          return;
        }
        setRefresh(null);
        setErrorCode(code);
        setErrorText(videoSiteErrorMessage(code, details));
        setErrorDetails(details ?? null);
        setPhase('error');
      };
      if (!res.ok) {
        // The engine ends a read at the limit itself (CANCELLED): nothing else cancels a read this screen still waits for.
        const limitHit = timedOut || res.code === 'CANCELLED';
        fail(limitHit ? 'READ_TIMEOUT' : (res.code ?? 'SITE_FAILED'), limitHit ? null : res.details);
        return;
      }
      let parsed: { _type?: string; formats?: unknown } | null = null;
      try {
        parsed = JSON.parse(res.json);
      } catch {
        parsed = null;
      }
      // A playlist goes to Choose videos: its picker has its own quality row.
      if (parsed?._type === 'playlist') {
        router.replace({ pathname: '/choose-videos', params: { url } });
        return;
      }
      const built = parsed ? buildVideoSiteInfo(parsed) : null;
      if (!parsed || !built || (built.options.length === 0 && built.photos.length === 0)) {
        const none = !Array.isArray(parsed?.formats) || parsed.formats.length === 0;
        fail(none ? 'SITE_NO_VIDEO' : 'SITE_NO_FORMAT');
        return;
      }
      setRaw(parsed);
      setReadAt(res.readAt);
      // A read again after the answer went stale keeps what you chose, where the new read still offers it.
      // The first read starts from the Sound language setting: the phone's language track when the video has one.
      const phoneKey = videoPrefs.soundLanguage === 'phone' ? phoneTrackKey(built) : null;
      setTrackKey((k) => (k && built.audioTracks.some((t) => t.key === k) ? k : phoneKey));
      const start = defaultVideoOption(built.options, videoPrefs.streamQuality) ?? built.options[0] ?? null;
      setPickKey((k) => (k && built.options.some((o) => !o.audioOnly && optionKey(o) === k) ? k : start ? optionKey(start) : null));
      // A post of photos only opens on Photo and one with photos and videos on All, so its name is the post's (no height in it).
      const itemsFirst = !start || (built.photos.length > 0 && built.videoItems.length > 0);
      setBaseName((n) => (n && nameTouchedRef.current ? n : itemsFirst ? photoBaseName(built) : suggestedBaseName(built, start)));
      setSubLangs((l) => (l.length > 0 ? l.filter((x) => built.subtitles.some((s) => s.language === x)) : defaultSubtitlePicks(built, effectiveLanguages(subtitleSettingsRef.current))));
      // The person already tapped Download for this check, so it starts now instead of asking for a second tap.
      const startNow = startAfterReadRef.current || (quiet && fromDownload && !mode);
      setRefresh(null);
      if (startNow) {
        startAfterReadRef.current = true;
        setStartAfterRead(true);
        setStartTick((n) => n + 1);
      }
      const use = res.signIn ?? null;
      setSignInUse(use);
      setAccountOn(accountModeRef.current === 'on' || (accountModeRef.current !== 'off' && !!use?.used));
      // The Your account row shows when the read used your account, the site is listed, or Maglev knows you're signed
      // in. Once shown it stays, so choosing Don't use doesn't take the row away.
      if (use?.site) {
        void maglevEngine.signInStatus(use.site).then((st) => {
          if (mine === token.current && (use.used || (st.ok && (st.listed || st.known)))) setAccountSite(use.site);
        });
      }
      setPhase('open');
    },
    // Refs carry what changes between renders (the typed name, the subtitle settings); a changed value must not restart a read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [url, since, router, cancelRead],
  );

  // Opening: a playlist link goes to its picker; a link the Quick card vouched for reads at once, taking over the
  // card's read; any other link waits for a tap, so a web page can't make the phone fetch a link by opening this route.
  useEffect(() => {
    if (!url) return;
    if (isPlaylistUrl(url)) {
      router.replace({ pathname: '/choose-videos', params: { url } });
      return;
    }
    let alive = true;
    if (handoff) {
      void startRead(false, holder, false, false, account ?? undefined);
      return;
    }
    void consumeTrustedShare(url).then((trusted) => {
      if (alive && trusted) void startRead(false, holder);
    });
    return () => {
      alive = false;
    };
    // Opens once per link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // An answer 10 minutes old is no longer used for a download: read again before Download is on (`HandoffGoesStale`).
  // It reads behind the form and waits while a name is being saved or a sheet is open, so nothing you are doing is lost.
  useEffect(() => {
    if (phase !== 'open' || !readAt || adding || langOpen || subsOpen) return;
    const t = setTimeout(() => {
      if (!refreshingRef.current && !addingRef.current) void startRead(true, null, true);
    }, msUntilStale(readAt, Date.now()));
    return () => clearTimeout(t);
  }, [phase, readAt, adding, langOpen, subsOpen, startRead]);

  // Set once the person leaves, so a finished button settle does not send them to Transfers afterwards.
  const leftRef = useRef(false);
  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
    };
  }, []);

  const close = useCallback(() => {
    leftRef.current = true;
    cancelRead();
    if (router.canGoBack()) router.back();
    else router.dismissTo('/');
  }, [router, cancelRead]);

  const pickOption = (o: VideoSiteOption) => {
    haptic('select');
    setPickKey(optionKey(o));
    if (info && !nameTouched) setBaseName(suggestedBaseName(info, o));
  };

  /** The Video | Audio switch: this download only, the setting stays. The file name follows the row it lands on. */
  const switchMode = (next: DownloadMode) => {
    setMode(next);
    setModeTouched(true);
    if (next === 'photo' || next === 'all') {
      if (info && !nameTouched) setBaseName(photoBaseName(info));
      return;
    }
    const row = next === 'audio' ? (audioPicked ?? audioRow) : (videoRows.find((o) => optionKey(o) === pickKey) ?? defaultVideoOption(displayed, videoPrefs.streamQuality));
    if (info && row && !nameTouched) setBaseName(suggestedBaseName(info, row));
  };

  const pickLanguage = (key: string) => {
    haptic('select');
    const next = info?.audioTracks.find((t) => t.key === key) ?? null;
    setTrackKey(key);
    setTier(soundAfterLanguageChange(next, activeTier));
    setLangOpen(false);
  };

  const toggleSubtitle = (language: string, on: boolean) =>
    setSubLangs((l) => (on ? (l.includes(language) ? l : [...l, language]) : l.filter((x) => x !== language)));

  const changeFolder = async () => {
    haptic('tap');
    try {
      const res = await pickFolderForThisDownload(() => maglevEngine.pickFolder());
      if (res.kind === 'cancelled') return;
      if (res.kind === 'unsupported') {
        setAddError(notices.inline.folderNotDirect);
        return;
      }
      setFolderPath(res.path);
      setFolderLabel(res.label);
    } catch {
      setAddError(notices.inline.folderPickerFailed);
    }
  };

  const nameProblem = baseNameProblem(baseName);
  // Save subtitles is on but no language is picked: nothing would be saved, so Download waits and says why.
  const needsLanguage = activeMode === 'video' && subsOn && (info?.subtitles.length ?? 0) > 0 && subLangs.length === 0;
  const nameError = nameProblem === 'empty' ? 'Enter a file name.' : nameProblem === 'slash' ? "A file name can't contain a slash." : null;

  /**
   * Photo's and All's Download. One photo is a plain file; anything more goes to the playlist queue, one item per entry,
   * each entry the post link with the item's place (`img_index`): a photo reads the post once (the read cache answers
   * the rest), a video reads its own place, and a later fresh link is found by place. On All the queue's quality is
   * the videos' and each photo entry says it is a photo. Called with the answer still fresh and `adding` already set.
   */
  const downloadItems = async () => {
    if (!info || itemCount === 0) return;
    const base = sanitizeFileName(baseName.trim()) || photoCopy.label;
    const folder = folderPath ? { folder: folderPath } : {};
    const all = activeMode === 'all';
    if (!all && photos.length === 1) {
      const p = photoPicks[0];
      const res = await startDownload(p.url, { pageUrl: photoPage(url, p.position, photos.length), fromRead: true, name: `${base}.${p.ext}`, ...folder, ...statsOption({ via: 'video', format: photoFormatOf(`x.${p.ext}`) ?? undefined, ...(privateOpen ? { noSite: true } : {}) }) });
      if (res.ok) {
        haptic('commit');
        router.dismissTo('/');
        return;
      }
      if (res.code === 'DUPLICATE') {
        showNotice({ message: notices.addDownload.duplicate });
        router.dismissTo('/');
        return;
      }
      haptic('fail');
      const stopped = isEngineStopped(res);
      setAddStopped(stopped);
      setAddError(stopped ? engineStoppedBody(res) : startFailureText(res));
      return;
    }
    const total = photos.length + (all ? videoItems.length : 0);
    const items = [
      ...photoPicks.map((p) => ({ position: p.position, photo: true })),
      ...videoPicks.map((v) => ({ position: v.position, photo: false })),
    ].sort((a, b) => a.position - b.position);
    const res = await maglevEngine.videoQueueStart({
      title: info.title || base,
      pageUrl: postLink(url),
      quality: all ? allQueueQuality(videoPrefs.streamQuality) : 'photo',
      ...folder,
      signIn: accountModeRef.current === 'off' ? 'off' : 'auto',
      // The queue reads the post again for each item, so the account this read used travels as the queue's grant.
      ...(accountSite && accountOn ? { usedSite: accountSite, useAccount: true } : {}),
      // Private browsing: the queue's adds (photos and videos) ask Stats to store no host.
      ...(privateOpen ? { noSite: true } : {}),
      entries: items.map((it) => ({
        id: `${it.photo ? 'photo' : 'video'}-${it.position}`,
        title: `${base} ${it.position}`,
        url: photoPage(url, it.position, total),
        ...(all ? { kind: it.photo ? ('photo' as const) : ('video' as const) } : {}),
      })),
    });
    if (res.ok) {
      haptic('commit');
      router.dismissTo('/');
      return;
    }
    haptic('fail');
    setAddError(startFailureText(res));
  };

  /** `YouDownloadFromOptions`: only from an answer less than 10 minutes old; an older one is read again first. */
  const download = async () => {
    if (!info || (!picked && !itemMode) || addingRef.current || needsLanguage) return;
    if (itemMode && itemCount === 0) return;
    if (refreshingRef.current) {
      // The answer is being checked again: wait for it, then start (see the effect below).
      startAfterReadRef.current = true;
      setStartAfterRead(true);
      return;
    }
    if (!answerIsFresh(readAt, Date.now())) {
      // The links may have expired: read again behind the form, then the download starts by itself.
      startAfterReadRef.current = true;
      setStartAfterRead(true);
      void startRead(true, null, true, true);
      return;
    }
    startAfterReadRef.current = false;
    setStartAfterRead(false);
    addingRef.current = true;
    try {
      setRefresh(null);
      setAdding(true);
      setAddError(null);
      setAddStopped(false);
      if (itemMode || !picked) {
        await downloadItems();
        return;
      }
      const joined = partsOption(picked);
      // The file the engine writes: what the ladder's save says, or MP3 / the site's own extension when there is no ladder.
      const outExt = audioSave && activeMode === 'audio' ? audioSave.ext : activeMode === 'audio' && audioFormat === 'mp3' ? 'mp3' : picked.ext;
      // An MP3 or an Opus file carries the video's title, its channel and its thumbnail. The thumbnail is fetched to a
      // cache file the engine copies when the download is added, so the file goes again right after.
      // Best quality converts too when the best file is Opus (the rewrap), so it is the save that says so, not the chip.
      const savedConversion = audioSave ? audioSave.audioFormat : audioFormat === 'mp3' ? 'mp3' : null;
      const convertTo = activeMode === 'audio' && !joined ? savedConversion : null;
      const cover = convertTo ? await fetchCover(info.thumbnail, info.id || String(readAt)) : null;
      const coverFile = coverPath(cover);
      let res;
      try {
        const base = {
          headers: engineHeaders(picked.video),
          pageUrl: url,
          fromRead: true,
          // Sound saves say how they were saved; a picture save says its height. Kept for the Stats screen.
          ...statsOption({
            via: 'video',
            format: activeMode === 'audio' ? audioFormatOf(convertTo, !(audioFormat === 'm4a' || audioSave?.extractAudio || picked.extractAudio), outExt) : videoFormat(picked.height),
            durationSec: durationSec ?? undefined,
            ...(privateOpen ? { noSite: true } : {}),
          }),
          name: `${sanitizeFileName(baseName.trim()) || 'Video'}.${outExt}`,
          ...(folderPath ? { folder: folderPath } : {}),
        };
        // A site that only streams: the row is a playlist, saved by the stream path. Its MP3 options go along, since the
        // sound is converted after the stream is saved, just as for a plain file.
        const withMp3 = convertTo
          ? {
              audioFormat: convertTo,
              ...(convertTo === 'mp3' ? { mp3Bitrate: audioSave?.mp3Bitrate ?? mp3Kbps(mp3Rate) } : {}),
              audioTitle: info.title,
              ...(info.uploader ? { audioArtist: info.uploader } : {}),
              ...(coverFile ? { audioCoverPath: coverFile } : {}),
            }
          : {};
        res = picked.stream
          ? await startVideoSiteStream({ probeStream, startDownload }, picked, { ...base, ...withMp3 })
          : await startDownload(picked.video.url, {
              ...base,
              // A joined pair is fetched in ranged chunks by the stream code, which takes no parts; a single file takes the setting.
              ...(joined ? { parts: joined } : picked.extractAudio && !convertTo ? { extractAudio: true, ...partsSegments() } : partsSegments()),
              ...withMp3,
            });
      } finally {
        dropCover(cover);
      }
      if (res.ok) {
        haptic('commit');
        // The subtitles are fetched in the background and saved next to the video when it finishes.
        if (activeMode === 'video' && subsOn && subLangs.length > 0) void maglevEngine.videoSitesSubtitles(url, subLangs, res.id, accountModeRef.current === 'off' ? 'off' : 'auto');
        await settleMorph();
        if (leftRef.current) return;
        router.dismissTo('/');
        return;
      }
      if (res.code === 'DUPLICATE') {
        showNotice({ message: notices.addDownload.duplicate });
        router.dismissTo('/');
        return;
      }
      haptic('fail');
      const stopped = isEngineStopped(res);
      setAddStopped(stopped);
      setAddError(stopped ? engineStoppedBody(res) : startFailureText(res));
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  };

  // The check a tap waited for is in: start the download it asked for, on the new answer.
  useEffect(() => {
    if (startTick === 0 || !startAfterReadRef.current || refreshingRef.current || addingRef.current || !info || (!picked && !itemMode)) return;
    void download();
    // Runs once per finished check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startTick, info]);

  // ---------- Waiting for a tap ----------
  if (phase === 'ask') {
    return (
      <Screen title={C.title} onBack={close}>
        <EmptyBlock icon="file-video" title={C.readThisFrom(hostOf(url) || url)} body={C.readThisBody} primary={{ label: C.readThis, onPress: () => void startRead(false, null) }} />
      </Screen>
    );
  }

  // ---------- Reading ----------
  if (phase === 'reading') {
    return (
      <Screen title={C.title} onBack={close}>
        <View style={styles.centered}>
          <Text style={styles.heading} accessibilityLiveRegion="polite">{raw ? C.readAgain : C.reading}</Text>
          <View style={styles.loadingBar}>
            <ProgressBar indeterminate decorative />
          </View>
          <Button label="Cancel" variant="ghost" onPress={close} />
        </View>
      </Screen>
    );
  }

  // ---------- Error ----------
  if (phase === 'error' && errorCode && isSignInCode(errorCode)) {
    return (
      <Screen title={C.title} onBack={close} scroll>
        <SignInErrorBlock
          code={errorCode}
          details={errorDetails}
          pageUrl={url}
          onTryWithAccount={() => void startRead(true, null, false, false, 'on')}
          onRetry={() => void startRead(true, null, false, false, 'auto')}
          onClose={close}
        />
      </Screen>
    );
  }
  if (phase === 'error' || !info || (!picked && !itemMode)) {
    const action = videoSiteErrorAction(errorCode ?? undefined);
    const canRetry = action.primary === 'retry' || action.secondary === 'retry';
    const toBrowser = action.primary === 'browser' || action.secondary === 'browser';
    return (
      <Screen title={C.title} onBack={close}>
        <EmptyBlock
          icon="warning"
          error
          title={url ? videoReadErrorTitle(errorCode) : empty.addDownload.badLink.title}
          body={errorText ?? videoSiteErrorMessage(errorCode ?? undefined)}
          primary={
            canRetry
              ? { label: C.tryAgain, onPress: () => void startRead(true, null) }
              : toBrowser
                ? { label: "Open in Maglev's browser", onPress: () => openBrowser(router, { url }, 'replace') }
                : { label: C.close, onPress: close }
          }
          secondary={canRetry && toBrowser ? { label: "Open in Maglev's browser", onPress: () => openBrowser(router, { url }, 'replace') } : undefined}
        />
      </Screen>
    );
  }

  const switchKinds = modeOptions(choices);
  // One kind is not a choice: a read with only one leaves the switch out.
  const switchControl =
    switchKinds.length > 1 ? (
      <SegmentedControl<DownloadMode>
        options={switchKinds.map((m) => ({ value: m, label: MODE_LABEL[m] }))}
        value={activeMode}
        onChange={switchMode}
        accessibilityLabel={C.saves}
      />
    ) : null;
  const siteName = siteDisplayName(url, info);
  const thumbUri = info.thumbnail && /^https:\/\//i.test(info.thumbnail) ? info.thumbnail : null;
  const headImage =
    thumbUri && failedThumb !== thumbUri ? (
      <Image source={{ uri: thumbUri }} style={styles.thumb} resizeMode="cover" onError={() => setFailedThumb(thumbUri)} accessibilityIgnoresInvertColors />
    ) : null;
  const sortOn = settings.storage.sortByType.enabled && !folderPath;
  const destinationOf = (kind: DownloadMode) =>
    buildSavePreview({
      sortEnabled: sortOn,
      customFolderLabel: folderLabel,
      isStagingRoot: settings.downloadFolder?.mode === 'staging',
      previewFolder: sortOn
        ? kind === 'audio' ? settings.storage.sortByType.folders.music : kind === 'photo' ? settings.storage.sortByType.folders.images : settings.storage.sortByType.folders.videos
        : null,
      storageStatus,
      rootDisplay: settings.downloadFolder?.displayName ?? storageStatus?.path ?? defaultStoragePath,
    });
  const destBlock = (savePreview: ReturnType<typeof buildSavePreview>) => (
    <View style={styles.destRow}>
      <View style={styles.destText}>
        <Text style={styles.meta}>{C.saveTo}</Text>
        <Text style={styles.dest} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={`${C.saveTo} ${savePreview.destination}`}>
          {savePreview.destination}
        </Text>
        {savePreview.note ? <Text style={styles.meta}>{savePreview.note}</Text> : null}
      </View>
      <Button label="Change" variant="secondary" disabled={adding} onPress={() => void changeFolder()} />
    </View>
  );
  const addErrorBlock = addError ? (
    addStopped ? (
      <Banner
        tone="danger"
        title={empty.engineStopped.title}
        body={addError}
        actionLabel={START_ENGINE_LABEL}
        onAction={() => void restartEngine().then((ok) => { if (ok) void download(); })}
      />
    ) : (
      <Banner tone="danger" title={addError} />
    )
  ) : null;

  const accountControls = (
    <>
      {nextTime.site ? <NextTimeQuestion site={nextTime.site} onAnswer={nextTime.answer} /> : null}
      {accountSite ? (
        <ChipGroup
          label={signInCopy.optionsRow}
          options={[{ value: 'off', label: signInCopy.optionsDontUse }, { value: 'on', label: signInCopy.optionsUse }] as const}
          value={accountOn ? 'on' : 'off'}
          onChange={(next) => {
            haptic('select');
            if ((next === 'on') !== accountOn && !adding && refresh !== 'checking') {
              setAccountOn(next === 'on');
              void startRead(true, null, true, true, next);
            }
          }}
        />
      ) : null}
    </>
  );

  // A post with photos (and maybe videos) has its own screen: it lists items to tick, not qualities to pick.
  if (itemMode) {
    const all = activeMode === 'all';
    const single = !all && photos.length === 1;
    const firstExt = (photoPicks[0] ?? photos[0])?.ext ?? 'jpg';
    // The rows: every photo, and on All every video too, in their order in the post.
    const rows = [
      ...photos.map((p) => ({ position: p.position, photo: p as VideoSitePhoto | null, video: null as VideoSitePostVideo | null })),
      ...(all ? videoItems.map((v) => ({ position: v.position, photo: null as VideoSitePhoto | null, video: v as VideoSitePostVideo | null })) : []),
    ].sort((a, b) => a.position - b.position);
    const allOn = itemCount === rows.length;
    const summary = single
      ? photoCopy.youllGetOne(photos[0].width, photos[0].height)
      : all ? photoCopy.youllGetItems(photoPicks.length, videoPicks.length) : photoCopy.youllGetSome(photoPicks.length);
    const counted = [
      `${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}`,
      videoItems.length > 0 ? `${videoItems.length} ${videoItems.length === 1 ? 'video' : 'videos'}` : null,
    ];
    const meta = [siteName, single ? null : counted.filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    return (
      <Screen title={C.title} onBack={close} edges={['top', 'left', 'right', 'bottom']}>
        <ScrollView style={styles.fill} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.head}>
            {headImage}
            <View style={styles.headText}>
              <Text style={styles.title} numberOfLines={3}>{info.title || photoCopy.label}</Text>
              {meta ? <Text style={styles.meta}>{meta}</Text> : null}
            </View>
          </View>
          {switchControl}
          {accountControls}
          <View style={styles.labelRow}>
            <Text style={styles.label}>{single ? photoCopy.label : all ? photoCopy.itemsLabel : photoCopy.listLabel}</Text>
            <ExperimentalTag />
          </View>
          {single ? (
            <View style={styles.cards} accessibilityRole="radiogroup">
              <RadioCard title={photoCopy.one(photos[0].width, photos[0].height)} description="" icon="file-image" selected onPress={() => haptic('select')} />
            </View>
          ) : (
            <>
              <View style={styles.labelRow}>
                <Text style={styles.meta} accessibilityLiveRegion="polite">{photoCopy.picked(itemCount, rows.length)}</Text>
                <Button
                  label={allOn ? photoCopy.clearAll : photoCopy.pickAll}
                  variant="ghost"
                  disabled={adding}
                  onPress={() => {
                    haptic('select');
                    setItemOff(allOn ? rows.map((r) => r.position) : []);
                  }}
                />
              </View>
              <View style={styles.photoList}>
                {rows.map((r, i) => {
                  const on = !itemOff.includes(r.position);
                  const name = r.photo ? photoCopy.row(r.position) : photoCopy.videoRow(r.position);
                  const preview = r.photo ? r.photo.preview : r.video?.thumbnail ?? null;
                  const detail = r.photo ? photoCopy.size(r.photo.width, r.photo.height) : r.video?.durationSec ? `${C.video} · ${clock(r.video.durationSec)}` : C.video;
                  return (
                    <ArrivalSlide key={r.position} index={itemsArriving ? i : undefined}>
                    <View style={[styles.photoRow, i > 0 && styles.photoRowLine]}>
                      {preview ? (
                        <Image source={{ uri: preview }} style={styles.photoThumb} resizeMode="cover" accessibilityIgnoresInvertColors />
                      ) : (
                        <View style={styles.photoThumb} />
                      )}
                      <View style={styles.subText}>
                        <Text style={styles.subName}>{name}</Text>
                        <Text style={styles.meta}>{detail}</Text>
                      </View>
                      <Checkbox
                        checked={on}
                        disabled={adding}
                        accessibilityLabel={name}
                        onChange={(next) => setItemOff((off) => (next ? off.filter((x) => x !== r.position) : [...off, r.position]))}
                      />
                    </View>
                    </ArrivalSlide>
                  );
                })}
              </View>
              {itemCount === 0 ? <Text style={styles.meta} accessibilityLiveRegion="polite">{all ? photoCopy.pickOneItem : photoCopy.pickOne}</Text> : null}
            </>
          )}

          <TextField
            label="File name"
            value={baseName}
            onChangeText={(t) => {
              setNameTouched(true);
              setBaseName(t);
            }}
            editable={!adding}
            mono
            multiline
            minLines={1}
            trailing={<Text style={styles.ext}>{single ? dotExt(firstExt) : ` 2${dotExt(firstExt)}…`}</Text>}
            error={nameError ?? undefined}
            accessibilityLabel="File name"
          />
          {single ? null : <Text style={styles.meta}>{all ? photoCopy.itemNamesHint : photoCopy.namesHint(firstExt)}</Text>}
          {all ? <Text style={styles.meta}>{photoCopy.allOneByOne(allQueueQuality(videoPrefs.streamQuality))}</Text> : null}
          {destBlock(destinationOf(all ? 'video' : 'photo'))}
          {addErrorBlock}
        </ScrollView>

        <View style={styles.footer}>
          <Text style={styles.footerSize} accessibilityLiveRegion="polite">{summary}</Text>
          <Button
            label={C.download}
            size="lg"
            fullWidth
            loading={adding || startAfterRead}
            disabled={adding || nameProblem !== null || itemCount === 0}
            onPress={() => void download()}
          />
        </View>
      </Screen>
    );
  }
  if (!picked) return null;

  // ---------- The choices ----------
  const { own, auto } = splitSubtitles(info.subtitles);
  const showSoundLanguage = info.audioTracks.length > 1;
  const audioMode = activeMode === 'audio';
  // The Small/Normal chips are for the sound joined into a video; Audio has the ladder instead.
  const showSoundQuality = !audioMode && info.audioOptions.length > 1 && (picked.audio !== null || picked.audioOnly) && !picked.extractAudio;
  const mp3Mode = audioMode && audioFormat === 'mp3';
  const outExtShown = audioMode ? (audioSave ? audioSave.ext : mp3Mode ? 'mp3' : picked.ext) : picked.ext;
  const opusNote = audioMode && ladderMode && (audioFormat === 'opus' || ((audioFormat === 'original' || audioFormat === 'best') && audioSource?.codec === 'opus'));
  const aboveKbps = mp3Mode && rung ? mp3AboveSource(rung, mp3Rate) : null;
  // The same line the Add screen shows: a picked folder is used as is, otherwise the type folder the file will land in.
  const savePreview = destinationOf(audioMode ? 'audio' : 'video');
  // No ladder (the sound is taken out of a video): the MP3's size is an estimate from the length, "—" when unknown.
  const mp3Est = mp3Mode && !ladderMode ? rungEstimate({ kbps: null, lossless: false, sources: [], best: true, smallest: true }, 'mp3', mp3Rate, durationSec).bytes : null;
  const shownPicked = mp3Mode && !ladderMode ? { ...picked, estBytes: mp3Est, sizeExact: false } : picked;
  const mobileNote = mobileDataLine(onMeteredNetwork, settings.network.wifiOnly, shownPicked.estBytes, shownPicked.sizeExact);
  // Best quality is shown as the file it turns out to be ("Opus audio", "M4A audio", "Original audio (FLAC)").
  const shownFormat: AudioFormatPref = audioSource ? resolvedFormat(audioSource, audioFormat) : audioFormat;
  const audioRate = mp3Mode ? (mp3Rate === 'variable' ? 'Variable' : `${mp3Rate} kbps`) : rung?.lossless ? 'Lossless' : rung?.kbps ? `${rung.kbps} kbps` : null;
  const summary = youllGet({
    mode: activeMode,
    picked: shownPicked,
    soundLanguage: showSoundLanguage && track ? soundLanguageName(track) : null,
    soundQuality: showSoundQuality ? activeTier : null,
    audio: audioMode ? { format: shownFormat, rate: audioRate, container: shownFormat === 'original' ? containerName(outExtShown) : null } : undefined,
    subtitleCount: subsOn && info.subtitles.length > 0 ? subLangs.length : 0,
  });
  const meta = [siteName, info.durationSec ? clock(info.durationSec) : null].filter(Boolean).join(' · ');
  const blocked = adding || doesntFit || nameProblem !== null || needsLanguage;
  return (
    <Screen title={C.title} onBack={close} edges={['top', 'left', 'right', 'bottom']}>
      <ScrollView style={styles.fill} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.head}>
          {headImage}
          <View style={styles.headText}>
            <Text style={styles.title} numberOfLines={3}>{info.title || picked.label}</Text>
            {meta ? <Text style={styles.meta}>{meta}</Text> : null}
          </View>
        </View>

        {accountControls}
        {refresh === 'checking' ? <Banner tone="info" title={signInCopy.checkingAgain} /> : null}

        {switchControl}

        <View style={styles.labelRow}>
          <Text style={styles.label}>{audioMode ? (ladderMode ? audioCopy.soundQuality : C.audio) : C.video}</Text>
          <ExperimentalTag />
        </View>
        <View style={styles.cards} accessibilityRole="radiogroup">
          {audioMode && ladderMode
            ? ladder.map((r) => (
                <RadioCard
                  key={`${r.lossless ? 'lossless' : 'kbps'}-${r.kbps ?? 'none'}`}
                  title={rungLabel(r, audioFormat, mp3Rate, durationSec)}
                  description=""
                  icon="file-audio"
                  selected={r === rung}
                  onPress={() => {
                    haptic('select');
                    setRungPick({ kbps: r.kbps, lossless: r.lossless });
                  }}
                />
              ))
            : (audioMode ? [picked] : videoRows).map((o) => (
                <RadioCard
                  key={optionKey(o)}
                  title={mp3Mode ? mp3RowLabel(mp3Est) : o.label}
                  description=""
                  icon={o.audioOnly ? 'file-audio' : 'file-video'}
                  selected={optionKey(o) === optionKey(picked)}
                  onPress={() => pickOption(o)}
                />
              ))}
        </View>

        {audioMode ? (
          <>
            <ChipGroup
              label={audioCopy.format}
              caption={formatFallback ?? undefined}
              options={formats.map((value) => ({ value, label: audioCopy.formats[value] }))}
              value={audioFormat}
              onChange={(next) => {
                haptic('select');
                setFormatPick(next);
              }}
            />
            {mp3Mode ? (
              <ChipGroup
                label={audioCopy.mp3Bitrate}
                caption={aboveKbps !== null ? audioCopy.mp3Above(aboveKbps) : undefined}
                options={MP3_BITRATES.map((value) => ({ value, label: audioCopy.mp3Rates[value] }))}
                value={mp3Rate}
                onChange={(next) => {
                  haptic('select');
                  setMp3Pick(next);
                }}
              />
            ) : null}
            {opusNote ? <Text style={styles.meta}>{OPUS_NOTE}</Text> : null}
          </>
        ) : null}

        {showSoundLanguage || showSoundQuality ? <Text style={styles.label}>{C.sound}</Text> : null}
        {showSoundLanguage && track ? (
          <ListRow title={C.soundLanguage} value={soundLanguageLabel(track)} onPress={() => setLangOpen(true)} />
        ) : null}
        {showSoundQuality ? (
          <ChipGroup
            label={C.soundQuality}
            options={info.audioOptions.map((a) => ({ value: a.tier, label: a.label }))}
            value={activeTier}
            onChange={(next) => {
              haptic('select');
              setTier(next);
            }}
          />
        ) : null}

        {info.subtitles.length > 0 && !audioMode ? (
          <>
            <Text style={styles.label}>{C.subtitles}</Text>
            <ListRow
              title={C.saveSubtitles}
              subtitle={C.saveSubtitlesBody}
              accessory={<Toggle value={subsOn} onValueChange={setSubsOn} accessibilityLabel={C.saveSubtitles} disabled={adding} />}
            />
            {subsOn ? <ListRow title={C.languages} value={subtitleSummary(subLangs)} onPress={() => setSubsOpen(true)} /> : null}
            {needsLanguage ? <Text style={styles.meta} accessibilityLiveRegion="polite">{C.pickLanguage}</Text> : null}
          </>
        ) : null}

        <TextField
          label="File name"
          value={baseName}
          onChangeText={(t) => {
            setNameTouched(true);
            setBaseName(t);
          }}
          editable={!adding}
          mono
          multiline
          minLines={1}
          trailing={<Text style={styles.ext}>{dotExt(outExtShown)}</Text>}
          error={nameError ?? undefined}
          accessibilityLabel="File name"
        />
        {destBlock(savePreview)}

        {mobileNote ? <Banner tone="info" title={mobileNote} /> : null}
        {doesntFit ? <Banner tone="danger" title={banners.addDownload.notEnoughSpace.title} body={noSpace} /> : null}
        {addErrorBlock}
      </ScrollView>

      <View style={styles.footer}>
        <Text style={styles.footerSize} accessibilityLiveRegion="polite">{`${C.youllGet} ${summary}`}</Text>
        <MorphButton label={C.download} morphed={adding || startAfterRead} disabled={blocked} onPress={() => void download()} />
      </View>

      <Sheet visible={langOpen} onClose={() => setLangOpen(false)} title={C.soundLanguage}>
        {info.audioTracks.map((t) => (
          <ListRow
            key={t.key}
            title={soundLanguageName(t)}
            subtitle={soundLanguageTag(t) ?? undefined}
            selected={t.key === info.trackKey}
            onPress={() => pickLanguage(t.key)}
          />
        ))}
      </Sheet>

      <Sheet visible={subsOpen} onClose={() => setSubsOpen(false)} title={C.subtitleLanguages} subtitle={C.subtitleLanguagesBody}>
        {own.map((s) => (
          <SubtitleRow key={s.language} language={s.language} checked={subLangs.includes(s.language)} onChange={toggleSubtitle} styles={styles} />
        ))}
        {auto.length > 0 ? <Text style={styles.label}>{C.madeAutomatically}</Text> : null}
        {auto.map((s) => (
          <SubtitleRow key={s.language} language={s.language} note={C.madeAutomaticallyBody} checked={subLangs.includes(s.language)} onChange={toggleSubtitle} styles={styles} />
        ))}
        <Button label={C.done} size="lg" fullWidth onPress={() => setSubsOpen(false)} />
      </Sheet>
    </Screen>
  );
}

function SubtitleRow({ language, note, checked, onChange, styles }: {
  language: string;
  note?: string;
  checked: boolean;
  onChange: (language: string, on: boolean) => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  const name = languageName(language) || language;
  return (
    <View style={styles.subRow}>
      <Checkbox checked={checked} onChange={(on) => onChange(language, on)} accessibilityLabel={name} />
      <View style={styles.subText}>
        <Text style={styles.subName}>{name}</Text>
        {note ? <Text style={styles.meta}>{note}</Text> : null}
      </View>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    fill: { flex: 1 },
    content: { padding: spacing.lg, gap: spacing.md },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, paddingHorizontal: spacing.xxxl },
    heading: { ...type.bodyStrong, fontSize: type.size.xl, color: c.text, textAlign: 'center' },
    loadingBar: { width: '70%' },
    head: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
    thumb: { width: 96, height: 54, borderRadius: radius.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    headText: { flex: 1, gap: 2 },
    title: { ...type.bodyStrong, fontSize: type.size.md, color: c.text },
    meta: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    label: { ...type.bodyStrong, fontSize: type.size.sm, color: c.textMuted, marginTop: spacing.sm },
    cards: { gap: spacing.sm },
    ext: { ...type.mono, fontSize: type.size.lg, color: c.textMuted },
    destRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      padding: spacing.md,
    },
    destText: { flex: 1 },
    dest: { ...type.mono, fontSize: type.size.md, color: c.text, marginTop: 2 },
    footer: { padding: spacing.lg, gap: spacing.sm, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg },
    footerSize: { ...type.body, fontSize: type.size.sm, color: c.textMuted, textAlign: 'center' },
    subRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56 },
    subText: { flex: 1 },
    subName: { ...type.body, fontSize: type.size.md, color: c.text },
    photoList: { borderWidth: 1, borderColor: c.border, borderRadius: radius.md, backgroundColor: c.surface, overflow: 'hidden' },
    photoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 64, paddingLeft: spacing.md, paddingRight: spacing.xs },
    photoRowLine: { borderTopWidth: 1, borderTopColor: c.border },
    photoThumb: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: c.bg },
  });
