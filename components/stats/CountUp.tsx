import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Easing, cancelAnimation, useAnimatedReaction, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { COUNT_UP_MS, COUNT_UP_STEPS, countUpShare, countUpText, stepped } from '../../constants/touches';
import { useMotion } from '../ui/useMotion';

/** 1 means "show the real totals": the value everywhere outside a Stats screen that is counting. */
const ShareContext = createContext(1);
/** Lets the screen say its totals have arrived, which is when the count starts. */
const StartContext = createContext<() => void>(() => {});

/**
 * Stats totals count up from zero when the screen opens: 12 hard steps over 600 ms, fast at first and slowing at the end.
 * The clock runs on the UI thread; the text re-renders only when it reaches a new step (12 times), never per frame.
 * The clock starts when the screen says its numbers have loaded (`useStartCountUp`), so a slow read never plays it over empty values.
 * It plays once per visit, so coming back to check a number is not slowed down. With "Remove animations" on, the
 * totals are simply there.
 */
export function CountUpProvider({ children }: { children: React.ReactNode }) {
  const m = useMotion();
  const clock = useSharedValue(m.disabled ? 1 : 0);
  const [step, setStep] = useState(m.disabled ? COUNT_UP_STEPS : 0);
  const [started, setStarted] = useState(false);
  const start = useCallback(() => setStarted(true), []);
  useEffect(() => {
    if (m.disabled) {
      setStep(COUNT_UP_STEPS);
      return undefined;
    }
    if (!started) return undefined;
    clock.value = withTiming(1, { duration: COUNT_UP_MS, easing: Easing.linear });
    return () => cancelAnimation(clock);
    // Once per visit: a later change of the reduce-motion flag does not replay it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);
  useAnimatedReaction(
    () => Math.round(stepped(clock.value, COUNT_UP_STEPS) * COUNT_UP_STEPS),
    (now, before) => {
      if (now !== before) scheduleOnRN(setStep, now);
    },
  );
  return <StartContext.Provider value={start}>
      <ShareContext.Provider value={countUpShare(step)}>{children}</ShareContext.Provider>
    </StartContext.Provider>;
}

/** The text with its numbers at the current count-up share ("48.2 GB" shows "0.0 GB", "12.7 GB", ... "48.2 GB"). */
export function useCountUp(text: string): string {
  return countUpText(text, useContext(ShareContext));
}

/** Call with true once the totals are in; the count-up begins then. Safe to leave true: it starts once. */
export function useStartCountUp(ready: boolean): void {
  const start = useContext(StartContext);
  useEffect(() => {
    if (ready) start();
  }, [ready, start]);
}
