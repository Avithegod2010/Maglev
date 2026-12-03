import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { maglevEngine, type SignInStatusWord } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { useMaglevEngine } from '../../context/EngineContext';
import { ThemeColors, spacing, type } from '../../constants/theme';
import { signInCopy } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { Button, Dialog, Sheet } from '../ui';
import { SiteStatusLine } from './SiteStatusLine';
import { openSignInTab, signInStatusLabel } from '../../utils/signIn';
import { SIGN_IN_SETTINGS_FAILED, isSignInWarning } from '../../utils/signInSettings';

interface Props {
  /** The site the sheet is about; null closes it. */
  site: string | null;
  /** The word the list showed, until the engine answers with a fresher one. */
  status: SignInStatusWord | null;
  onClose: () => void;
  /** The list changed (a site stopped), so the page reads it again. */
  onChanged: () => void;
}

type Step = 'sheet' | 'stop' | 'private';

/**
 * The short sheet behind a site row: its status, Sign in to {site} and Stop using my account. Stop asks first, in a
 * dialog over the page (the sheet slides away while it is up). On a phone where private browsing blocks the sign-in,
 * Sign in asks about that before it opens the browser.
 */
export function SignInSiteSheet({ site, status, onClose, onChanged }: Props) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { showNotice } = useMaglevEngine();
  const [step, setStep] = useState<Step>('sheet');
  const [fresh, setFresh] = useState<{ word: SignInStatusWord; canSignIn: boolean; privateActive: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // The sheet and the dialogs keep their last site while they slide out.
  const lastSite = useRef('');
  if (site) lastSite.current = site;
  const shown = site ?? lastSite.current;

  useEffect(() => {
    if (!site) return;
    setStep('sheet');
    setFresh(null);
    let cancelled = false;
    maglevEngine
      .signInStatus(site)
      .then((r) => {
        if (!cancelled && r.ok) setFresh({ word: r.status, canSignIn: r.browser.available, privateActive: r.privateActive });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [site]);

  const word = fresh?.word ?? status;
  const close = () => {
    setStep('sheet');
    onClose();
  };

  const signIn = () => {
    if (fresh?.privateActive) {
      setStep('private');
      return;
    }
    close();
    openSignInTab(router, shown);
  };

  const stop = async (signOut: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await maglevEngine.signInRemoveSite(shown, signOut);
      if (r.ok) {
        haptic('done');
        onChanged();
      } else {
        showNotice({ message: SIGN_IN_SETTINGS_FAILED });
      }
    } catch {
      showNotice({ message: SIGN_IN_SETTINGS_FAILED });
    }
    setBusy(false);
    close();
  };

  return (
    <>
      <Sheet visible={site !== null && step === 'sheet'} onClose={close} title={shown}>
        <View style={s.body}>
          {word ? <SiteStatusLine label={signInStatusLabel(word)} warning={isSignInWarning(word)} /> : null}
          {fresh?.canSignIn ? <Button label={signInCopy.signInTo(shown)} icon="lock" variant="primary" fullWidth onPress={signIn} /> : null}
          <Button label={signInCopy.stopUsing} variant="secondary" fullWidth onPress={() => setStep('stop')} />
        </View>
      </Sheet>

      <Dialog
        visible={site !== null && step === 'stop'}
        onClose={close}
        title={signInCopy.removeTitle(shown)}
        actions={
          <>
            <Button label={signInCopy.removeKeep} variant="secondary" fullWidth disabled={busy} onPress={() => stop(false)} />
            <Button label={signInCopy.removeSignOut} variant="danger" fullWidth disabled={busy} onPress={() => stop(true)} />
            <Text style={s.caption}>{shown === 'youtube.com' ? signInCopy.removeSignOutCaptionGoogle : signInCopy.removeSignOutCaption(shown)}</Text>
            <Button label={signInCopy.cancel} variant="ghost" fullWidth onPress={close} />
          </>
        }
      />

      <Dialog
        visible={site !== null && step === 'private'}
        onClose={close}
        title={signInCopy.privateSignInTitle}
        icon="lock"
        actions={
          <>
            <Button
              label={signInCopy.openSettings}
              variant="primary"
              fullWidth
              onPress={() => {
                close();
                router.push('/settings/browser-privacy' as never);
              }}
            />
            <Button label={signInCopy.close} variant="secondary" fullWidth onPress={close} />
          </>
        }
      >
        <Text style={s.caption}>{signInCopy.privateSignInBody}</Text>
      </Dialog>
    </>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { gap: spacing.md, paddingBottom: spacing.lg },
    caption: { ...type.body, fontSize: type.size.sm, color: c.textMuted, textAlign: 'center' },
  });

