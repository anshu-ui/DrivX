import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';
import { router } from 'expo-router';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import {
  Button,
  Card,
  Field,
  Screen,
  ScreenHeader,
  StateView,
  StatusPill,
  Text,
  useTheme,
} from '@drivx/ui';
import type { FareBreakdown } from '@drivx/domain';
import {
  useDriverTrip,
  useConfirmArrival,
  useEndTrip,
  useStartTrip,
  useStartTripApproach,
  type DriverTripView,
} from '../../features/driver/trip-control';
import { addressLine, dateTime, money, statusLabel, statusTone } from '../../features/customer/labels';
import { BrandMark } from '../../components/BrandMark';
import { TripMapPanel } from '../../features/customer/TripMapPanel';
import { TripTrackingShare } from '../../features/customer/TripTrackingShare';
import { useLiveCustomerFix, useLiveDriverFix } from '../../features/customer/liveLocation';
import { useDriverLocationControl } from '../../features/driver/DriverLocationProvider';
import { TripChangeCard } from '../../features/trip/TripChangeCard';
import { TripConditionCard } from '../../features/trip/TripConditionCard';
import { PickupWaitCard } from '../../features/trip/PickupWaitCard';

/**
 * The trip the driver is carrying, in the order it actually happens: take the
 * customer's start code and the dial at pickup, then take the end code and the
 * dial at drop-off. The bill is priced from those two readings.
 *
 * Nothing on this screen computes money. The rupees shown while the trip runs are
 * the breakdown the server wrote on the booking, the same one the customer's app
 * renders, so the two cannot disagree at the end of the trip. The readings are
 * typed, and the server is the one that decides whether a reading is possible.
 */
export default function DriverTrip() {
  const theme = useTheme();
  const trip = useDriverTrip();
  const [completedReceipt, setCompletedReceipt] = useState<{
    reference: string;
    fare: FareBreakdown;
    remittancePaise: number | null;
  } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const location = useDriverLocationControl();
  const driverFix = useLiveDriverFix(trip.data?.id, Boolean(trip.data));
  const customerFix = useLiveCustomerFix(trip.data?.id, Boolean(trip.data?.startOdometerKm !== null && trip.data?.startOdometerKm !== undefined));

  if (completedReceipt) {
    return <Screen><Card style={{ gap: theme.spacing.md }}>
      <Text variant="overline" tone="success">TRIP COMPLETE · {completedReceipt.reference}</Text>
      <Text variant="subheading">Collect this from the customer</Text>
      <Text variant="fare" tone="brand">{money(completedReceipt.fare.totalPaise)}</Text>
      <Text variant="caption" tone="muted">Final fare · GST included</Text>
      <FareLines fare={completedReceipt.fare} />
      {completedReceipt.remittancePaise !== null ? <Text variant="caption" tone="muted">
        Your commission and applicable tax for this trip: {money(completedReceipt.remittancePaise)}. It is added to today’s end-of-day settlement.
      </Text> : null}
      <Text variant="caption" tone="muted">Keep this fare screen open until you have collected the amount and checked the breakdown. DrivX attempts email delivery to both accounts when an email is on file. WhatsApp delivery follows each account’s trip-update consent and Meta delivery status.</Text>
      <Button label="Done · open Trips" onPress={() => router.replace('/(driver)/trips')} appearance="primary" fullWidth />
    </Card></Screen>;
  }

  if (trip.isPending) {
    return (
      <Screen>
        <StateView kind="loading" />
      </Screen>
    );
  }

  if (trip.isError && trip.data && now - trip.dataUpdatedAt < 15 * 60_000) {
    const last = trip.data;
    return <Screen><Card style={{ gap: theme.spacing.sm }}>
      <Text variant="subheading" tone="brand">Connection interrupted</Text>
      <Text variant="caption" tone="muted">Last confirmed {dateTime(trip.dataUpdatedAt)} · Read-only view</Text>
      <Text variant="bodyStrong">{last.reference} · {statusLabel(last.status)}</Text>
      <Text variant="body">Pickup · {addressLine(last.pickup)}</Text>
      <Text variant="body">Drop · {addressLine(last.destination)}</Text>
      <Text variant="caption" tone="muted">Reconnect to refresh the trip before accepting changes or submitting readings.</Text>
      <Button label="Retry connection" loading={trip.isFetching} onPress={() => void trip.refetch()} />
    </Card></Screen>;
  }

  if (trip.isError) {
    return (
      <Screen>
        <StateView
          kind="permission_denied"
          title="Your trip could not be read"
          message={
            'A driver may read only the booking assigned to them. ' +
            (trip.error instanceof Error ? trip.error.message : 'Firestore denied the request.')
          }
        />
      </Screen>
    );
  }

  const view = trip.data;

  if (!view) {
    return (
      <Screen>
        <ScreenHeader eyebrow="Duty" title="No trip on your account" />
        <StateView
          kind="empty"
          title="Nothing to drive right now"
          message="When a booking is handed to you it opens here with the code to enter and the dial to read."
          alternateLabel="Back to Duty"
          onAlternate={() => router.replace('/(driver)')}
        />
      </Screen>
    );
  }

  const started = view.startOdometerKm !== null;
  const pickupStage = ['assigned', 'driver_en_route', 'driver_arrived'].includes(view.status);
  const liveRoute = driverFix?.etaTarget === (pickupStage ? 'pickup' : 'destination')
    ? driverFix.routePolyline
    : null;
  const routePolyline = view.serviceTypeId === 'chauffeur_daily' && !pickupStage
    ? null
    : liveRoute ?? (pickupStage ? view.pickupRoutePolyline : view.routePolyline);

  return (
    <Screen keepNativeViewsMounted>
      <View style={{ gap: theme.spacing.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md }}>
          <BrandMark />
          <View style={{ flex: 1, minWidth: 0 }}>
            <ScreenHeader eyebrow={`Booking ${view.reference}`} title="Your trip" />
          </View>
          <StatusPill label={statusLabel(view.status)} tone={statusTone(view.status)} />
        </View>

        <Card tone="flat" style={{ gap: theme.spacing.xs }}>
          <View style={{ gap: theme.spacing.xxs }}>
            <Text variant="label" tone="muted">
              Pickup
            </Text>
            <Text variant="body">{addressLine(view.pickup)}</Text>
          </View>
          {view.stops.map((stop, i) => <View key={i} style={{ gap: theme.spacing.xxs }}>
            <Text variant="label" tone="muted">Stop {i + 1}{i < view.stopReachedCount ? ' · Reached' : ''}</Text>
            <Text variant="body">{addressLine(stop)}</Text>
          </View>)}
          {view.serviceTypeId === 'chauffeur_daily' ? (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Daily duty</Text>
              <Text variant="body">Local stops in the customer’s car</Text>
            </View>
          ) : (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Drop</Text>
              <Text variant="body">{addressLine(view.destination)}</Text>
            </View>
          )}
          {view.plannedEndAtMs && ['trip_started', 'in_progress'].includes(view.status) ? (
            <Text variant="caption" tone="muted">Approved planned end · {dateTime(view.plannedEndAtMs)}</Text>
          ) : null}
          {view.scheduledForMs ? (
            <Text variant="caption" tone="faint">
              Booked for {dateTime(view.scheduledForMs)}
            </Text>
          ) : null}
          {view.serviceTypeId === 'chauffeur_daily' ? (
            <Text variant="caption" tone="muted">
              Full-day local duty in the customer’s car. The customer can give you stops and instructions in this booking.
            </Text>
          ) : view.tripDirection === 'round_trip' ? (
            <Text variant="caption" tone="muted">
              Round trip — you come back with the customer, so the fare is the package of hours.
            </Text>
          ) : null}
          {view.serviceTypeId === 'chauffeur_outstation' ? (
            <Text variant="caption" tone="muted">
              Outstation trip: the customer arranges your meals during the trip.
            </Text>
          ) : null}
          {view.customerInstructions ? (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Customer’s stops or instructions</Text>
              <Text variant="body">{view.customerInstructions}</Text>
            </View>
          ) : null}
        </Card>

        <TripMapPanel
          pickup={view.pickup}
          destination={view.serviceTypeId === 'chauffeur_daily' ? null : view.destination}
          stops={view.stops}
          driverFix={driverFix}
          customerFix={customerFix}
          routeMode={pickupStage ? 'pickup' : 'trip'}
          routePolyline={routePolyline}
          driverTitle="Your live location"
          title={view.serviceTypeId === 'chauffeur_daily' ? 'Daily duty pickup' : 'Pickup and drop-off'}
        />

        <TripChangeCard bookingId={view.id} status={view.status} serviceTypeId={view.serviceTypeId}
          tripDirection={view.tripDirection} stopCount={view.stops.length} pending={view.pendingTripChange} driver />

        {!started && view.estimate ? (
          <Card tone="inset" style={{ gap: theme.spacing.sm }}>
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="overline" tone="brand">CUSTOMER QUOTE</Text>
              <Text variant="fare" tone="brand">{money(view.estimate.totalPaise)}</Text>
              {view.serviceTypeId !== 'chauffeur_daily' && view.estimatedDistanceMeters !== null ? (
                <Text variant="caption" tone="muted">
                  Estimated route · {(view.estimatedDistanceMeters / 1000).toFixed(1)} km
                  {view.estimatedDurationSeconds !== null
                    ? ` · ${Math.round(view.estimatedDurationSeconds / 60)} min`
                    : ''}
                </Text>
              ) : null}
            </View>
            <FareLines fare={view.estimate} />
            <Text variant="caption" tone="warning">
              Estimate only. The final fare is priced from your opening and closing odometer readings.
            </Text>
          </Card>
        ) : null}

        <Card style={{ gap: theme.spacing.sm }}>
          <Text variant="overline" tone="brand">Customer contact</Text>
          <Text variant="subheading">{view.customerContact?.fullName ?? 'DrivX customer'}</Text>
          {view.customerContact?.phoneE164 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.md }}>
              <Text variant="bodyStrong">{view.customerContact.phoneE164}</Text>
              <Button
                label="Call customer"
                appearance="secondary"
                size="sm"
                onPress={() => void Linking.openURL(`tel:${view.customerContact!.phoneE164}`)}
              />
            </View>
          ) : (
            <Text variant="caption" tone="warning">Customer phone number is unavailable. Contact DrivX support.</Text>
          )}
        </Card>

        {location.status !== 'sharing' ? <Card tone="inset" style={{ gap: theme.spacing.xs }}>
          <Text variant="bodyStrong" tone="brand">Live location</Text>
          <Text variant="caption" tone="muted">
            {location.status === 'starting' ? 'Starting GPS and connecting to the trip…'
              : location.status === 'permission_required' ? 'Allow location access in your device settings to share your position.'
              : location.status === 'weak_signal' ? 'GPS accuracy is low. Move to an open area and try again.'
              : location.status === 'foreground_only' ? 'Location is sharing while DrivX is open. Enable background location in settings to keep sharing when you switch apps.'
              : location.status === 'error' ? 'Location could not be shared. Check GPS and your internet connection, then retry.'
              : 'Location sharing has not started yet.'}
          </Text>
          {location.status === 'foreground_only' ? <Button label="Enable background location" appearance="secondary" onPress={() => void location.enableBackground().catch(location.retry)} /> : null}
          {location.status === 'permission_required' || location.status === 'foreground_only'
            ? <Button label="Open location settings" appearance="ghost" onPress={() => void Linking.openSettings().catch(location.retry)} />
            : location.status !== 'starting' ? <Button label="Retry location" appearance="secondary" onPress={location.retry} /> : null}
        </Card> : null}
        {driverFix ? <Card tone="inset" style={{ gap: theme.spacing.xxs }}>
          <Text variant="bodyStrong" tone="brand">Your location is sharing for this trip</Text>
          <Text variant="caption" tone="muted">{driverFix.stale ? 'GPS update is delayed' : 'Live location updated'} · {dateTime(driverFix.receivedAtMs)}</Text>
          {driverFix.etaMinutes != null && driverFix.etaTarget ? <Text variant="caption" tone="muted">
            {driverFix.etaDistanceMeters != null ? `${(driverFix.etaDistanceMeters / 1000).toFixed(1)} km · ` : ''}{driverFix.etaMinutes} min to {driverFix.etaTarget === 'pickup' ? 'pickup' : 'drop'}
          </Text> : null}
        </Card> : null}

        {started && ['trip_started', 'in_progress'].includes(view.status) && view.stopReachedCount < view.stops.length
          ? <NextStopCard trip={view} /> : null}

        {started ? <TripTrackingShare bookingId={view.id} /> : null}

        {!started ? <PickupWaitCard
          arrivalConfirmedAtMs={view.arrivalConfirmedAtMs}
          waitingStartedAtMs={view.waitingStartedAtMs}
          freeMinutes={view.pickupWaitFreeMinutes}
          ratePaise={view.pickupWaitRatePaise}
          active={view.status === 'driver_arrived'}
        /> : null}

        {view.conditionReportOptIn ? <TripConditionCard bookingId={view.id} driver status={view.status} /> : null}
        {!started ? <StartForm trip={view} /> : null}

        {started ? <CloseForm trip={view} onCompleted={(result) => setCompletedReceipt({ reference: view.reference, ...result })} /> : null}

        <Card tone="inset">
          <Text variant="caption" tone="faint">
            DrivX prices this trip from the two readings you report, on the rate card the booking was
            quoted against. Your app cannot change a fare, a status or a code.
          </Text>
        </Card>
      </View>
    </Screen>
  );
}

/** The next optional waypoint, recorded by the server in itinerary order. */
function NextStopCard({ trip }: { trip: DriverTripView }) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const stop = trip.stops[trip.stopReachedCount];
  if (!stop) return null;
  const markReached = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await callFunction(firebase(), 'markTripStopReached', { bookingId: trip.id, index: trip.stopReachedCount });
      setNotice('Stop recorded. Your itinerary will update shortly.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not record this stop. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const navigate = () => {
    const destination = encodeURIComponent(String(stop.location.lat) + ',' + String(stop.location.lng));
    void Linking.openURL('https://www.google.com/maps/dir/?api=1&destination=' + destination + '&travelmode=driving')
      .catch(() => setNotice('Could not open Maps. Check that a maps app is available.'));
  };
  return (
    <Card style={{ gap: theme.spacing.sm }}>
      <Text variant="overline" tone="brand">NEXT STOP · {trip.stopReachedCount + 1} OF {trip.stops.length}</Text>
      <Text variant="subheading">{addressLine(stop)}</Text>
      <Button label="Navigate to stop" appearance="secondary" fullWidth onPress={navigate} />
      <Button label="Mark stop reached" appearance="primary" fullWidth loading={busy} onPress={() => void markReached()} />
      {notice ? <Text variant="caption" tone="muted">{notice}</Text> : null}
    </Card>
  );
}

/** The code the customer read out, and the dial standing at pickup. */
function StartForm({ trip }: { trip: DriverTripView }) {
  const theme = useTheme();
  const start = useStartTrip();
  const approach = useStartTripApproach();
  const arrival = useConfirmArrival();
  const [code, setCode] = useState('');
  const [km, setKm] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [backupConfirm, setBackupConfirm] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  async function requestBackup() {
    setBackupBusy(true); setNotice(null);
    try {
      await callFunction(firebase(), 'releaseTripForBackup', { bookingId: trip.id, reason: 'Driver cannot reach pickup' });
      router.replace('/(driver)');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not confirm backup. Refresh your trips.');
    } finally { setBackupBusy(false); }
  }
  const pickupLocation = trip.pickup?.location ?? null;

  const submit = () => {
    const reading = Number(km);
    if (!/^\d{4,6}$/.test(code)) {
      setNotice('Enter the digits the customer is reading you.');
      return;
    }
    if (!/^\d+$/.test(km) || !Number.isInteger(reading)) {
      setNotice('Enter the odometer reading in whole kilometres.');
      return;
    }
    setNotice(null);
    void start.mutateAsync({ bookingId: trip.id, code, odometerKm: reading }).then((outcome) => {
      if (!outcome.ok) setNotice(outcome.message);
      else setNotice(`Trip started at ${outcome.result.startOdometerKm} km. The meter is running.`);
    });
  };

  return (
    <Card style={{ gap: theme.spacing.sm }}>
      {trip.status === 'assigned' || trip.status === 'driver_en_route' ? (
        <>
          <Text variant="subheading" tone="brand">On the way to pickup</Text>
          <Text variant="caption" tone="muted">Let the customer know when you start toward pickup. At the pickup point, tap “I’m here”; the server records your arrival and starts their wait timer. The trip itself starts only after their OTP.</Text>
          {trip.status === 'driver_en_route' && trip.pickupEtaMinutes !== null ? (
            <Text variant="bodyStrong" tone="brand">
              Pickup ETA · {trip.pickupDistanceMeters !== null ? `${(trip.pickupDistanceMeters / 1000).toFixed(1)} km · ` : ''}{trip.pickupEtaMinutes} min
            </Text>
          ) : null}
          {pickupLocation ? (
            <Button
              label="Navigate to pickup"
              appearance="secondary"
              fullWidth
              onPress={() => {
                const { lat, lng } = pickupLocation;
                const destination = `${lat},${lng}`;
                const url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving`;
                void Linking.openURL(url).catch(() => setNotice('Could not open Maps. Check that a maps app is available.'));
              }}
            />
          ) : null}
          <Button
            label={trip.status === 'driver_en_route' ? 'On the way · customer notified' : 'I’m on my way'}
            disabled={trip.status === 'driver_en_route'}
            loading={approach.isPending}
            appearance="secondary"
            fullWidth
            onPress={() => void approach.mutateAsync(trip.id).then((outcome) => {
              if (!outcome.ok) setNotice(outcome.message);
              else setNotice('Customer notified: you’re on the way to pickup.');
            })}
          />
          {backupConfirm ? <View style={{ gap: theme.spacing.xs }}>
            <Text variant="caption" tone="muted">This returns the trip to dispatch and takes you offline.</Text>
            <Button label="Confirm return to dispatch" loading={backupBusy} onPress={() => void requestBackup()} />
            <Button label="Keep trip" appearance="secondary" onPress={() => setBackupConfirm(false)} />
          </View> : <Button label="Cannot reach pickup" appearance="secondary" onPress={() => setBackupConfirm(true)} />}
          <Button
            label="I’m here at pickup"
            loading={arrival.isPending}
            appearance="primary"
            fullWidth
            onPress={() => void arrival.mutateAsync(trip.id).then((outcome) => {
              if (!outcome.ok) setNotice(outcome.message);
              else setNotice('Arrival confirmed. The customer has been notified and their wait timer is live.');
            })}
          />
        </>
      ) : null}
      {trip.status === 'driver_arrived' ? <>
        <Text variant="subheading" tone="brand">Start the trip</Text>
        <Text variant="caption" tone="muted">
          Ask the customer for the start code after you are together at pickup. The waiting amount is added to the fare when the code is used.
        </Text>
        <Field
          label="Customer's start code"
          value={code}
          onChangeText={(next) => setCode(next.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          autoComplete="off"
          inputMode="numeric"
          maxLength={6}
        />
        <Field
          label="Odometer at pickup (km)"
          value={km}
          onChangeText={(next) => setKm(next.replace(/[^\d]/g, '').slice(0, 7))}
          keyboardType="number-pad"
          inputMode="numeric"
          helper="Read it off the car now. The whole trip is metered from this number."
        />
      </> : <Text variant="caption" tone="muted">Trip start code unlocks after you confirm arrival at pickup.</Text>}
      {notice ? (
        <Text variant="caption" tone={start.isPending || approach.isPending || arrival.isPending ? 'muted' : notice.includes('notified') || notice.startsWith('Arrival confirmed') ? 'success' : 'danger'}>
          {notice}
        </Text>
      ) : null}
      <Button
        label="Start the trip"
        onPress={submit}
        loading={start.isPending}
        disabled={trip.status !== 'driver_arrived'}
        appearance="primary"
        fullWidth
      />
    </Card>
  );
}

/** The end code, the closing reading, and the bill that follows. */
function CloseForm({ trip, onCompleted }: {
  trip: DriverTripView;
  onCompleted: (result: { fare: FareBreakdown; remittancePaise: number | null }) => void;
}) {
  const theme = useTheme();
  const close = useEndTrip();
  const [code, setCode] = useState('');
  const [km, setKm] = useState('');
  const [outcome, setOutcome] = useState<string | null>(null);

  const submit = () => {
    const reading = Number(km);
    if (!/^\d{4,6}$/.test(code)) {
      setOutcome('Enter the end code the customer is reading you.');
      return;
    }
    if (!/^\d+$/.test(km) || !Number.isInteger(reading)) {
      setOutcome('Enter the closing odometer reading in whole kilometres.');
      return;
    }
    setOutcome(null);
    void close.mutateAsync({ bookingId: trip.id, code, odometerKm: reading }).then((result) => {
      if (!result.ok) {
        setOutcome(result.message);
        return;
      }
      setKm('');
      setCode('');
      onCompleted({
        fare: result.result.finalFare,
        remittancePaise: result.result.remittancePaise,
      });
    });
  };

  return (
    <Card style={{ gap: theme.spacing.sm }}>
      <Text variant="subheading" tone="brand">
        Close the trip
      </Text>
      <Text variant="caption" tone="muted">
        Ask the customer for the end code and read the closing odometer. DrivX will show the final
        amount and GST breakdown; collect the amount shown before leaving the trip screen.
      </Text>
      <Field
        label="Customer's end code"
        value={code}
        onChangeText={(next) => setCode(next.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={6}
      />
      <Field
        label="Odometer at the drop (km)"
        value={km}
        onChangeText={(next) => setKm(next.replace(/[^\d]/g, '').slice(0, 7))}
        keyboardType="number-pad"
        inputMode="numeric"
        helper={`Opened at ${trip.startOdometerKm} km. The final fare uses this and the drop-off reading.`}
      />
      {typeof outcome === 'string' ? (
        <Text variant="caption" tone="danger">
          {outcome}
        </Text>
      ) : null}
      <Button
        label="Close the trip and bill it"
        onPress={submit}
        loading={close.isPending}
        appearance="primary"
        fullWidth
      />
    </Card>
  );
}

/** The server's own lines, item by item, exactly as the breakdown carries them. */
function FareLines({ fare, onBrand = false }: { fare: FareBreakdown; onBrand?: boolean }) {
  const theme = useTheme();
  const tone = onBrand ? 'onBrand' : 'muted';
  return (
    <View style={{ gap: theme.spacing.xxs }}>
      {fare.items.map((item) => (
        <View key={item.key} style={{ gap: 2 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}>
            <Text variant="caption" tone={tone}>{item.label}</Text>
            <Text variant="caption" tone={tone}>{money(item.amountPaise)}</Text>
          </View>
          {item.detail ? (
            <Text variant="caption" tone={onBrand ? 'onBrand' : 'faint'}>{item.detail}</Text>
          ) : null}
        </View>
      ))}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}>
        <Text variant="caption" tone={tone}>
          Subtotal
        </Text>
        <Text variant="caption" tone={tone}>
          {money(fare.subtotalPaise)}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}>
        <Text variant="caption" tone={tone}>
          tax
        </Text>
        <Text variant="caption" tone={tone}>
          {money(fare.taxPaise)}
        </Text>
      </View>
    </View>
  );
}
