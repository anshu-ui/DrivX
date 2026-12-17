import { TripChangeCard } from '../../../features/trip/TripChangeCard';
import { SaveTripTemplate } from '../../../features/customer/TripTemplates';
import { TripConditionCard } from '../../../features/trip/TripConditionCard';
import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Button, Card, Divider, Screen, ScreenHeader, StateView, StatusPill, Text, useTheme } from '@drivx/ui';
import { gstComponentsFor, gstTypeForRoute } from '@drivx/domain';
import { CancelTripAction } from '../../../features/customer/CancelTripPanel';
import { DriverCardPanel } from '../../../features/customer/DriverCardPanel';
import { RateDriverPanel } from '../../../features/customer/RateDriverPanel';
import { TripCodePanel } from '../../../features/customer/TripCodePanel';
import { TripMapPanel } from '../../../features/customer/TripMapPanel';
import { TripTrackingShare } from '../../../features/customer/TripTrackingShare';
import { useLiveCustomerFix, useLiveDriverFix, usePublishCustomerLocation } from '../../../features/customer/liveLocation';
import { useBookingDetail } from '../../../features/customer/queries';
import { openTripInvoice } from '../../../features/tripInvoices';
import { PickupWaitCard } from '../../../features/trip/PickupWaitCard';
import {
  addressLine,
  cancellationReasonLabel,
  dateTime,
  money,
  statusLabel,
  statusTone,
} from '../../../features/customer/labels';

/**
 * One trip, read as three documents the rules already allow the customer to
 * see: the booking, its trip summary, and the append-only event log.
 */
export default function TripDetail() {
  const theme = useTheme();
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const { bookingId } = useLocalSearchParams<{ bookingId: string }>();
  const detail = useBookingDetail(bookingId);
  const bookingForLocation = detail.data?.booking;
  const trackable = bookingForLocation?.assignedDriverUid !== null && bookingForLocation?.assignedDriverUid !== undefined &&
    ['assigned', 'driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'].includes(bookingForLocation.status);
  const driverFix = useLiveDriverFix(bookingId, trackable);
  const tripStarted = Boolean(bookingForLocation && ['trip_started', 'in_progress', 'destination_reached'].includes(bookingForLocation.status));
  const customerFix = useLiveCustomerFix(bookingId, tripStarted);
  usePublishCustomerLocation(bookingId, tripStarted);

  if (detail.isPending) {
    return (
      <Screen>
        <StateView kind="loading" />
      </Screen>
    );
  }

  if (detail.isError) {
    return (
      <Screen>
        <StateView
          kind="permission_denied"
          title="This trip isn't available to you"
          message={
            'Firestore answers a booking lookup only for the customer and the driver on that trip. ' +
            (detail.error instanceof Error
              ? detail.error.message
              : 'Firestore denied the request.')
          }
        />
      </Screen>
    );
  }

  if (!detail.data) {
    return (
      <Screen>
        <StateView
          kind="empty"
          title="No such trip"
          message="The booking is gone, or it was deleted with the account."
        />
      </Screen>
    );
  }

  const { booking, summary, events } = detail.data;
  // Whichever number the server has most recently priced: the receipt once the
  // trip is closed, the running bill while the dial is moving, the map quote
  // before the car starts. Never an arithmetic the phone did itself.
  const fare = booking.finalFare ?? booking.runningFare ?? booking.estimate;
  const fareHeading = booking.finalFare
    ? 'Final fare'
    : booking.runningFare
      ? 'Fare so far'
      : 'Fare estimate';
  const gstType = gstTypeForRoute(booking.pickup?.state, booking.destination?.state);
  const fareTaxRate = fare && fare.subtotalPaise > 0 ? fare.taxPaise / fare.subtotalPaise : 0.05;
  const fareGstComponents = fare ? gstComponentsFor(fare.taxPaise, gstType) : null;
  const drivenKm =
    booking.currentOdometerKm !== null && booking.startOdometerKm !== null
      ? booking.currentOdometerKm - booking.startOdometerKm
      : null;

  return (
    <Screen>
      <View style={{ gap: theme.spacing.lg }}>
        <ScreenHeader
          eyebrow={`Booking ${booking.reference}`}
          title="Your trip"
        />

        <Card style={{ gap: theme.spacing.xs }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: theme.spacing.md,
            }}
          >
            <Text variant="caption" tone="faint">
              {dateTime(booking.createdAtMs)}
            </Text>
            <StatusPill label={statusLabel(booking.status)} tone={statusTone(booking.status)} />
          </View>
          {booking.conditionReportOptIn ? <TripConditionCard bookingId={booking.id} status={booking.status} /> : null}
          <Divider size="sm" />
          <View style={{ gap: theme.spacing.xxs }}>
            <Text variant="label" tone="muted">
              Pickup
            </Text>
            <Text variant="body">{addressLine(booking.pickup)}</Text>
            {booking.stops.map((stop, i) => <View key={i}>
              <Text variant="label" tone="muted">Stop {i + 1}{i < booking.stopReachedCount ? ' · Reached' : ''}</Text>
              <Text variant="body">{addressLine(stop)}</Text>
            </View>)}
          </View>
          {booking.serviceTypeId === 'chauffeur_daily' ? (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Daily duty</Text>
              <Text variant="body">Local stops in your own car</Text>
            </View>
          ) : (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Destination</Text>
              <Text variant="body">{addressLine(booking.destination)}</Text>
            </View>
          )}
          {booking.serviceTypeId === 'chauffeur_daily' && booking.customerPreferences?.notes ? (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Stops or instructions</Text>
              <Text variant="body">{booking.customerPreferences.notes}</Text>
            </View>
          ) : null}
          {booking.serviceTypeId !== 'chauffeur_daily' && booking.tripDirection === 'round_trip' ? (
            <Text variant="caption" tone="muted">
              Round trip — the driver comes back with you, so the fare is a package of hours.
            </Text>
          ) : null}
          {booking.plannedEndAtMs && ['trip_started', 'in_progress'].includes(booking.status) ? (
            <Text variant="caption" tone="muted">Approved planned end · {dateTime(booking.plannedEndAtMs)}</Text>
          ) : null}
          {booking.etaMinutes !== null ? (
            <Text variant="caption" tone="muted">
              Driver is {booking.etaDistanceMeters !== null
                ? `about ${(booking.etaDistanceMeters / 1000).toFixed(1)} km away · `
                : ''}around {booking.etaMinutes} min from pickup
            </Text>
          ) : null}
          {booking.status === 'cancelled' ? (
            <View style={{ gap: theme.spacing.xxs }}>
              <Text variant="label" tone="danger">
                Cancelled
                {cancellationReasonLabel(booking.cancellation.reasonCode)
                  ? ` — ${cancellationReasonLabel(booking.cancellation.reasonCode)}`
                  : ''}
              </Text>
              <Text variant="caption" tone="faint">
                {dateTime(booking.cancellation.atMs)} · by {booking.cancellation.by ?? 'DrivX'}
                {booking.cancellation.reasonText ? ` · ${booking.cancellation.reasonText}` : ''}
              </Text>
            </View>
          ) : null}
        </Card>

        {booking.status === 'requested' || booking.status === 'searching_driver' ? (
          <Card tone="inset" style={{ gap: theme.spacing.xs }}>
            <Text variant="bodyStrong" tone="brand">We’re finding your driver</Text>
            <Text variant="caption" tone="muted">
              If no driver has accepted yet, a later pickup time or a nearby main-road pickup can improve availability. This request stays active until you cancel it; check the trip screen for updates.
            </Text>
          </Card>
        ) : null}

        {booking.status === 'completed' ? (
          <Card tone="inset" style={{ gap: theme.spacing.xs }}>
            <Text variant="subheading" tone="brand">Thanks for riding with DrivX</Text>
            <Text variant="caption" tone="muted">Your trip is complete. The final fare and trip record are saved here. Thank you for choosing DrivX.</Text>
            <SaveTripTemplate bookingId={booking.id} />
            <Button
              label={invoiceBusy ? 'Preparing invoice…' : 'Download customer invoice PDF'}
              appearance="secondary"
              loading={invoiceBusy}
              disabled={invoiceBusy}
              onPress={async () => {
                setInvoiceBusy(true);
                setInvoiceError(null);
                try { await openTripInvoice(booking.id, 'customer'); }
                catch (error) { setInvoiceError(error instanceof Error ? error.message : 'Invoice PDF is not available yet.'); }
                finally { setInvoiceBusy(false); }
              }}
            />
            {invoiceError ? <Text variant="caption" tone="danger" accessibilityRole="alert">{invoiceError}</Text> : null}
          </Card>
        ) : null}

        <TripChangeCard bookingId={booking.id} status={booking.status} serviceTypeId={booking.serviceTypeId}
          tripDirection={booking.tripDirection} stopCount={booking.stops.length} pending={booking.pendingTripChange} />

        {booking.assignedDriverUid ? (
          <>
            <TripMapPanel
              pickup={booking.pickup}
              destination={booking.serviceTypeId === 'chauffeur_daily' ? null : booking.destination}
              stops={booking.stops}
              driverFix={driverFix}
              customerFix={customerFix}
              routeMode={['assigned', 'driver_en_route', 'driver_arrived'].includes(booking.status) ? 'pickup' : 'trip'}
              routePolyline={booking.serviceTypeId === 'chauffeur_daily' ? null : driverFix && driverFix.etaTarget === (['assigned', 'driver_en_route', 'driver_arrived'].includes(booking.status) ? 'pickup' : 'destination')
                ? driverFix.routePolyline
                : (['assigned', 'driver_en_route', 'driver_arrived'].includes(booking.status) ? booking.pickupRoutePolyline : booking.routePolyline)}
              title={booking.serviceTypeId === 'chauffeur_daily' ? 'Live driver location' : 'Live driver map'}
            />
            {['assigned', 'driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'].includes(booking.status) ? (
              <Card tone="inset" style={{ gap: theme.spacing.xxs }}>
                <Text variant="bodyStrong" tone="brand">
                  {booking.status === 'assigned'
                    ? 'Your driver has been assigned'
                    : booking.status === 'driver_arrived'
                    ? 'Your driver has arrived at pickup'
                    : ['trip_started', 'in_progress', 'destination_reached'].includes(booking.status)
                      ? 'Your trip is in progress'
                      : 'Your driver is on the way'}
                </Text>
                <Text variant="caption" tone="muted">
                  {driverFix
                    ? `${driverFix.stale ? 'Last location update' : 'Live location updated'} · ${dateTime(driverFix.receivedAtMs)}${driverFix.stale ? ' · waiting for a fresh GPS fix' : ''}`
                    : 'Waiting for the driver’s first live location update.'}
                </Text>
                {booking.status === 'driver_en_route' && (driverFix?.etaMinutes ?? booking.etaMinutes) !== null ? (
                  <Text variant="caption" tone="muted">
                    {(driverFix?.etaDistanceMeters ?? booking.etaDistanceMeters) !== null ? `${((driverFix?.etaDistanceMeters ?? booking.etaDistanceMeters)! / 1000).toFixed(1)} km away · ` : ''}about {driverFix?.etaMinutes ?? booking.etaMinutes} min to pickup
                  </Text>
                ) : null}
                {['trip_started', 'in_progress', 'destination_reached'].includes(booking.status) && driverFix?.etaTarget === 'destination' && driverFix.etaMinutes != null ? (
                  <Text variant="caption" tone="muted">
                    {driverFix.etaDistanceMeters != null ? `${(driverFix.etaDistanceMeters / 1000).toFixed(1)} km to drop · ` : ''}about {driverFix.etaMinutes} min remaining
                  </Text>
                ) : null}
              </Card>
            ) : null}
            {['assigned', 'driver_en_route', 'driver_arrived'].includes(booking.status) ? (
              <PickupWaitCard
                arrivalConfirmedAtMs={booking.arrivalConfirmedAtMs}
                waitingStartedAtMs={booking.waitingStartedAtMs}
                freeMinutes={booking.pickupWaitFreeMinutes}
                ratePaise={booking.pickupWaitRatePaise}
                active={booking.status === 'driver_arrived'}
              />
            ) : null}
          </>
        ) : null}

        {booking.serviceTypeId === 'chauffeur_outstation' ? (
          <Card tone="inset">
            <Text variant="caption" tone="muted">
              Outstation trip: the driver’s meals during the trip are arranged by the customer.
            </Text>
          </Card>
        ) : null}

        {tripStarted ? <TripTrackingShare bookingId={booking.id} /> : null}

        <View style={{ gap: theme.spacing.sm }}>
          {booking.driver ? (
            <DriverCardPanel driver={booking.driver} />
          ) : booking.assignedDriverUid ? (
            <Card tone="inset">
              <Text variant="caption" tone="muted">
                A driver is on this trip. Their name, number and photo appear here the moment
                DrivX publishes them.
              </Text>
            </Card>
          ) : null}

          <CancelTripAction
            bookingId={booking.id}
            status={booking.status}
            hasDriver={booking.assignedDriverUid !== null}
          />
          <TripCodePanel bookingId={booking.id} status={booking.status} />
        </View>

        {fare ? (
          <Card style={{ gap: theme.spacing.sm }}>
            <Text variant="subheading" tone="brand">
              {fareHeading}
            </Text>
            {drivenKm !== null ? (
              <View style={{ gap: theme.spacing.xxs }}>
                <Text variant="fare" tone="brand">
                  {money(fare.totalPaise)}
                </Text>
                <Text variant="caption" tone="muted">
                  {booking.currentOdometerKm} km on the dial, from {booking.startOdometerKm} km at
                  pickup — {drivenKm} km driven
                </Text>
              </View>
            ) : null}
          {booking.serviceTypeId !== 'chauffeur_daily' && booking.estimatedDistanceMeters !== null ? (
            <Text variant="caption" tone="muted">
              Estimated route · {(booking.estimatedDistanceMeters / 1000).toFixed(1)} km
              {booking.estimatedDurationSeconds !== null
                ? ` · ${Math.round(booking.estimatedDurationSeconds / 60)} min`
                : ''}
            </Text>
            ) : null}
            {fare.items.map((item) => (
              <View
                key={item.key}
                style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}
              >
                <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                  <Text variant="caption">{item.label}</Text>
                  {item.detail ? (
                    <Text variant="caption" tone="faint">
                      {item.detail}
                    </Text>
                  ) : null}
                </View>
                <Text variant="caption" tone="muted">
                  {money(item.amountPaise)}
                </Text>
              </View>
            ))}
            <SummaryLine label="Taxable fare subtotal" amountPaise={fare.subtotalPaise} />
            {fareGstComponents && gstType === 'intra_state' ? <>
              <SummaryLine label={`CGST (${(fareTaxRate * 50).toFixed(1)}%)`} amountPaise={fareGstComponents.cgstPaise} />
              <SummaryLine label={`SGST (${(fareTaxRate * 50).toFixed(1)}%)`} amountPaise={fareGstComponents.sgstPaise} />
            </> : fareGstComponents ? <SummaryLine label={`IGST (${(fareTaxRate * 100).toFixed(1)}%)`} amountPaise={fareGstComponents.igstPaise} /> : null}
            <Divider size="sm" />
            <View
              style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', gap: theme.spacing.md }}
            >
              <Text variant="label" tone="muted">
                Total
              </Text>
              <Text variant="fare" tone="brand">
                {money(fare.totalPaise)}
              </Text>
            </View>
            <Text variant="caption" tone="faint">
              {fareHeading} priced {dateTime(fare.generatedAtMs)}
            </Text>
            {booking.status === 'completed' ? (
              <Text variant="caption" tone="muted">
                {booking.paymentStatus === 'cash_collected'
                  ? 'Cash fare recorded as collected by your driver when you shared the trip end code. DrivX did not charge your card or wallet.'
                  : 'Pay the driver directly in cash. DrivX does not collect the trip fare online.'}
              </Text>
            ) : null}
            {booking.finalFare ? null : booking.runningFare ? (
              <Text variant="caption" tone="warning">
                This is what the trip has cost up to now, off the driver&apos;s odometer readings.
                The final bill is set when the trip is closed with your end code.
              </Text>
            ) : (
              <Text variant="caption" tone="warning">
                This is an estimate, not a receipt.
              </Text>
            )}
          </Card>
        ) : (
          <StateView
            kind="empty"
            title="No fare on this booking"
            message="No fare has been calculated for this trip yet."
          />
        )}

        {summary ? (
          <Card style={{ gap: theme.spacing.xs }}>
            <Text variant="subheading" tone="brand">
              Trip record
            </Text>
            <Text variant="caption" tone="muted">
              {summary.actualDistanceMeters === null
                ? 'Distance not read from the dial'
                : `${(summary.actualDistanceMeters / 1000).toFixed(1)} km driven`}{' '}
              · Duration {summary.durationSeconds !== null ? `${Math.round(summary.durationSeconds / 60)} min` : 'not finished'}
              {summary.waitingMinutes !== null ? ` · Pickup wait ${summary.waitingMinutes} min` : ''}
            </Text>
            {summary.startOdometerKm !== null && summary.endOdometerKm !== null ? (
              <Text variant="caption" tone="muted">
                Dial {summary.startOdometerKm} km at pickup to {summary.endOdometerKm} km at the drop
                {summary.quotedDistanceMeters !== null
                  ? `, against the ${(summary.quotedDistanceMeters / 1000).toFixed(1)} km the trip was priced on`
                  : ''}
                .
              </Text>
            ) : null}
            <Text variant="caption" tone="faint">
              Started {dateTime(summary.startedAtMs)} · completed {dateTime(summary.completedAtMs)}
            </Text>
          </Card>
        ) : null}

        {booking.status === 'completed' ? (
          <RateDriverPanel
            bookingId={booking.id}
            driverName={booking.driver?.fullName ?? null}
            customerRating={booking.customerRating}
          />
        ) : null}

        <Card style={{ gap: theme.spacing.sm }}>
          <Text variant="subheading" tone="brand">
            What happened
          </Text>
          {events.length === 0 ? (
            <Text variant="caption" tone="muted">
              No events recorded yet.
            </Text>
          ) : (
            events.map((event) => (
              <View key={event.id} style={{ gap: theme.spacing.xxs }}>
                <Text variant="caption">{event.type.replace(/_/g, ' ')}</Text>
                <Text variant="caption" tone="faint">
                  {dateTime(event.atMs)}
                  {event.fromStatus && event.toStatus
                    ? ` · ${event.fromStatus} → ${event.toStatus}`
                    : ''}
                </Text>
              </View>
            ))
          )}
          <Text variant="caption" tone="faint">
            DrivX records these as the trip happens. Neither app can change them.
          </Text>
        </Card>
      </View>
    </Screen>
  );
}

/**
 * A fare line the breakdown carries outside `items` — the subtotal and the tax.
 * They are rendered because `totalPaise` is `subtotal + tax` while the listed
 * items sum only to the subtotal: without these two rows the receipt on screen
 * does not add up, which is the one thing a fare breakdown exists to avoid.
 */
function SummaryLine({ label, amountPaise }: { label: string; amountPaise: number }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}>
      <Text variant="caption" tone="muted">
        {label}
      </Text>
      <Text variant="caption" tone="muted">
        {money(amountPaise)}
      </Text>
    </View>
  );
}
