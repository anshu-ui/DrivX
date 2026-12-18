import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from 'expo-router';
import { nextBookingClockWakeAt } from './bookingClock';

/** Keep booking deadlines current without redrawing the entire form on a timer. */
export function useBookingClock(scheduledForMs: number | null, quoteExpiresAtMs: number | null): number {
  const focused = useIsFocused();
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!focused) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      if (timer !== undefined) clearTimeout(timer);
    };
    const refresh = () => {
      clear();
      const now = Date.now();
      setNowMs(now);
      timer = setTimeout(refresh, Math.max(1, nextBookingClockWakeAt(now, scheduledForMs, quoteExpiresAtMs) - now));
    };
    if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
      else clear();
    });
    return () => { clear(); subscription.remove(); };
  }, [focused, scheduledForMs, quoteExpiresAtMs]);
  return nowMs;
}
