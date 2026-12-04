import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { getCookies, maglevEngine, sanitizeFileName, type DownloadOptions, type DownloadSnapshot, type UrlProbe } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { formatBytes } from '../../constants/format';
import { haptic } from '../../constants/haptics';
import { banners, foundTray, mobileDataLine, notices } from '../../constants/copy';
import { probeErrorView } from '../../utils/downloadCopy';
import { useDownloadAdmission } from '../../utils/useDownloadAdmission';
import { hostOf } from '../../utils/browserUrl';
import { Banner, Button, TextField } from '../ui';
import { FloatingSheet, afterSheetCloses, NoteRow } from './FloatingSheet';
import { useSettings } from '../../context/SettingsContext';
import { SaveToChoice, useSaveRoot } from './SaveToChoice';
import { saveFolder } from './saveTo';
import { pageUrlOption } from './pageUrlOption';
import { preferredFoundFileName } from './defaultName';
import { categoryIdForFolder } from '../../utils/sortDestination';
import { RELINK, looksLikeSameFile, relinkOutcome } from '../transfers/relink';
import { RelinkChoice } from '../transfers/RelinkChoice';
import { partsSegments } from '../../utils/prefs/linkDownloads';

/** A file the browser found, or one a page offered as a download. */
export interface DownloadTarget {
  url: string;
  name: string;
  size: number | null;
  /** The page it came from. */
  pageUrl: string;
  /** The title of the page, set only when the file is that page's own resource. Names the file when its own name is a placeholder. */
  pageTitle?: string;
  /** The type the page reported for the file, used to give a title an extension. */
  mime?: string | null;
  /** Referer header from the intercepted request (e.g. an iframe player), when different from pageUrl. */
  referer?: string | null;
  /** The user agent the page used. Sent as the User-Agent. */
  userAgent: string;
  installer?: boolean;
}

type Phase = 'probing' | 'ready' | 'error' | 'adding';

/** "https://host" for a page link, or '' when it has none. Sent as the Origin. */
function originOf(url: string): string {
  const m = /^(https?:\/\/(?:[^/?#@]*@)?(?:\[[^\]]+\]|[^/?#]+))/i.exec((url ?? '').trim());
  return m ? m[1].replace(/\/\/[^/@]*@/, '//') : '';
}

/**
 * Headers that make the download look like the request the WebView actually sent: the cookies, the referer,
 * the origin and the user agent. `Cookie` is the target link's own cookie; `Cookies` holds the WebView jar's
 * cookies per host (link, request referer, and outer page), and the engine sends each host its own on every
 * playlist, key and segment request.
 */
export async function downloadHeaders(t: Pick<DownloadTarget, 'url' | 'pageUrl' | 'userAgent' | 'referer'>): Promise<NonNullable<DownloadOptions['headers']>> {
  const headers: NonNullable<DownloadOptions['headers']> = {};
  const cookie = await getCookies(t.url);
  if (cookie) headers.Cookie = cookie;
  const cookies: { host: string; cookie: string }[] = [];
  const seen = new Set<string>();
  // Include the request's own referer host (for example an embedded player iframe) alongside url and pageUrl.
  for (const u of [t.url, t.referer, t.pageUrl]) {
    if (!u) continue;
    const host = hostOf(u);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    const c = u === t.url ? cookie : await getCookies(u);
    if (c) cookies.push({ host, cookie: c });
  }
  if (cookies.length) headers.Cookies = cookies;
  // Cross-origin iframe players send the iframe's own Referer/Origin, never the outer page's.
  const referer = t.referer || t.pageUrl;
  if (referer) {
    headers.Referer = referer;
    const origin = originOf(referer);
    if (origin) headers.Origin = origin;
  }
  if (t.userAgent) headers['User-Agent'] = t.userAgent;
  return headers;
}

/** A download waiting for a new link from this page ("Get a new link from the page"), and whether to run it after. */
export interface RelinkTarget {
  download: DownloadSnapshot;
  resume: boolean;
}

/**
 * Name, size and folder for one file, then Start. Same checks as Add download (probe, free space, admission).
 * With `relink`, a file that looks like that download offers "Use this link for …" first (`specs/link-downloads`).
 */
export function FoundDownloadSheet({
  target,
  onClose,
  onView,
  relink = null,
  onRelinkDone,
}: {
  target: DownloadTarget | null;
  onClose: () => void;
  /** Opens the new download in Transfers (the View action on the notice). */
  onView?: (id: string) => void;
  relink?: RelinkTarget | null;
  /** The hand-off is over: `used` when the download took the link; otherwise the old one was kept or the offer cancelled. */
  onRelinkDone?: (used: boolean) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { probeUrl, startDownload, showNotice, onMeteredNetwork, refreshDownloadUrl, resumeDownload } = useMaglevEngine();
  const { settings } = useSettings();
  const last = useRef<DownloadTarget | null>(target);
  if (target) last.current = target;
  const t = target ?? last.current;

  const [phase, setPhase] = useState<Phase>('probing');
  const [name, setName] = useState('');
  const [probe, setProbe] = useState<UrlProbe | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  // null = the default folder. Else the subfolder name typed for this download only.
  const [sub, setSub] = useState<string | null>(null);
  const [previewFolder, setPreviewFolder] = useState<string | null>(null);
  // The engine refused the link for the paused download: Keep the old link or Start over.
  const [choice, setChoice] = useState<string | null>(null);
  const [relinking, setRelinking] = useState(false);
  const token = useRef(0);
  const editedRef = useRef(false);

  const url = target?.url ?? null;
  useEffect(() => {
    if (!url || !target) return;
    const mine = ++token.current;
    editedRef.current = false;
    setPhase('probing');
    setProbe(null);
    setMessage(null);
    setName(preferredFoundFileName({ pageTitle: target.pageTitle, itemName: target.name, pageUrl: target.pageUrl, mime: target.mime }));
    setSub(null);
    setChoice(null);
    void (async () => {
      const headers = await downloadHeaders(target);
      const res = await probeUrl(url, { headers });
      if (mine !== token.current) return;
      if (res.ok) {
        setProbe(res);
        if (!editedRef.current) {
          const nextName = preferredFoundFileName({
            pageTitle: target.pageTitle,
            probeName: res.name,
            itemName: target.name,
            pageUrl: target.pageUrl,
            mime: target.mime,
          });
          if (nextName) setName(nextName);
        }
        setPhase('ready');
        return;
      }
      setMessage(probeErrorView(res.code, res.debugMessage, res.httpStatus).body);
      setPhase('error');
    })();
    // The target object changes with every render of the parent; the link and a retry decide a new probe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, tries, probeUrl]);

  const size = probe?.size ?? t?.size ?? null;
  const { doesntFit, noSpace } = useDownloadAdmission(size, phase === 'ready');
  const effectiveName = (name.trim() || probe?.name || t?.name || '').trim();
  const sortEnabled = settings.storage.sortByType.enabled;
  const sortFolders = settings.storage.sortByType.folders;

  useEffect(() => {
    if (!target || !sortEnabled || sub != null) {
      setPreviewFolder(null);
      return;
    }
    let alive = true;
    maglevEngine
      .sortPreview({ name: effectiveName || null })
      .then((r) => {
        if (alive) setPreviewFolder(r.known ? r.folder : null);
      })
      .catch(() => {
        if (alive) setPreviewFolder(null);
      });
    return () => {
      alive = false;
    };
  }, [target, sortEnabled, sortFolders, sub, effectiveName]);

  // Every hook runs before the early return: the sheet renders with no target first, and a hook that only ran once a
  // file was tapped changed the hook count between renders, which React treats as a crash.
  const root = useSaveRoot();
  if (!t) return null;
  const offerRelink = relink != null && phase === 'ready' && looksLikeSameFile(relink.download, { name: probe?.name ?? t.name, size });

  const applyFoundLink = async (restart: boolean) => {
    if (!relink) return;
    const d = relink.download;
    setRelinking(true);
    setMessage(null);
    const headers = await downloadHeaders(t);
    const res = await refreshDownloadUrl(d.id, t.url, { headers, ...pageUrlOption(t.pageUrl), ...(restart ? { restart: true } : {}) });
    setRelinking(false);
    const out = relinkOutcome(res, d.state);
    if (out.kind === 'updated') {
      haptic('commit');
      // Start over runs it already; the same file goes back to what it was doing before Change link paused it.
      if (!restart && relink.resume && d.state === 'paused') void resumeDownload(d.id);
      onClose();
      onRelinkDone?.(true);
      afterSheetCloses(() => showNotice({ message: RELINK.updated, actionLabel: foundTray.view, onAction: () => onView?.(d.id) }, 5000));
      return;
    }
    haptic('fail');
    if (out.kind === 'choose') setChoice(out.message);
    else setMessage(out.message);
  };

  // Keep the old link, or cancel while this download is offered: the hand-off ends without a link, and the
  // browser screen puts back what Change link paused.
  const keepOld = () => {
    setChoice(null);
    onClose();
    onRelinkDone?.(false);
  };
  const dismiss = () => {
    if (relink && (offerRelink || choice != null)) keepOld();
    else onClose();
  };

  const mobileNote = phase === 'ready' ? mobileDataLine(onMeteredNetwork, settings.network.wifiOnly, size) : null;
  const adding = phase === 'adding';
  const folder = sub != null && root ? saveFolder(root, sub) : null;
  const folderMissing = sub != null && folder == null;

  const start = async () => {
    setPhase('adding');
    setMessage(null);
    const clean = sanitizeFileName(name.trim());
    const edited = name.trim() !== '' && clean !== (probe?.name ?? t.name);
    const headers = await downloadHeaders(t);
    const categoryId = !folder && sortEnabled ? categoryIdForFolder(sortFolders, previewFolder) : null;
    const explicitCategoryId = categoryId && categoryId !== 'other' ? categoryId : null;
    const res = await startDownload(t.url, {
      headers,
      ...partsSegments(),
      ...pageUrlOption(t.pageUrl),
      ...(edited ? { name: clean } : {}),
      ...(folder ? { folder } : {}),
      sort: !folder && sortEnabled,
      ...(explicitCategoryId ? { category: explicitCategoryId } : {}),
    });
    if (res.ok) {
      haptic('commit');
      // Close first: the sheet is a Modal (its own window), so a notice raised while it is still up is hidden under it.
      onClose();
      afterSheetCloses(() => showNotice({ message: notices.browser.addedToTransfers, actionLabel: foundTray.view, onAction: () => onView?.(res.id) }, 5000));
      return;
    }
    if (res.code === 'DUPLICATE') {
      onClose();
      afterSheetCloses(() => showNotice({ message: notices.addDownload.duplicate }));
      return;
    }
    haptic('fail');
    setMessage(res.debugMessage || notices.inline.startDownloadFailed);
    setPhase('ready');
  };

  // A file that matches the download waiting for a link: the file's name, host and size, and one button. No Start, no
  // name field, no folder chooser, because nothing new is being added.
  if (relink && (offerRelink || choice != null)) {
    return (
      <FloatingSheet visible={target != null} onClose={dismiss} title={probe?.name || t.name} subtitle={`${hostOf(t.url)}${size != null ? ` · ${formatBytes(size)}` : ''}`}>
        <View style={styles.body}>
          {message ? <Banner tone="danger" title={message} /> : null}
          {choice != null ? (
            <RelinkChoice message={choice} link={t.url} busy={relinking} onKeep={keepOld} onStartOver={() => void applyFoundLink(true)} />
          ) : (
            <>
              <Button label={RELINK.useForThis} icon="link" fullWidth loading={relinking} onPress={() => void applyFoundLink(false)} />
              <Button label="Cancel" variant="ghost" fullWidth disabled={relinking} onPress={dismiss} />
            </>
          )}
        </View>
      </FloatingSheet>
    );
  }

  return (
    <FloatingSheet visible={target != null} onClose={dismiss} title="Download" subtitle={hostOf(t.url)}>
      <View style={styles.body}>
        <TextField
          onSurface
          label="Name"
          value={name}
          onChangeText={(text) => {
            editedRef.current = true;
            setName(text);
          }}
          mono
          multiline
          minLines={1}
          size="lg"
          editable={phase === 'ready'}
          accessibilityLabel="File name"
        />
        <Text style={styles.meta}>{phase === 'probing' ? 'Checking the file' : size != null ? formatBytes(size) : 'Size unknown'}</Text>
        <SaveToChoice value={sub} onChange={setSub} root={root} previewFolder={previewFolder} disabled={adding} />
        {mobileNote ? <NoteRow text={mobileNote} /> : null}
        {t.installer ? <Banner tone="warning" title={banners.browser.installer.title} body={banners.browser.installer.body} /> : null}
        {doesntFit ? <Banner tone="danger" title={banners.addDownload.notEnoughSpace.title} body={noSpace} /> : null}
        {message ? <Banner tone="danger" title={message} /> : null}
        <View style={styles.actions}>
          <Button label="Cancel" variant="ghost" onPress={dismiss} disabled={adding || relinking} />
          {phase === 'error' ? (
            <Button label="Try again" onPress={() => setTries((n) => n + 1)} />
          ) : (
            <Button
              label="Start"
              loading={adding}
              disabled={phase !== 'ready' || doesntFit || folderMissing || relinking}
              onPress={() => void start()}
            />
          )}
        </View>
      </View>
    </FloatingSheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { gap: spacing.sm },
    meta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.md },
  });
