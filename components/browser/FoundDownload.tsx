import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { getCookies, sanitizeFileName, type DownloadOptions, type UrlProbe } from 'maglev-engine';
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
import { SaveToChoice } from './SaveToChoice';
import { saveFolder } from './saveTo';
import { pageUrlOption } from './pageUrlOption';
import { preferredFoundFileName } from './defaultName';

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

/** Name, size and folder for one file, then Start. Same checks as Add download (probe, free space, admission). */
export function FoundDownloadSheet({ target, onClose, onView }: { target: DownloadTarget | null; onClose: () => void; /** Opens the new download in Transfers (the View action on the notice). */ onView?: (id: string) => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { probeUrl, startDownload, showNotice, onMeteredNetwork } = useMaglevEngine();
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
      setMessage(probeErrorView(res.code, res.message, res.httpStatus).body);
      setPhase('error');
    })();
    // The target object changes with every render of the parent; the link and a retry decide a new probe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, tries, probeUrl]);

  const size = probe?.size ?? t?.size ?? null;
  const { doesntFit, noSpace } = useDownloadAdmission(size, phase === 'ready');

  if (!t) return null;
  const mobileNote = phase === 'ready' ? mobileDataLine(onMeteredNetwork, settings.network.wifiOnly, size) : null;
  const adding = phase === 'adding';
  const root = settings.storage.defaultPath;
  const folder = sub != null ? saveFolder(root, sub) : null;
  const folderMissing = sub != null && folder == null;

  const start = async () => {
    setPhase('adding');
    setMessage(null);
    const clean = sanitizeFileName(name.trim());
    const edited = name.trim() !== '' && clean !== (probe?.name ?? t.name);
    const headers = await downloadHeaders(t);
    const res = await startDownload(t.url, { headers, ...pageUrlOption(t.pageUrl), ...(edited ? { name: clean } : {}), ...(folder ? { folder } : {}) });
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
    setMessage(res.message || notices.inline.startDownloadFailed);
    setPhase('ready');
  };

  return (
    <FloatingSheet visible={target != null} onClose={onClose} title="Download" subtitle={hostOf(t.url)}>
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
        <SaveToChoice value={sub} onChange={setSub} root={root} disabled={adding} />
        {mobileNote ? <NoteRow text={mobileNote} /> : null}
        {t.installer ? <Banner tone="warning" title={banners.browser.installer.title} body={banners.browser.installer.body} /> : null}
        {doesntFit ? <Banner tone="danger" title={banners.addDownload.notEnoughSpace.title} body={noSpace} /> : null}
        {message ? <Banner tone="danger" title={message} /> : null}
        <View style={styles.actions}>
          <Button label="Cancel" variant="ghost" onPress={onClose} disabled={adding} />
          {phase === 'error' ? (
            <Button label="Try again" onPress={() => setTries((n) => n + 1)} />
          ) : (
            <Button label="Start" loading={adding} disabled={phase !== 'ready' || doesntFit || folderMissing} onPress={() => void start()} />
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
