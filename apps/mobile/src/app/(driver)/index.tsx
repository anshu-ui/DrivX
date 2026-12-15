import { useEffect, useState } from 'react';
import { Animated, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { Button, Card, Screen, ScreenHeader, StateView, StatusPill, Text, useTheme } from '@drivx/ui';
import { DUTY_TERMS, formatINR } from '@drivx/domain';
import { useSession } from '../../features/auth/AuthProvider';
import {
  ACCESS_COPY,
  describeOutstandingFee,
  useDriverAccess,
  useDriverDues,
  useDriverProfile,
} from '../../features/driver/profile';
import { useDriverTrip } from '../../features/driver/trip-control';
import { useDrivenTrips } from '../../features/driver/trips';
import { useDriverDocuments } from '../../features/driver/documents';
import { money, statusLabel } from '../../features/customer/labels';
import { payDriverDue } from '../../features/driver/payments';
import { RequireApproval } from '../../components/RequireApproval';
import { BrandMark } from '../../components/BrandMark';
import { MobileWelcomeHero } from '../../components/MobileWelcomeHero';
import { SurfaceSwitch } from '../../components/SurfaceSwitch';
import {
  driverDispatchError,
  useAcceptDutyTerms,
  useDriverOffers,
  usePublishDriverLocation,
  useRespondToDriverOffer,
  useSetDriverAvailability,
} from '../../features/driver/dispatch';

/**
 * Driver duty screen: current agreement, location-backed availability, live
 * offers, active trip and money hold all meet here.
 *
 * The money hold is named here too, because this is the screen a driver opens
 * expecting work: an unpaid row means `respondToAssignment` and going online are
 * refused server-side, and a silent refusal is indistinguishable from a quiet
 * market.
 */
export default function DriverHome() {
  const theme = useTheme();
  const [entrance] = useState(() => new Animated.Value(0));
  const [livePulse] = useState(() => new Animated.Value(0.45));
  const { user } = useSession();
  const access = useDriverAccess();
  const { profile } = useDriverProfile();
  const dues = useDriverDues();
  const documents = useDriverDocuments();
  const trips = useDrivenTrips();
  const trip = useDriverTrip();
  const offers = useDriverOffers();
  const acceptTerms = useAcceptDutyTerms();
  const availabilityMutation = useSetDriverAvailability();
  const respond = useRespondToDriverOffer();
  const status = ACCESS_COPY[access.status] ?? ACCESS_COPY.unknown!;
  const [paying, setPaying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  useEffect(() => {
    Animated.timing(entrance, { toValue: 1, duration: 320, useNativeDriver: true }).start();
  }, [entrance]);
  const dutyTermsAccepted = profile?.dutyTermsVersion === DUTY_TERMS.version;
  const online = profile?.availabilityState === 'online';
  useEffect(() => {
    if (!online) {
      livePulse.setValue(0.45);
      return;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(livePulse, { toValue: 1, duration: 850, useNativeDriver: true }),
      Animated.timing(livePulse, { toValue: 0.45, duration: 850, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [livePulse, online]);
  usePublishDriverLocation(online, trip.data?.id ?? null);
  const oldestUnpaid = dues.rows.find((row) => row.status === 'unpaid') ?? null;

  const rows = trips.data ?? [];
  const priced = rows.filter((row) => row.split !== null);
  const keptPaise = priced.reduce((sum, row) => sum + row.split!.netPaise, 0);
  const unpriced = rows.length - priced.length;

  // New and pending drivers must see application steps on the first screen.
  // Hiding this card below unusable duty controls made document upload look
  // absent unless someone scrolled through the rest of the dashboard.
  if (!access.loading && access.status !== 'approved') {
    return (
      <Screen>
        <View style={{ gap: theme.spacing.lg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md }}>
            <BrandMark />
            <View style={{ flex: 1, minWidth: 0 }}>
              <ScreenHeader title="Driver application" />
            </View>
          </View>
          <MobileWelcomeHero
            name={profile?.fullName}
            fallback="Captain"
            role="driver"
          />
          <Card style={{ gap: theme.spacing.sm }}>
            <Text variant="heading" tone="brand">Finish your driver setup</Text>
            <Text variant="caption" tone="muted">
              Add your photo, ID and driving licence, pay the one-time onboarding fee, then the Admin team reviews your application. Your driver ID and bookings activate after approval.
            </Text>
          </Card>
          <RequireApproval>
            <StateView kind="unavailable" title="Application not ready" message="Refresh this screen after your account is approved." />
          </RequireApproval>
          <Button
            label="Open document checklist"
            onPress={() => router.push('/(driver)/documents')}
            fullWidth
          />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <Animated.View style={{ gap: theme.spacing.md, opacity: entrance, transform: [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md }}>
          <BrandMark />
          <View style={{ flex: 1, minWidth: 0 }}>
            <ScreenHeader title="Duty" />
          </View>
        </View>

        <MobileWelcomeHero
          name={profile?.fullName}
          fallback="Captain"
          role="driver"
        />

        <Card style={{ gap: theme.spacing.sm }}>
          <View style={{ gap: theme.spacing.xxs }}>
            <Text variant="subheading" tone="brand">Today’s workday</Text>
            <Text variant="caption" tone="muted">A quick check before you take your next booking.</Text>
          </View>
          {[
            { label: 'Account', value: status.label, tone: status.tone === 'success' ? 'success' : status.tone === 'danger' ? 'danger' : 'warning' },
            { label: 'Documents', value: documents.isPending ? 'Checking…' : `${documents.data?.filter((row) => row.hasFile).length ?? 0}/${documents.data?.length ?? 3} uploaded`, tone: documents.isError ? 'danger' : 'neutral' },
            { label: 'Dues', value: dues.loading || dues.unreadable ? 'Checking balance…' : dues.outstandingPaise > 0 ? `${formatINR(dues.outstandingPaise)} to clear` : 'All clear', tone: dues.unreadable ? 'danger' : dues.outstandingPaise > 0 ? 'warning' : 'success' },
            { label: 'Duty', value: online ? 'Online · ready for offers' : 'Offline · turn on when ready', tone: online ? 'success' : 'neutral' },
            { label: 'Next trip', value: trip.data ? `${trip.data.reference}${trip.data.scheduledForMs ? ` · ${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' }).format(trip.data.scheduledForMs)}` : ''}` : (offers.data?.length ?? 0) > 0 ? `${offers.data!.length} new offer${offers.data!.length === 1 ? '' : 's'} to review` : 'No trip assigned yet', tone: 'neutral' },
          ].map((item) => (
            <View key={item.label} style={{ minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.md, borderTopWidth: theme.borderWidth.hairline, borderTopColor: theme.colors.border, paddingTop: theme.spacing.xs }}>
              <Text variant="caption" tone="muted">{item.label}</Text>
              <Text variant="caption" tone="default" style={{ flex: 1, textAlign: 'right' }}>{item.value}</Text>
            </View>
          ))}
          {trip.data?.scheduledForMs && trip.data.status === 'assigned' ? <Text variant="caption" tone="warning">Pickup reminder will arrive about 30 minutes before your scheduled trip.</Text> : null}
        </Card>

        <Card style={{ gap: theme.spacing.md }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: theme.spacing.md }}>
            <View style={{ flex: 1, gap: theme.spacing.xxs }}>
              <Text variant="overline" tone="primary">DRIVX CAPTAIN · DASHBOARD</Text>
              <Text variant="heading" tone="brand" numberOfLines={1}>{profile?.fullName ?? status.label}</Text>
              <Text variant="caption" tone="muted">{profile?.driverId ? `Driver ID ${profile.driverId}` : user?.phoneNumber ?? 'Phone number unavailable'}</Text>
            </View>
            <StatusPill label={status.label} tone={status.tone} />
          </View>
          <View style={{ flexDirection: 'row', gap: theme.spacing.xs }}>
            <View style={{ flex: 1, minWidth: 0, minHeight: 106, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, padding: theme.spacing.sm, gap: 4 }}>
              <View style={{ width: 26, height: 26, borderRadius: 9, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="star" size={14} color={theme.colors.onPrimary} />
              </View>
              <Text variant="caption" tone="muted" numberOfLines={1} adjustsFontSizeToFit>Rating</Text>
              <Text variant="subheading" tone="brand">{profile?.ratingCount ? `${profile.ratingAverage.toFixed(2)} ★` : '—'}</Text>
              <Text variant="caption" tone="faint" numberOfLines={1} adjustsFontSizeToFit>{profile?.ratingCount ? `${profile.ratingCount} reviews` : 'No reviews yet'}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, minHeight: 106, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, padding: theme.spacing.sm, gap: 4 }}>
              <View style={{ width: 26, height: 26, borderRadius: 9, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="car-sport-outline" size={14} color={theme.colors.onPrimary} />
              </View>
              <Text variant="caption" tone="muted" numberOfLines={1} adjustsFontSizeToFit>Completed trips</Text>
              <Text variant="subheading" tone="brand">{profile?.lifetimeTrips ?? 0}</Text>
              <Text variant="caption" tone="faint" numberOfLines={1} adjustsFontSizeToFit>Since joining DrivX</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, minHeight: 106, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, padding: theme.spacing.sm, gap: 4 }}>
              <View style={{ width: 26, height: 26, borderRadius: 9, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="wallet-outline" size={14} color={theme.colors.onPrimary} />
              </View>
              <Text variant="caption" tone="muted" numberOfLines={1} adjustsFontSizeToFit>Commission rate</Text>
              <Text variant="subheading" tone="brand">{priced[0] ? `${Math.round(priced[0].split!.rate * 100)}%` : '—'}</Text>
              <Text variant="caption" tone="faint" numberOfLines={1} adjustsFontSizeToFit>{priced.length ? 'Latest completed trip' : 'Shown after first trip'}</Text>
            </View>
          </View>
        </Card>

        <Card style={{ gap: theme.spacing.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.md }}>
            <View style={{ flex: 1, gap: theme.spacing.xxs }}>
              <Text variant="subheading" tone="default">Your duty status</Text>
              <Text variant="caption" tone="muted">Go online when you’re ready to receive a trip offer.</Text>
            </View>
            <StatusPill
              label={profile?.availabilityState?.replace(/_/g, ' ') ?? 'offline'}
              tone={online ? 'success' : profile?.availabilityState === 'on_assignment' ? 'info' : 'neutral'}
            />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs, borderRadius: theme.radius.md, backgroundColor: online ? theme.colors.primarySoft : theme.colors.surfaceMuted, paddingHorizontal: theme.spacing.sm, paddingVertical: theme.spacing.xs }}>
            <Animated.View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: online ? theme.colors.onPrimary : '#94A3B8', opacity: online ? livePulse : 1, transform: [{ scale: online ? livePulse.interpolate({ inputRange: [0.45, 1], outputRange: [0.85, 1.25] }) : 1 }] }} />
            <Text variant="caption" tone={online ? 'default' : 'muted'} style={online ? { color: theme.colors.onPrimary } : undefined}>
              {online ? `${offers.data?.length ?? 0} trip offers · live refresh` : 'Offers appear here when you go online'}
            </Text>
          </View>
        </Card>

        {!dutyTermsAccepted ? (
          <Card style={{ gap: theme.spacing.sm }}>
            <Text variant="subheading" tone="brand">{DUTY_TERMS.title}</Text>
            {DUTY_TERMS.lines.map((line, index) => (
              <Text key={index} variant="caption" tone="muted">{index + 1}. {line}</Text>
            ))}
            <Button
              label="I have read and agree · Go online"
              onPress={() => {
                setDispatchError(null);
                void (async () => {
                  await acceptTerms.mutateAsync();
                  if (dues.outstandingPaise > 0) {
                    setDispatchError('Your duty terms are saved. Clear the outstanding balance before going online.');
                    return;
                  }
                  await availabilityMutation.mutateAsync('online');
                })().catch((error) => setDispatchError(driverDispatchError(error)));
              }}
              loading={acceptTerms.isPending || availabilityMutation.isPending}
              disabled={dues.loading || dues.unreadable || Boolean(trip.data)}
              fullWidth
            />
            {dues.outstandingPaise > 0 ? (
              <Text variant="caption" tone="danger">Clear your outstanding balance before going online. Your agreement will remain saved once submitted.</Text>
            ) : null}
          </Card>
        ) : (
          <Card style={{ gap: theme.spacing.sm }}>
            <Text variant="subheading" tone="brand">Duty</Text>
            <Text variant="caption" tone="muted">
              Booking offers are sent to every eligible online driver, regardless of distance or work zone. Your live location is shared with the customer only after you accept a booking.
            </Text>
            <Text variant="caption" tone="muted">
              Start the trip by verifying the customer’s OTP at the scheduled pickup time. If you start after the Admin-set grace period, the configured late-start penalty is added to your dues after the trip is completed. Admin can change the amount or set it to ₹0 to turn it off.
            </Text>
            <Button
              label={online ? 'Go offline' : 'Go online and receive trip offers'}
              onPress={() => {
                setDispatchError(null);
                void availabilityMutation
                  .mutateAsync(online ? 'offline' : 'online')
                  .catch((error) => setDispatchError(driverDispatchError(error)));
              }}
              loading={availabilityMutation.isPending}
              disabled={
                access.status !== 'approved' || dues.loading || dues.unreadable || dues.outstandingPaise > 0 || Boolean(trip.data)
              }
              fullWidth
            />
            {trip.data ? (
              <Text variant="caption" tone="faint">Finish your current trip before changing availability.</Text>
            ) : null}
            {dispatchError ? (
              <Text variant="caption" tone="danger" accessibilityRole="alert">{dispatchError}</Text>
            ) : null}
          </Card>
        )}

        {dutyTermsAccepted && offers.data?.map((offer) => (
          <Card key={offer.id} style={{ gap: theme.spacing.sm }}>
            <Text variant="overline" tone="primary">NEW TRIP · {offer.bookingReference}</Text>
            <Text variant="bodyStrong" tone="default">{offer.pickup} → {offer.destination}</Text>
            <Text variant="caption" tone="muted">
              Pickup {offer.distanceToPickupMeters === null
                ? 'distance unavailable'
                : `${(offer.distanceToPickupMeters / 1000).toFixed(1)} km${offer.pickupDistanceSource === 'haversine_fallback' ? ' · straight-line approx.' : ''}`}
              {' · '}{offer.etaToPickupMinutes === null ? 'drive ETA unavailable' : `about ${offer.etaToPickupMinutes} min to pickup`}
            </Text>
            {offer.estimate ? (
              <View style={{ borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceMuted, padding: theme.spacing.sm, gap: theme.spacing.xs }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.sm }}>
                  <Text variant="label" tone="brand">Customer fare estimate · incl. GST</Text>
                  <Text variant="label" tone="brand">{formatINR(offer.estimate.totalPaise)}</Text>
                </View>
                <View style={{ borderRadius: theme.radius.sm, backgroundColor: theme.colors.surface, borderWidth: theme.borderWidth.thin, borderColor: theme.colors.border, padding: theme.spacing.sm, gap: theme.spacing.xxs }}>
                  {offer.estimatedDriverNetPaise !== null ? (
                    <>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.sm }}>
                        <Text variant="bodyStrong" tone="brand">Estimated amount you keep</Text>
                        <Text variant="bodyStrong" tone="brand">{formatINR(offer.estimatedDriverNetPaise)}</Text>
                      </View>
                      <Text variant="caption" tone="muted">
                        Fare GST {money(offer.estimate.taxPaise)} · DrivX commission + GST {offer.estimatedCommissionPaise === null || offer.estimatedCommissionGstPaise === null
                          ? 'unavailable'
                          : money(offer.estimatedCommissionPaise + offer.estimatedCommissionGstPaise)}
                      </Text>
                    </>
                  ) : (
                    <Text variant="caption" tone="muted">Estimated payout is unavailable until the saved commission terms can be read.</Text>
                  )}
                </View>
                {offer.estimatedDistanceMeters !== null ? (
                  <Text variant="caption" tone="muted">
                    Route estimate · {(offer.estimatedDistanceMeters / 1000).toFixed(1)} km{offer.estimatedDurationSeconds !== null ? ` · ${Math.round(offer.estimatedDurationSeconds / 60)} min` : ''}
                  </Text>
                ) : null}
                {offer.estimate.items.map((item) => (
                  <View key={`${item.key}-${item.label}`} style={{ gap: 2 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.sm }}>
                      <Text variant="caption" tone="muted">{item.label}</Text>
                      <Text variant="caption" tone={item.amountPaise < 0 ? 'success' : 'default'}>{money(item.amountPaise)}</Text>
                    </View>
                    {item.detail ? <Text variant="caption" tone="faint">{item.detail}</Text> : null}
                  </View>
                ))}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.sm }}>
                  <Text variant="caption" tone="muted">Subtotal · tax</Text>
                  <Text variant="caption" tone="muted">{money(offer.estimate.subtotalPaise)} · {money(offer.estimate.taxPaise)}</Text>
                </View>
                <Text variant="caption" tone="faint">Estimate only. Final amount may change with verified odometer readings, waiting time and other applicable trip charges.</Text>
              </View>
            ) : (
              <Text variant="caption" tone="muted">Fare estimate is unavailable right now. Review the quote in the trip details before starting.</Text>
            )}
            <Text variant="caption" tone="muted">
              Vehicle · {offer.vehicleDescription ? `${offer.vehicleDescription} · ` : ''}{offer.carType === 'either' ? 'Type not specified' : offer.carType} · {offer.transmission === 'either' ? 'Transmission not specified' : offer.transmission}
            </Text>
            {offer.customerNotes ? (
              <View style={{ borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceMuted, padding: theme.spacing.sm }}>
                <Text variant="caption" tone="brand">Customer note</Text>
                <Text variant="body" tone="default">{offer.customerNotes}</Text>
              </View>
            ) : null}
            <Text variant="caption" tone="muted">The final bill uses the odometer readings at pickup and drop-off.</Text>
            <View style={{ flexDirection: 'row', gap: theme.spacing.sm, minWidth: 0 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Button
                  label="Accept"
                  onPress={() => {
                    setDispatchError(null);
                    void respond.mutateAsync({ bookingId: offer.bookingId, decision: 'accept' }).catch((error) => setDispatchError(driverDispatchError(error)));
                  }}
                  loading={respond.isPending}
                  fullWidth
                />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Button
                  label="Decline"
                  appearance="secondary"
                  onPress={() => {
                    setDispatchError(null);
                    void respond.mutateAsync({ bookingId: offer.bookingId, decision: 'decline' }).catch((error) => setDispatchError(driverDispatchError(error)));
                  }}
                  loading={respond.isPending}
                  fullWidth
                />
              </View>
            </View>
          </Card>
        ))}
        {offers.isError ? (
          <Text variant="caption" tone="danger">Offers could not be refreshed: {offers.error instanceof Error ? offers.error.message : 'Check your connection.'}</Text>
        ) : null}

        <Card style={{ gap: theme.spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.lg }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text variant="caption" tone="muted">
                Kept from completed trips
              </Text>
              <Text variant="fare" tone="brand">
                {trips.isPending || trips.isError ? '—' : formatINR(keptPaise)}
              </Text>
              <Text variant="caption" tone="muted">
                {trips.isPending
                  ? 'Reading your trips…'
                  : trips.isError
                    ? 'Your trips could not be read just now.'
                    : rows.length === 0
                      ? 'No trip has been closed on your account yet.'
                      : `${priced.length} trip${priced.length === 1 ? '' : 's'} closed after the commission${
                          unpriced > 0 ? `, ${unpriced} closed without a fare recorded` : ''
                        }.`}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end', gap: theme.spacing.xxs }}>
              <Text variant="caption" tone="muted">
                To clear
              </Text>
              <Text variant="subheading" tone="brand">
                {dues.loading || dues.unreadable ? '—' : formatINR(dues.outstandingPaise)}
              </Text>
            </View>
          </View>
          <Text variant="caption" tone="muted">
            {priced.length === 0
              ? 'DrivX keeps a share of every trip you close, plus tax on that share. The office sets the rate; each trip in Earnings shows the one it billed you at.'
              : `DrivX kept ${Math.round(priced[0]!.split!.rate * 100)}% of your last trip, plus ${Math.round(
                  priced[0]!.split!.gstRate * 100,
                )}% tax on that share. Earnings lists the same figure on every trip.`}
          </Text>
          {priced[0] ? (
            <View accessibilityLabel={`Latest trip split: DrivX commission ${Math.round(priced[0].split!.rate * 100)} percent; you kept ${formatINR(priced[0].split!.netPaise)}`}>
              <View style={{ height: 8, overflow: 'hidden', borderRadius: 999, flexDirection: 'row', backgroundColor: theme.colors.surfaceMuted }}>
                <View style={{ width: `${Math.max(0, Math.min(100, priced[0].split!.rate * 100))}%`, backgroundColor: theme.colors.primary }} />
                <View style={{ flex: 1, backgroundColor: theme.colors.border }} />
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: theme.spacing.xs }}>
                <Text variant="caption" tone="muted">DrivX · {Math.round(priced[0].split!.rate * 100)}% + applicable tax</Text>
                <Text variant="caption" tone="muted">Your net · {formatINR(priced[0].split!.netPaise)}</Text>
              </View>
            </View>
          ) : null}
          <Button
            label="See the breakdown per trip"
            onPress={() => router.push('/(driver)/earnings')}
            appearance="secondary"
            size="sm"
          />
        </Card>

        <RequireApproval>
          {trip.data ? (
            <Card style={{ gap: theme.spacing.xs }}>
              <View
                style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: theme.spacing.md }}
              >
                <View style={{ gap: theme.spacing.xxs, flex: 1, minWidth: 0 }}>
                  <Text variant="overline" tone="primary">
                    ACTIVE TRIP
                  </Text>
                  <Text variant="heading" tone="brand">
                    {statusLabel(trip.data.status)}
                  </Text>
                  <Text variant="caption" tone="muted">
                    {trip.data.reference} ·{' '}
                    {trip.data.startOdometerKm === null
                      ? 'waiting for the customer’s start code and the reading at pickup'
                      : trip.data.currentOdometerKm === null
                        ? `opened at ${trip.data.startOdometerKm} km, no reading posted yet`
                        : `${trip.data.currentOdometerKm} km on the dial, ${money(
                            trip.data.runningFare?.totalPaise,
                          )} so far`}
                  </Text>
                </View>
              </View>
              <Button
                label={trip.data.startOdometerKm === null ? 'Start this trip' : 'Open the meter'}
                onPress={() => router.push('/(driver)/trip')}
                appearance="secondary"
                size="sm"
                fullWidth
              />
            </Card>
          ) : null}
          {dues.outstandingPaise > 0 || dues.unreadable ? (
            <Card tone="flat" style={{ gap: theme.spacing.xs }}>
              <Text variant="bodyStrong" tone="default">
                Bookings are held
              </Text>
              <Text variant="caption" tone="muted">
                {describeOutstandingFee(dues)}
              </Text>
              {oldestUnpaid ? (
                <>
                  <Button
                    label={`Pay ${formatINR(oldestUnpaid.totalPaise)} now`}
                    onPress={() => {
                      setNotice(null);
                      setPaying(true);
                      void payDriverDue(oldestUnpaid.id).then((result) => {
                        setPaying(false);
                        setNotice(
                          result.ok
                            ? `Cashfree is asking you for ${formatINR(result.amountPaise)} for ${oldestUnpaid.title}. Your bookings resume as soon as the gateway confirms it — this screen updates on its own.`
                            : result.message,
                        );
                      });
                    }}
                    loading={paying}
                    appearance="primary"
                    fullWidth
                  />
                  {notice ? (
                    <Text variant="caption" tone="muted">
                      {notice}
                    </Text>
                  ) : null}
                </>
              ) : null}
              <Text variant="caption" tone="muted">
                You can still hand it over at the office instead — the hold lifts as soon as they
                record the collection, no need to sign in again.
              </Text>
            </Card>
          ) : null}
          {!trip.data && offers.data?.length === 0 && online ? (
            <StateView kind="empty" title="You are online" message="Waiting for a booking offer. Distance and work zone do not limit dispatch." />
          ) : null}
        </RequireApproval>

        <SurfaceSwitch />
      </Animated.View>
    </Screen>
  );
}
