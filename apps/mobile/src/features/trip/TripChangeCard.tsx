import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, Sheet, Text, useTheme } from '@drivx/ui';
import type { Place } from '@drivx/domain';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import { addressLine, dateTime, money } from '../customer/labels';
import { useSavedPlaces } from '../customer/queries';
import { PlaceSearchPanel } from '../customer/PlaceSearchPanel';
import { PickupTimeWheelModal } from '../customer/PickupTimeWheelModal';
import { scheduledEpochMs } from '../customer/booking';
import { tripChangeOf, type TripChange } from './changeTypes';

type Request = { kind: 'schedule'; scheduledForMs: number } |
  { kind: 'destination'; destination: Place } | { kind: 'extension'; extraMinutes: 60 };

export function TripChangeCard({ bookingId, status, serviceTypeId, tripDirection, stopCount, pending, driver = false }: {
  bookingId: string;
  status: string;
  serviceTypeId: string | null;
  tripDirection: string | null;
  stopCount: number;
  pending: TripChange | null;
  driver?: boolean;
}) {
  const theme = useTheme();
  const client = useQueryClient();
  const [picker, setPicker] = useState<'schedule' | 'destination' | null>(null);
  const places = useSavedPlaces(!driver && picker === 'destination');
  const [now, setNow] = useState(() => Date.now());
  const [preview, setPreview] = useState<TripChange | null>(null);
  const [times, setTimes] = useState<{ scheduledForMs: number; indicativeDrivers: number | null }[] | null>(null);
  const [showFare, setShowFare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const active = preview && preview.expiresAtMs > now && (!pending || pending.id !== preview.id) ? preview : (pending ?? preview);
  const expiry = active?.expiresAtMs ?? null;
  useEffect(() => {
    if (expiry === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timer);
  }, [expiry]);

  const change = active && active.expiresAtMs > now ? active : null;
  const canSchedule = !driver && ['requested', 'searching_driver'].includes(status);
  const running = ['trip_started', 'in_progress'].includes(status);
  const canDestination = !driver && running && tripDirection === 'one_way' && !stopCount && serviceTypeId !== 'chauffeur_daily';
  const canExtend = !driver && running && (serviceTypeId === 'chauffeur_hourly' || serviceTypeId === 'chauffeur_daily' || tripDirection === 'round_trip');

  async function refresh() {
    await Promise.all(['booking', 'bookings', 'driverTrip', 'driverDutyCalendar'].map((key) =>
      client.invalidateQueries({ queryKey: [key] })));
  }
  async function request(input: Request) {
    setPicker(null); setBusy(true); setNotice(null); setPreview(null); setTimes(null); setShowFare(false);
    try {
      const result = await callFunction(firebase(), 'previewTripChange', { bookingId, ...input });
      const next = tripChangeOf(result);
      if (!next) throw new Error('The estimate could not be read. Please try again.');
      setPreview(next);
      await refresh();
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not get a change estimate.'); }
    finally { setBusy(false); }
  }
  async function findTimes() {
    if (!change?.scheduledForMs) return;
    setBusy(true); setNotice(null); setTimes(null);
    try {
      const result = await callFunction<unknown, { times: { scheduledForMs: number; indicativeDrivers: number | null }[] }>(
        firebase(), 'suggestTripPickupTimes', { bookingId, scheduledForMs: change.scheduledForMs });
      setTimes(result.times);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not check nearby times.'); }
    finally { setBusy(false); }
  }
  async function respond(decision: 'confirm' | 'decline') {
    if (!change) return;
    setBusy(true); setNotice(null);
    try {
      const result = await callFunction<unknown, { state: string }>(firebase(), 'respondTripChange', {
        bookingId, changeId: change.id, decision,
      });
      setPreview(null); setTimes(null); setShowFare(false);
      setNotice(result.state === 'awaiting_driver' ? 'Sent to your driver for approval.' :
        result.state === 'applied' ? 'Trip updated.' : 'Change declined or withdrawn.');
      await refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not update the trip.');
      await refresh();
    } finally { setBusy(false); }
  }

  if (!canSchedule && !canDestination && !canExtend && !(change?.stage === 'awaiting_driver' && running)) return null;
  const awaiting = change?.stage === 'awaiting_driver';
  return <Card style={{ gap: theme.spacing.sm }}>
    <Text variant="subheading" tone="brand">{awaiting ? 'Trip change request' : 'Manage trip'}</Text>
    {change && (!driver || awaiting) ? <>
      <Text variant="bodyStrong">{change.kind === 'schedule' ? 'New pickup time' : change.kind === 'destination' ? 'New destination' : 'One extra hour'}</Text>
      {change.scheduledForMs ? <Text>{dateTime(change.scheduledForMs)}</Text> : null}
      {change.destination ? <Text>{addressLine(change.destination)}</Text> : null}
      {change.plannedEndAtMs ? <Text variant="caption">Planned end · {dateTime(change.plannedEndAtMs)}</Text> : null}
      <Text variant="body">Previous {money(change.previousTotalPaise)} · Updated estimate {money(change.projectedFare.totalPaise)}</Text>
      <Text variant="caption" tone="muted">GST in estimate {money(change.projectedFare.taxPaise)}. Final fare follows the saved rates and actual trip readings.</Text>
      <Button size="sm" appearance="secondary" label={showFare ? 'Hide fare breakdown' : 'Show fare breakdown'} onPress={() => setShowFare(!showFare)} />
      {showFare ? <View style={{ gap: theme.spacing.xxs }}>
        {change.projectedFare.items.map((line) => <View key={line.key} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <Text variant="caption" tone="muted" style={{ flex: 1 }}>{line.label}</Text>
          <Text variant="caption">{money(line.amountPaise)}</Text>
        </View>)}
        <Text variant="caption">GST · {money(change.projectedFare.taxPaise)}</Text>
      </View> : null}
      <Text variant="caption" tone="muted">Estimate expires at {dateTime(change.expiresAtMs)}.</Text>
      {change.kind === 'schedule' && !driver ? <>
        <Button appearance="secondary" label="Compare nearby pickup times" disabled={busy} onPress={() => void findTimes()} />
        {times ? <>
          <Text variant="caption" tone="muted">Indicative counts use drivers online now and recorded bookings. Availability is not guaranteed.</Text>
          {times.map((time) => <Button key={time.scheduledForMs} appearance="secondary" size="sm"
            disabled={busy || time.scheduledForMs === change.scheduledForMs}
            label={dateTime(time.scheduledForMs) + ' · ' + (time.indicativeDrivers === null ? 'count unavailable' : time.indicativeDrivers + ' possible drivers')}
            onPress={() => void request({ kind: 'schedule', scheduledForMs: time.scheduledForMs })} />)}
        </> : null}
      </> : null}
      {awaiting && !driver ? <Text variant="caption" tone="muted">Waiting for your driver to approve.</Text> : null}
      {(!awaiting || driver) ? <Button label={awaiting ? 'Approve change' : change.kind === 'schedule' ? 'Confirm reschedule' : 'Send to driver for approval'}
        loading={busy} disabled={busy} onPress={() => void respond('confirm')} /> : null}
      <Button appearance="secondary" label={awaiting && !driver ? 'Withdraw request' : 'Decline change'} disabled={busy}
        onPress={() => void respond('decline')} />
    </> : !driver ? <>
      {canSchedule ? <>
        <Text variant="caption" tone="muted">Reschedule before a driver is assigned. Payment and reward bookings need support.</Text>
        <Button appearance="secondary" label="Change pickup time" disabled={busy} onPress={() => { setNow(Date.now()); setPicker('schedule'); }} />
      </> : null}
      {canDestination ? <Button appearance="secondary" label="Change destination" disabled={busy} onPress={() => setPicker('destination')} /> : null}
      {canExtend ? <Button appearance="secondary" label="Request 1 extra hour" disabled={busy} onPress={() => void request({ kind: 'extension', extraMinutes: 60 })} /> : null}
    </> : null}
    {notice ? <Text variant="caption" accessibilityRole="alert">{notice}</Text> : null}
    {picker === 'schedule' ? <PickupTimeWheelModal initialEpochMs={null}
      onClose={() => setPicker(null)} onConfirm={(slot) => void request({ kind: 'schedule', scheduledForMs: scheduledEpochMs(slot, Date.now()) })} /> : null}
    {picker === 'destination' ? <Sheet open title="Choose new destination" onClose={() => setPicker(null)}
      subtitle="A fresh route and fare estimate will be shown before you confirm.">
      <PlaceSearchPanel title="Destination address" savedPlaces={places.data ?? []} pickedPlaceId={null}
        onPick={(destination) => void request({ kind: 'destination', destination })}
        onOpenSavedPlaces={() => { setPicker(null); router.push('/(customer)/saved-places'); }} />
    </Sheet> : null}
  </Card>;
}
