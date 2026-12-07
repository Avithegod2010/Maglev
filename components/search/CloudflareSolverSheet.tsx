import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import type { WebViewMessageEvent } from 'react-native-webview';
import { clearCookies, getCookies } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { Button } from '../ui';
import { clearanceValue, hostOf, isCheckPageTitle, solveVerdict } from '../../utils/search/challenge';
import { setClearance } from '../../utils/search/clearance';

/** The WebView gives up after this long. */
const SOLVE_TIMEOUT_MS = 60_000;

// Reports the WebView's own User-Agent. Cloudflare ties cf_clearance to it, so every later request to the host reuses it.
// It also reports the page title and whether Cloudflare's check box is on screen, so a finished check is told from a running one.
const READ_PAGE =
  'try{window.ReactNativeWebView.postMessage(JSON.stringify({ua:navigator.userAgent,title:document.title||"",box:!!document.querySelector("#challenge-running,#challenge-stage,.cf-turnstile")}))}catch(e){}true;';

const log = (msg: string) => {
  if (__DEV__) console.log(`[check] ${msg}`);
};

/**
 * Full-screen check for one source. The user passes the Cloudflare check themselves in a real WebView;
 * nothing here scripts or clicks it. On every page finish the cookie jar is read for the host. A cf_clearance the jar
 * already held when the sheet opened is the one Cloudflare just refused, so the sheet removes it first and closes only
 * on a different one, once the page is no longer the check page. Then it stores {host, userAgent, at} and calls onSolved.
 */
export function CloudflareSolverSheet({
  visible,
  providerName,
  solverUrl,
  onClose,
  onSolved,
}: {
  visible: boolean;
  providerName: string;
  solverUrl: string;
  onClose: () => void;
  /** Called after the clearance is stored: re-run that provider's search once. */
  onSolved: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const [timedOut, setTimedOut] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ua = useRef<string | null>(null);
  const done = useRef(false);
  const lastUrl = useRef(solverUrl);
  const before = useRef<string | null>(null);
  const onCheckPage = useRef<boolean | null>(null);
  const [ready, setReady] = useState(false);

  const check = useCallback(
    async (url: string) => {
      if (done.current) return;
      const cookies = await getCookies(url);
      if (done.current) return;
      const why = solveVerdict(cookies, before.current, onCheckPage.current);
      if (!why) {
        log(`staying open: clearance ${clearanceValue(cookies) ? (clearanceValue(cookies) === before.current ? 'is the old one' : 'found, page still checking') : 'not set yet'}`);
        return;
      }
      if (!ua.current) return; // the message handler retries once the User-Agent arrives
      log(`closing: ${why}`);
      done.current = true;
      setClearance(hostOf(solverUrl), ua.current);
      onSolved();
    },
    [solverUrl, onSolved],
  );

  useEffect(() => {
    if (!visible) return;
    done.current = false;
    ua.current = null;
    onCheckPage.current = null;
    lastUrl.current = solverUrl;
    setTimedOut(false);
    setReady(false);
    let alive = true;
    void (async () => {
      before.current = clearanceValue(await getCookies(solverUrl));
      if (before.current) {
        // Whatever clearance is there was refused (the sheet only opens after a new check), so drop it before loading.
        await clearCookies([solverUrl]);
        if (clearanceValue(await getCookies(solverUrl)) === null) before.current = null;
        log('removed an old clearance before loading');
      }
      if (alive) setReady(true);
    })();
    const t = setTimeout(() => {
      if (!done.current) {
        log('timed out');
        setTimedOut(true);
      }
    }, SOLVE_TIMEOUT_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [visible, attempt, solverUrl]);

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      try {
        const m = JSON.parse(e.nativeEvent.data);
        if (typeof m?.ua === 'string' && m.ua) {
          ua.current = m.ua;
          onCheckPage.current = Boolean(m.box) || isCheckPageTitle(String(m.title ?? ''));
          void check(lastUrl.current);
        }
      } catch {
        // Not our message.
      }
    },
    [check],
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, spacing.md) }]} accessibilityViewIsModal>
        <View style={styles.head}>
          <Text style={styles.title} accessibilityRole="header">
            {`Check ${providerName}`}
          </Text>
          <Text style={styles.caption}>Cloudflare is checking that you're a person. If a box appears, tick it.</Text>
        </View>
        <View style={styles.web}>
          {visible && ready ? (
            <WebView
              key={attempt}
              source={{ uri: solverUrl }}
              injectedJavaScript={READ_PAGE}
              onMessage={onMessage}
              onLoadEnd={(e: { nativeEvent: { url?: string } }) => {
                lastUrl.current = e.nativeEvent.url || solverUrl;
              }}
              javaScriptEnabled
              domStorageEnabled
              thirdPartyCookiesEnabled
              setSupportMultipleWindows={false}
              style={styles.webview}
            />
          ) : null}
        </View>
        <View style={styles.foot}>
          {timedOut ? <Text style={styles.error}>Didn't finish. Try again or close.</Text> : null}
          <View style={styles.actions}>
            {timedOut ? <Button label="Try again" variant="secondary" onPress={() => setAttempt((n) => n + 1)} /> : null}
            <Button label="Close" variant={timedOut ? 'ghost' : 'secondary'} onPress={onClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    head: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.xs },
    title: { ...type.heading, fontSize: type.size.xl, color: c.text },
    caption: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    web: { flex: 1, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.border },
    webview: { flex: 1, backgroundColor: c.bg },
    foot: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
    error: { ...type.body, fontSize: type.size.md, color: c.danger },
    actions: { flexDirection: 'row', gap: spacing.sm, justifyContent: 'flex-end' },
  });
