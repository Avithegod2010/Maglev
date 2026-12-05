import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { maglevEngine, type DownloadSnapshot, type EngineResult } from 'maglev-engine';
import { useEngineActions, useEngineState, useEngineTelemetry } from '../../context/EngineContext';
import { useSettings } from '../../context/SettingsContext';
import { useUpdatePrefs } from '../../utils/prefs/update';
import { buildVideoSiteInfo, engineHeaders, partsOption, postLink } from '../../utils/videoSites';
import { isVideoSiteUrl } from '../../utils/videoSites';
import { isPhotoName, noteRefreshFailed, noteRefreshWorked, pickSameOption, pickSamePhoto, shouldRefresh } from '../../utils/videoSiteRefresh';

type RefreshUrl = (id: string, url: string, options?: import('maglev-engine').DownloadOptions) => Promise<EngineResult>;

/**
 * Gets fresh links for a video-site download whose link was refused or expired: reads the page again and gives the
 * download the same quality's new links. Returns true when the download took them. Never throws.
 *
 * The automatic try never updates yt-dlp first (a refused link must not wait on a download). When that try fails the
 * card says "Video sites need an update"; its Update button passes `updateFirst` and does the update, then this again.
 */
export async function refreshVideoSiteDownload(d: DownloadSnapshot, refreshDownloadUrl: RefreshUrl, updateFirst = false): Promise<boolean> {
  const ok = await readAgain(d, refreshDownloadUrl, updateFirst);
  if (ok) noteRefreshWorked(d.id);
  else noteRefreshFailed(d);
  return ok;
}

async function readAgain(d: DownloadSnapshot, refreshDownloadUrl: RefreshUrl, updateFirst: boolean): Promise<boolean> {
  const pageUrl = d.pageUrl;
  if (!pageUrl) return false;
  // The default sign-in mode uses your account only for a site on your sign-in list that asks for it, the same rule
  // the download's first read followed, so a refresh never reaches further than the add did. Sites off the video-host
  // list can be on the sign-in list too (the any-site path asks for an account), so they get the same default.
  const listed = isVideoSiteUrl(pageUrl);
  try {
    if (updateFirst) await maglevEngine.videoSitesUpdate();
    // Fresh: the download is here because its links expired, so a cached read would hand back the same dead links.
    // A photo is read from its post: the link's place (`img_index`) asks the read for the video at that place, which a mixed
    // post with videos refuses for a photo. The place is still taken from `pageUrl` below.
    const readUrl = isPhotoName(d.name) && !d.stream ? postLink(pageUrl) : pageUrl;
    const res = await maglevEngine.videoSitesResolve(readUrl, undefined, true);
    if (!res.ok) return false;
    const raw = JSON.parse(res.json);
    // A page off the list that now holds a playlist has no one video to pick, so it takes a pasted link.
    if (!listed && (raw?._type === 'playlist' || Number(raw?.playlist_count) > 1)) return false;
    const info = buildVideoSiteInfo(raw);
    // A photo of a post is found again by its place in the post, never by its size.
    if (isPhotoName(d.name) && !d.stream && info.photos.length > 0) {
      const photo = pickSamePhoto(info, pageUrl);
      if (!photo) return false;
      return (await refreshDownloadUrl(d.id, photo.url, { pageUrl })).ok;
    }
    // The size and the playlist mark pick the same sound file when the site offers several in one codec.
    const option = pickSameOption(info, d.name, d.size, Boolean(d.stream));
    // The row must be the same kind as the download: a playlist row for a stream download, a file row for a file one,
    // since the engine reads the new link as the kind it already saved.
    if (!option || Boolean(option.stream) !== Boolean(d.stream)) return false;
    if (option.stream) {
      // A stream download keeps its quality, sound track and audio choice in the engine; it only needs the new
      // playlist. Same segment count goes on from the next missing segment, otherwise the engine starts it over.
      const out = await refreshDownloadUrl(d.id, option.video.url, { headers: engineHeaders(option.video), pageUrl });
      return out.ok;
    }
    const parts = partsOption(option);
    const out = await refreshDownloadUrl(d.id, option.video.url, {
      headers: engineHeaders(option.video),
      pageUrl,
      ...(parts ? { parts } : {}),
      ...(option.extractAudio ? { extractAudio: true } : {}),
    });
    return out.ok;
  } catch {
    return false;
  }
}

/**
 * Mounted once (root layout). While the app is in the foreground, every video-site download that needs a link because
 * the site refused it gets one automatic try per hour. On mobile data it waits when "Wi-Fi only" is on.
 */
export function useVideoSiteRefresh(): void {
  const { downloads } = useEngineTelemetry();
  const { onMeteredNetwork } = useEngineState();
  const { refreshDownloadUrl } = useEngineActions();
  const { settings } = useSettings();
  const [updatePrefs] = useUpdatePrefs();
  const tries = useRef(new Map<string, number>());
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;
  const blocked = settings.network.wifiOnly && onMeteredNetwork;

  const run = useCallback(
    (list: DownloadSnapshot[]) => {
      if (AppState.currentState !== 'active' || blocked) return;
      const now = Date.now();
      for (const d of list) {
        if (!shouldRefresh(d, tries.current.get(d.id), now)) continue;
        tries.current.set(d.id, now);
        void refreshVideoSiteDownload(d, refreshDownloadUrl);
      }
    },
    [blocked, refreshDownloadUrl],
  );

  useEffect(() => {
    run(downloads);
  }, [downloads, run]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') run(downloadsRef.current);
    });
    return () => sub.remove();
  }, [run]);

  // "Keep video sites working" and "Update on mobile data" reach the daily background update (WorkManager) here, at
  // start and on every change. Off cancels it.
  const { videoSitesAuto, videoSitesMobile } = updatePrefs;
  useEffect(() => {
    void maglevEngine.videoSitesConfigure(videoSitesAuto, videoSitesMobile);
  }, [videoSitesAuto, videoSitesMobile]);
}
