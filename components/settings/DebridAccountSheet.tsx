import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { maglevEngine } from 'maglev-engine';
import type { DebridAccount, DebridConnectStart, DebridService, EngineErrorCode } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import { debridSettingsCopy as settingsCopy, debridSheetCopy as copy } from '../../constants/debridSettingsCopy';
import { DEBRID_NAMES, debridErrorCopy, isExperimentalService } from '../../utils/debridCopy';
import { activeJobCount, isFreeTorBox, planText } from '../../utils/debridAccounts';
import { Button, Sheet, TextField } from '../ui';
import { useCopied } from '../motion';
import { copiedCopy } from '../../constants/copy';

type View_ = 'start' | 'code' | 'key' | 'connected';
type Problem = 'expired' | 'denied' | 'network' | 'refused' | null;

const DEFAULT_POLL_SEC = 5;

/** Offcloud has no sign-in on its website for apps: only a pasted API key. */
const KEY_ONLY: ReadonlySet<DebridService> = new Set<DebridService>(['offcloud']);

/**
 * One debrid account: connect (sign in on the service's site with a short code or PIN, or paste a key), see the account,
 * and disconnect. The key is never held here except while a pasted one is on its way to `debridSaveKey`; a sign-in
 * answers with a name only, the service's key goes straight to the key store.
 * Closing the sheet drops a sign-in in progress. Disconnect asks first, and says how many transfers stop.
 */
export function DebridAccountSheet({
  visible,
  service,
  account,
  onClose,
  onChanged,
}: {
  visible: boolean;
  service: DebridService;
  /** What the page knows about this service; `null` before it has loaded. */
  account: DebridAccount | null;
  onClose: () => void;
  /** The account changed (connected or disconnected): the page reloads. */
  onChanged: () => void;
}) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const { showNotice } = useMaglevEngine();
  const name = DEBRID_NAMES[service];
  const [codeCopied, flashCode] = useCopied();
  const word = copy.codeWord[service];

  const connected = !!account?.connected && account.state === 'ok';
  const [view, setView] = useState<View_>('start');
  const [session, setSession] = useState<DebridConnectStart | null>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const [problemText, setProblemText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [confirm, setConfirm] = useState<{ jobs: number } | null>(null);
  // A sign-in that is open. Closing the sheet, or a new start, ends the previous one.
  const live = useRef(false);

  const cancelSession = useCallback(() => {
    if (!live.current) return;
    live.current = false;
    void maglevEngine.debridConnectCancel(service);
  }, [service]);

  // Every open starts on the right view; closing drops the sign-in and forgets a half-typed key.
  useEffect(() => {
    if (visible) {
      setView(connected ? 'connected' : 'start');
      setProblem(null);
      setProblemText(null);
      setSession(null);
      setKey('');
      setBusy(false);
      setConfirm(null);
    } else {
      cancelSession();
      setKey('');
    }
    // `connected` is read once per open; a later change is handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // The sign-in finished (the page reloaded the account) or the account was disconnected.
  useEffect(() => {
    if (!visible) return;
    if (connected && view !== 'connected') {
      live.current = false;
      setSession(null);
      setKey('');
      setView('connected');
    } else if (!connected && view === 'connected') {
      setView('start');
    }
  }, [connected, view, visible]);

  const fail = useCallback(
    (code: EngineErrorCode | string) => {
      if (code === 'DEBRID_NETWORK_REFUSED' || code === 'DEBRID_ACCOUNT_CLOSED') {
        const c = debridErrorCopy(code, service);
        setProblem('refused');
        setProblemText(`${c.title}. ${c.body}`);
      } else {
        setProblem('network');
        setProblemText(null);
      }
    },
    [service],
  );

  const start = useCallback(async () => {
    haptic('tap');
    cancelSession();
    setBusy(true);
    setProblem(null);
    const res = await maglevEngine.debridConnectStart(service);
    setBusy(false);
    if (!res.ok) return fail(res.code);
    live.current = true;
    setSession(res);
    setView('code');
  }, [service, cancelSession, fail]);

  // Poll at the service's interval while the code is on screen. A poll answers one of four states; nothing is saved
  // until the service gives a key, and the key stays in native code.
  useEffect(() => {
    if (!visible || view !== 'code' || !session || problem) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const res = await maglevEngine.debridConnectPoll(service);
      if (stop) return;
      if (!res.ok) {
        live.current = false;
        return fail(res.code);
      }
      if (res.state === 'connected') {
        live.current = false;
        showNotice({ message: copy.connected(name) }, 3000);
        onChanged();
        return;
      }
      if (res.state === 'expired' || res.state === 'denied') {
        live.current = false;
        setProblem(res.state);
        return;
      }
      timer = setTimeout(() => void tick(), Math.max(1, session.intervalSec || DEFAULT_POLL_SEC) * 1000);
    };
    timer = setTimeout(() => void tick(), Math.max(1, session.intervalSec || DEFAULT_POLL_SEC) * 1000);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [visible, view, session, problem, service, name, onChanged, showNotice, fail]);

  const copyCode = async () => {
    if (!session) return;
    try {
      await Clipboard.setStringAsync(session.userCode);
      haptic('done');
      // The button turns into a check, so there is no toast.
      flashCode(copiedCopy.code(word));
    } catch {
      showNotice({ message: copy.copyFailed }, 3000);
    }
  };
  const openService = () => {
    if (!session) return;
    haptic('tap');
    Linking.openURL(session.verifyUrl).catch(() => showNotice({ message: copy.openFailed(name) }, 4000));
  };

  const saveKey = async () => {
    const k = key.trim();
    if (!k || busy) return;
    haptic('commit');
    setBusy(true);
    setProblem(null);
    const res = await maglevEngine.debridSaveKey(service, k);
    setBusy(false);
    if (!res.ok) {
      haptic('fail');
      if (res.code === 'DEBRID_SIGN_IN') {
        setProblem('refused');
        setProblemText(copy.keyRefused(name));
      } else fail(res.code);
      return;
    }
    setKey('');
    showNotice({ message: copy.connected(name) }, 3000);
    onChanged();
  };

  const askDisconnect = async () => {
    haptic('warn');
    setConfirm({ jobs: await activeJobCount(service) });
  };
  const disconnect = async () => {
    const jobs = confirm?.jobs ?? 0;
    setBusy(true);
    const res = await maglevEngine.debridDisconnect(service);
    setBusy(false);
    if (!res.ok) {
      haptic('fail');
      showNotice({ message: copy.disconnectFailed }, 4000);
      return;
    }
    setConfirm(null);
    showNotice({ message: jobs > 0 ? copy.stopped(jobs, name) : copy.disconnected(name) }, 4000);
    onChanged();
    onClose();
  };

  const onBack = () => {
    cancelSession();
    setProblem(null);
    setSession(null);
    setView('start');
  };

  const problemLine =
    problem === 'expired'
      ? copy.expired(word)
      : problem === 'denied'
        ? copy.denied(name)
        : problem === 'network'
          ? copy.noNetwork(name)
          : problem === 'refused'
            ? problemText
            : null;

  const title = view === 'connected' ? name : copy.connectTitle(name);
  const signedOut = !!account?.connected && account.state === 'sign_in';

  return (
    <>
      <Sheet visible={visible && !confirm} onClose={onClose} title={title}>
        <View style={s.body}>
          {view === 'start' ? (
            <>
              <Text style={s.text}>
                {signedOut ? copy.signedOutBody(name) : KEY_ONLY.has(service) ? copy.connectBodyKeyOnly(name) : copy.connectBody(name)}
              </Text>
              {isExperimentalService(service) ? <Text style={s.muted}>{copy.experimental(name)}</Text> : null}
              {problemLine ? <Text style={s.problem} accessibilityLiveRegion="polite">{problemLine}</Text> : null}
              {KEY_ONLY.has(service) ? (
                <Button label={copy.pasteKeyButton} onPress={() => { setProblem(null); setView('key'); }} disabled={busy} />
              ) : (
                <>
                  <Button label={copy.signInButton(name)} onPress={() => void start()} loading={busy} />
                  <Button label={copy.pasteKeyButton} variant="secondary" onPress={() => { setProblem(null); setView('key'); }} disabled={busy} />
                </>
              )}
              {signedOut ? <Button label={copy.disconnect} variant="danger" onPress={() => void askDisconnect()} /> : null}
            </>
          ) : null}

          {view === 'code' && session ? (
            <>
              <Text style={s.text}>{copy.openBody(name, word)}</Text>
              <Text selectable style={s.code} accessibilityLabel={`${word} ${session.userCode.split('').join(' ')}`}>
                {session.userCode}
              </Text>
              {problemLine ? (
                <>
                  <Text style={s.problem} accessibilityLiveRegion="polite">{problemLine}</Text>
                  <Button label={problem === 'expired' ? copy.newCode(word) : copy.tryAgain} onPress={() => void start()} loading={busy} />
                </>
              ) : (
                <>
                  <Button label={copy.openButton(name)} icon="external" onPress={openService} />
                  <Button label={copy.copyButton(word)} icon={codeCopied ? 'check' : 'copy'} variant="secondary" onPress={() => void copyCode()} />
                  <Text style={s.muted}>
                    {word === 'PIN' ? copy.footerPin : copy.footer(Math.max(1, Math.round((session.expiresInSec || 600) / 60)))}
                  </Text>
                </>
              )}
              <Button label={copy.back} variant="ghost" onPress={onBack} />
            </>
          ) : null}

          {view === 'key' ? (
            <>
              <TextField
                label={copy.keyLabel}
                help={copy.keyHelp[service]}
                error={problem === 'refused' || problem === 'network' ? (problemLine ?? undefined) : undefined}
                value={key}
                onChangeText={(t) => {
                  setKey(t);
                  if (problem) setProblem(null);
                }}
                mono
                secureTextEntry
                onSubmitEditing={() => void saveKey()}
                returnKeyType="done"
              />
              <Button label={copy.connect} onPress={() => void saveKey()} loading={busy} disabled={!key.trim()} />
              <Button label={copy.back} variant="ghost" onPress={() => { setKey(''); setProblem(null); setView('start'); }} disabled={busy} />
            </>
          ) : null}

          {view === 'connected' && account ? (
            <>
              <View style={s.lines}>
                {account.name ? <Text style={s.text}>{copy.linesName(account.name)}</Text> : null}
                {planText(account) ? <Text style={s.text}>{planText(account)}</Text> : null}
              </View>
              {isFreeTorBox(account) ? <Text style={s.text}>{settingsCopy.torboxFreeNote}</Text> : null}
              {isExperimentalService(service) ? <Text style={s.muted}>{copy.experimental(name)}</Text> : null}
              <Button label={copy.disconnect} variant="danger" onPress={() => void askDisconnect()} />
            </>
          ) : null}
        </View>
      </Sheet>

      <Sheet visible={visible && !!confirm} onClose={() => setConfirm(null)} title={copy.disconnectTitle(name)}>
        <View style={s.body}>
          <Text style={s.text}>{copy.disconnectBody(name)}</Text>
          {confirm && confirm.jobs > 0 ? <Text style={s.text}>{copy.disconnectJobs(confirm.jobs, name)}</Text> : null}
          <Button label={copy.disconnect} variant="dangerFilled" onPress={() => void disconnect()} loading={busy} />
          <Button label={copy.cancel} variant="secondary" onPress={() => setConfirm(null)} disabled={busy} />
        </View>
      </Sheet>
    </>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { gap: spacing.md, paddingBottom: spacing.lg },
    lines: { gap: spacing.xs },
    text: { ...type.body, fontSize: type.size.base, color: c.text },
    muted: { ...type.body, fontSize: type.size.md, color: c.textMuted },
    problem: { ...type.body, fontSize: type.size.base, color: c.danger },
    code: {
      ...type.mono,
      fontSize: type.size.display,
      color: c.text,
      letterSpacing: 4,
      textAlign: 'center',
      minHeight: touch.min,
      paddingVertical: spacing.md,
      backgroundColor: c.surface,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: radius.md,
    },
  });
