import { useEffect, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { CUSTOMER_FARE_GST_RATE } from '@drivx/domain';
import { Card, Text, useReducedMotion, useTheme } from '@drivx/ui';
import { money } from '../customer/labels';

function clock(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

/** A live, shared view of the pickup wait clock. The server remains the fare source of truth. */
export function PickupWaitCard({
  arrivalConfirmedAtMs,
  waitingStartedAtMs,
  freeMinutes,
  ratePaise,
  active,
}: {
  arrivalConfirmedAtMs: number | null;
  waitingStartedAtMs: number | null;
  freeMinutes: number;
  ratePaise: number;
  active: boolean;
}) {
  const theme = useTheme();
  const focused = useIsFocused();
  const reducedMotion = useReducedMotion();
  const [now, setNow] = useState(() => Date.now());
  const [pulse] = useState(() => new Animated.Value(0.55));
  useEffect(() => {
    if (!focused || !active || arrivalConfirmedAtMs === null) return undefined;
    const initial = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [focused, active, arrivalConfirmedAtMs]);
  useEffect(() => {
    if (!focused || !active || arrivalConfirmedAtMs === null || reducedMotion) {
      pulse.setValue(1);
      return undefined;
    }
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.55, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    animation.start();
    return () => animation.stop();
  }, [active, arrivalConfirmedAtMs, pulse, focused, reducedMotion]);

  const freeMs = Math.max(0, freeMinutes) * 60_000;
  const startsAt = waitingStartedAtMs ?? arrivalConfirmedAtMs;
  const waitingHasStarted = startsAt !== null && now >= startsAt;
  const elapsedMs = startsAt === null ? 0 : Math.max(0, now - startsAt);
  const freeRemainingSeconds = Math.max(0, (freeMs - elapsedMs) / 1_000);
  const paidMinutes = waitingHasStarted && freeMs > 0 && elapsedMs > freeMs
    ? Math.ceil((elapsedMs - freeMs) / 60_000)
    : waitingHasStarted && freeMs === 0 && elapsedMs > 0
      ? Math.ceil(elapsedMs / 60_000)
      : 0;
  const waitingPaise = paidMinutes * Math.max(0, ratePaise);
  const estimatedTaxPaise = Math.round(waitingPaise * CUSTOMER_FARE_GST_RATE);
  const progress = freeMs > 0 && waitingHasStarted ? Math.min(1, elapsedMs / freeMs) : 0;

  return (
    <Card tone={arrivalConfirmedAtMs !== null ? 'flat' : 'inset'} style={{ gap: theme.spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
        {arrivalConfirmedAtMs !== null ? (
          <Animated.View style={{
            width: 11,
            height: 11,
            borderRadius: 6,
            backgroundColor: active ? theme.colors.success : theme.colors.textFaint,
            opacity: active ? pulse : 1,
            transform: [{ scale: active ? pulse.interpolate({ inputRange: [0.55, 1], outputRange: [0.85, 1.2] }) : 1 }],
          }} />
        ) : null}
        <Text variant="overline" tone={active && arrivalConfirmedAtMs !== null ? 'success' : 'brand'}>
          {arrivalConfirmedAtMs === null ? 'PICKUP WAIT POLICY' : active ? 'DRIVER AT PICKUP' : 'PICKUP WAIT'}
        </Text>
      </View>

      {arrivalConfirmedAtMs === null ? (
        <>
          <Text variant="subheading" tone="brand">First {freeMinutes} minutes are free</Text>
          <Text variant="caption" tone="muted">
            The timer begins when the driver reaches pickup, or at the booked time if they arrive early. After free time, waiting is {money(ratePaise)} per started minute until the trip start code is used. GST is added on the final fare.
          </Text>
        </>
      ) : !active ? (
        <Text variant="caption" tone="muted">Pickup waiting ended when the trip start code was used. The final waiting line is included in the fare.</Text>
      ) : !waitingHasStarted ? (
        <>
          <Text variant="caption" tone="muted">The driver arrived early. Free waiting starts at the booked pickup time.</Text>
          <Text variant="fare" tone="brand">{clock((startsAt! - now) / 1_000)}</Text>
        </>
      ) : freeRemainingSeconds > 0 ? (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: theme.spacing.md }}>
            <View style={{ flex: 1, gap: theme.spacing.xxs }}>
              <Text variant="subheading" tone="brand">Free wait remaining</Text>
              <Text variant="caption" tone="muted">After this, {money(ratePaise)} per started minute</Text>
            </View>
            <Text variant="fare" tone="brand">{clock(freeRemainingSeconds)}</Text>
          </View>
          <View style={{ height: 8, overflow: 'hidden', borderRadius: 8, backgroundColor: theme.colors.surfaceMuted }}>
            <View style={{ width: `${Math.round(progress * 100)}%`, height: '100%', borderRadius: 8, backgroundColor: theme.colors.primary }} />
          </View>
        </>
      ) : (
        <>
          <Text variant="caption" tone="warning">Paid waiting · {paidMinutes} {paidMinutes === 1 ? 'minute' : 'minutes'}</Text>
          <Text variant="fare" tone="brand">{money(waitingPaise)}</Text>
          <Text variant="caption" tone="muted">
            Waiting so far · {money(waitingPaise)} + estimated GST ({Math.round(CUSTOMER_FARE_GST_RATE * 100)}%) {money(estimatedTaxPaise)}. Charge grows by {money(ratePaise)} per started minute until the trip starts.
          </Text>
        </>
      )}
    </Card>
  );
}
