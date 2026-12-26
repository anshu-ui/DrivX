import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useIsFocused } from 'expo-router';
import { Button, Card, Screen, ScreenHeader, Skeleton, StateView, StatusPill, Text, useReducedMotion, useTheme } from '@drivx/ui';
import { DUTY_TERMS, DRIVER_SPEED_SAFETY_POLICY, formatINR } from '@drivx/domain';
import {
  describeOutstandingFee,
  indiaDailySettlementCutoffReached,
  isDueCollectible,
  useDriverDues,
  useDriverProfile,
  type DriverAccess,
} from '../../features/driver/profile';
import { useDriverTrip } from '../../features/driver/trip-control';
import { useDrivenTrips } from '../../features/driver/trips';
import { money, statusLabel } from '../../features/customer/labels';
import { payDriverDue } from '../../features/driver/payments';
import { RequireApproval } from '../../components/RequireApproval';
import { BrandMark } from '../../components/BrandMark';
import { SurfaceSwitch } from '../../components/SurfaceSwitch';
import { formatOfferPickupTime } from '../../features/driver/offerPickupTime';
import { trackAppHealthEvent } from '../../lib/analytics';
import {
  driverDispatchError,
  useAcceptDutyTerms,
  useDriverOffers,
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
  const focused = useIsFocused();
  const reducedMotion = useReducedMotion();
  const { width, fontScale } = useWindowDimensions();
  const compactStats = width < 460 || fontScale > 1.25;
  const [entrance] = useState(() => new Animated.Value(0));
  const [livePulse] = useState(() => new Animated.Value(0.45));
  const profileState = useDriverProfile();
  const profile = profileState.profile;
  const access: DriverAccess = {
    status: profileState.unreadable ? 'unknown' : profile?.verificationStatus ?? 'not_started',
    fullName: profile?.fullName ?? null,
    rejectionReason: profile?.rejectionReason ?? null,
    loading: profileState.loading,
  };
  const driverApproved = !profileState.loading && access.status === 'approved';
  const dues = useDriverDues();
  const trips = useDrivenTrips(driverApproved);
  const trip = useDriverTrip();
  const offers = useDriverOffers(driverApproved);
  const acceptTerms = useAcceptDutyTerms();
  const availabilityMutation = useSetDriverAvailability();
  const respond = useRespondToDriverOffer();
  const [paying, setPaying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [safetyAcceptedOffers, setSafetyAcceptedOffers] = useState<string[]>([]);
  const loggedFailures = useRef({ offers: false, trips: false, dues: false });
  useEffect(() => {
    if (reducedMotion) {
      entrance.setValue(1);
      return undefined;
    }
    const animation = Animated.timing(entrance, { toValue: 1, duration: 320, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [entrance, reducedMotion]);
  const dutyTermsAccepted = profile?.dutyTermsVersion === DUTY_TERMS.version;
  const online = profile?.availabilityState === 'online';
  useEffect(() => {
    if (!online || !focused || reducedMotion) {
      livePulse.setValue(online ? 1 : 0.45);
      return undefined;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(livePulse, { toValue: 1, duration: 850, useNativeDriver: true }),
      Animated.timing(livePulse, { toValue: 0.45, duration: 850, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [livePulse, online, focused, reducedMotion]);
  const oldestUnpaid = dues.rows.find((row) => isDueCollectible(row)) ?? null;

  useEffect(() => {
    if (offers.isError && !loggedFailures.current.offers) trackAppHealthEvent('driver_offers', 'failure', offers.error);
    if (trips.isError && !loggedFailures.current.trips) trackAppHealthEvent('driver_trips', 'failure', trips.error);
    if (dues.unreadable && !loggedFailures.current.dues) trackAppHealthEvent('driver_dues', 'failure', 'permission_denied');
    loggedFailures.current = { offers: offers.isError, trips: trips.isError, dues: dues.unreadable };
  }, [dues.unreadable, offers.error, offers.isError, trips.error, trips.isError]);

  const rows = trips.data ?? [];
  const priced = rows.filter((row) => row.split !== null);
  const keptPaise = priced.reduce((sum, row) => sum + row.split!.netPaise, 0);
  const unpriced = rows.length - priced.length;

  // New and pending drivers must see application steps on the first screen.
  // Hiding this card below unusable duty controls made document upload look
  // absent unless someone scrolled through the rest of the dashboard.
  if (!profileState.loading && access.status !== 'approved') {
    return (
      <Screen>
        <View style={{ gap: theme.spacing.lg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md }}>
            <BrandMark />
            <View style={{ flex: 1, minWidth: 0 }}>
              <ScreenHeader title="Driver application" />
            </View>
          </View>
          <Card style={{ gap: theme.spacing.sm }}>
            <Text variant="heading" tone="brand">Finish your driver setup</Text>
            <Text variant="caption" tone="muted">
              Add your photo, ID and driving licence, pay the one-time onboarding fee, then the Admin team reviews your application. Your driver ID and bookings activate after approval.
            </Text>
          </Card>
          <RequireApproval access={access} dues={dues} profile={profileState}>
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


        <Card style={{ gap: theme.spacing.sm }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: theme.spacing.md }}>
            <View style={{ flex: 1, minWidth: 0, gap: theme.spacing.xxs }}>
              <Text variant="subheading" tone="brand">Booking availability</Text>
              <Text variant="caption" tone="muted">
                {trip.data
                  ? 'Aapki trip chal rahi hai. Trip khatam hone par duty pehle wali setting par laut aayegi.'
                  : online
                    ? 'Duty chalu hai, nayi booking aa sakti hai. Kaam khatam ho to duty band karein.'
                    : 'Booking paane ke liye duty chalu karein. Kaam khatam ho to duty band kar dein.'}
              </Text>
            </View>
            <StatusPill
              label={trip.data ? 'Trip par' : online ? 'Duty chalu' : 'Duty band'}
              tone={trip.data ? 'info' : online ? 'success' : 'neutral'}
            />
          </View>
          {online && !trip.data ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs, borderRadius: theme.radius.md, backgroundColor: theme.colors.primarySoft, paddingHorizontal: theme.spacing.sm, paddingVertical: theme.spacing.xs }}>
              <Animated.View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: theme.colors.primaryInk, opacity: livePulse, transform: [{ scale: livePulse.interpolate({ inputRange: [0.45, 1], outputRange: [0.85, 1.25] }) }] }} />
              <Text variant="caption" tone="default" style={{ color: theme.colors.primaryInk }}>
                {offers.data?.length ? `${offers.data.length} trip offer${offers.data.length === 1 ? '' : 's'} waiting` : 'Waiting for a trip request'}
              </Text>
            </View>
          ) : null}
          {!dutyTermsAccepted ? (
            <>
              <Text variant="label" tone="default">Before you start</Text>
              {DUTY_TERMS.lines.map((line, index) => <Text key={index} variant="caption" tone="muted">{index + 1}. {line}</Text>)}
            </>
          ) : null}
          <Button
            label={trip.data
              ? 'Trip chal rahi hai'
              : !dutyTermsAccepted
                ? dues.outstandingPaise > 0
                  ? 'Niyam maanein aur bakaya dekhein'
                  : 'Niyam maanein aur Duty chalu karein'
                : online
                  ? 'Duty band karein'
                  : dues.outstandingPaise > 0
                    ? 'Pehle bakaya chukayein'
                    : 'Duty chalu karein'}
            onPress={() => {
              setDispatchError(null);
              void (async () => {
                if (!dutyTermsAccepted) await acceptTerms.mutateAsync();
                if (!online && dues.outstandingPaise > 0) {
                  router.push('/(driver)/dues');
                  return;
                }
                await availabilityMutation.mutateAsync(online ? 'offline' : 'online');
              })().catch((error) => setDispatchError(driverDispatchError(error)));
            }}
            loading={acceptTerms.isPending || availabilityMutation.isPending}
            disabled={
              access.status !== 'approved' || dues.loading || dues.unreadable || Boolean(trip.data)
            }
            fullWidth
          />
          {!online && dues.outstandingPaise > 0 ? (
            <Text variant="caption" tone="warning">DrivX ka bakaya hai. Nayi booking lene se pehle balance mein jaakar payment karein.</Text>
          ) : null}
          {dispatchError ? <Text variant="caption" tone="danger" accessibilityRole="alert">{dispatchError}</Text> : null}
        </Card>

        <Card tone={dues.todayAccruedPaise > 0 ? 'brand' : 'flat'} style={{ gap: theme.spacing.sm }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: theme.spacing.md }}>
            <View style={{ flex: 1, minWidth: 0, gap: theme.spacing.xxs }}>
              <Text variant="subheading" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'default'}>DrivX balance</Text>
              <Text variant="caption" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'muted'}>
                {indiaDailySettlementCutoffReached()
                  ? '10 PM ka settlement due hai. Payment confirm hone tak nayi booking nahi milegi.'
                  : 'Har trip ka commission yahan judta hai. Trip-wise pay karein ya aaj ka total 10 PM IST tak chukayein.'}
              </Text>
            </View>
            <Text variant="heading" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'brand'}>
              {dues.loading ? <Skeleton width={82} height={25} /> : dues.unreadable ? '—' : formatINR(dues.todayAccruedPaise)}
            </Text>
          </View>
          <Button
            label="View balance and payment options"
            appearance={dues.todayAccruedPaise > 0 ? 'secondary' : 'ghost'}
            size="sm"
            onPress={() => router.push('/(driver)/dues')}
            fullWidth
          />
        </Card>

        <Card style={{ gap: theme.spacing.md }}>
          <Text variant="subheading" tone="brand">Your recent activity</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.xs }}>
            {([
              { icon: 'star', label: 'Rating', value: profile?.ratingCount ? `${profile.ratingAverage.toFixed(2)} ★` : '—', detail: profile?.ratingCount ? `${profile.ratingCount} reviews` : 'No reviews yet' },
              { icon: 'car-sport-outline', label: 'Completed trips', value: trips.isPending || trips.isError ? '—' : rows.length, detail: trips.isPending ? 'Loading trip records' : trips.isError ? 'Could not read trips' : rows.length >= 25 ? 'Latest 25 records' : 'Recorded trip records' },
            ] as const).map((item) => (
              <View key={item.label} style={{ flexGrow: 1, flexShrink: 1, flexBasis: compactStats ? '44%' : 0, minWidth: 0, minHeight: 106, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, padding: theme.spacing.sm, gap: 4 }}>
                <View style={{ width: 26, height: 26, borderRadius: 9, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name={item.icon} size={14} color={theme.colors.primaryInk} />
                </View>
                <Text variant="caption" tone="muted">{item.label}</Text>
                {(item.label === 'Completed trips' && trips.isPending) || (item.label === 'Rating' && profileState.loading)
                  ? <Skeleton width={64} height={21} />
                  : <Text variant="subheading" tone="brand">{item.value}</Text>}
                {(item.label === 'Completed trips' && trips.isPending) || (item.label === 'Rating' && profileState.loading)
                  ? <Skeleton width="78%" height={12} />
                  : <Text variant="caption" tone="faint">{item.detail}</Text>}
              </View>
            ))}
          </View>
        </Card>

        {dutyTermsAccepted && offers.data?.map((offer) => (
          <Card key={offer.id} style={{ gap: theme.spacing.sm }}>
            <Text variant="overline" tone="primary">NEW TRIP · {offer.bookingReference}</Text>
            <View style={{ borderRadius: theme.radius.md, backgroundColor: theme.colors.surfaceMuted, padding: theme.spacing.sm, gap: theme.spacing.xxs }}>
              <Text variant="label" tone="muted">Pickup time · IST</Text>
              <Text variant="bodyStrong" tone="default">{formatOfferPickupTime(offer.scheduledForMs)}</Text>
            </View>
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
                <View style={{ borderRadius: theme.radius.sm, backgroundColor: theme.colors.primary, borderWidth: theme.borderWidth.thin, borderColor: theme.colors.primary, padding: theme.spacing.sm, gap: theme.spacing.xxs }}>
                  {offer.estimatedDriverNetPaise !== null ? (
                    <>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.sm }}>
                        <Text variant="bodyStrong" tone="onBrand">Estimated amount you keep</Text>
                        <Text variant="bodyStrong" tone="onBrand">{formatINR(offer.estimatedDriverNetPaise)}</Text>
                      </View>
                      <Text variant="caption" tone="onBrand">
                        Fare GST {money(offer.estimate.taxPaise)} · DrivX commission + GST {offer.estimatedCommissionPaise === null || offer.estimatedCommissionGstPaise === null
                          ? 'unavailable'
                          : money(offer.estimatedCommissionPaise + offer.estimatedCommissionGstPaise)}
                      </Text>
                    </>
                  ) : (
                    <Text variant="caption" tone="onBrand">Estimated payout is unavailable until the saved commission terms can be read.</Text>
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
            <Card tone="inset" style={{ gap: theme.spacing.xs }}>
              <Text variant="bodyStrong" tone="brand">DrivX road safety rule</Text>
              <Text variant="caption" tone="muted">Follow posted road limits and stay at or below DrivX’s 100 km/h cap. Verified overspeed alerts go to you and the customer. Admin reviews the incident; any ₹100 penalty needs Admin approval and joins the end-of-day settlement.</Text>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: safetyAcceptedOffers.includes(offer.id) }}
                accessibilityLabel="I understand the DrivX 100 kilometres per hour safety cap and end-of-day penalty review"
                onPress={() => setSafetyAcceptedOffers((current) => current.includes(offer.id)
                  ? current.filter((id) => id !== offer.id)
                  : [...current, offer.id])}
                style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}
              >
                <Ionicons name={safetyAcceptedOffers.includes(offer.id) ? 'checkbox' : 'square-outline'} size={22} color={theme.colors.primary} />
                <Text variant="caption" tone="default">I understand and accept this safety rule</Text>
              </Pressable>
            </Card>
            <View style={{ flexDirection: 'row', gap: theme.spacing.sm, minWidth: 0 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Button
                  label="Accept"
                  disabled={!safetyAcceptedOffers.includes(offer.id)}
                  onPress={() => {
                    setDispatchError(null);
                    void respond.mutateAsync({ bookingId: offer.bookingId, decision: 'accept', safetyPolicyVersion: DRIVER_SPEED_SAFETY_POLICY.version }).catch((error) => setDispatchError(driverDispatchError(error)));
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
                Take-home from recent trips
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
                        ? 'No completed trip has been recorded yet.'
                        : `${priced.length} priced trip${priced.length === 1 ? '' : 's'} in the latest ${rows.length} completed record${rows.length === 1 ? '' : 's'}; amount is after DrivX commission and related tax.${
                            unpriced > 0 ? ` ${unpriced} trip${unpriced === 1 ? '' : 's'} has no recorded fare yet.` : ''
                          } Open Earnings for each trip’s breakdown.`}
              </Text>
            </View>
          </View>
          <Button
            label="See the breakdown per trip"
            onPress={() => router.push('/(driver)/earnings')}
            appearance="secondary"
            size="sm"
          />
        </Card>

        {access.status === 'approved' ? <>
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
        </> : null}

        <SurfaceSwitch />
      </Animated.View>
    </Screen>
  );
}
