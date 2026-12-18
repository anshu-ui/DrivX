/**
 * The booking composer.
 *
 * Layout follows the reference screen the customer asked for: a brand bar, a
 * driver-versus-cab switch, a stack of thin-bordered cards on the left, and the
 * availability panel on the right. What is *inside* those cards comes from the
 * server, because the mockup's own numbers were invented in JavaScript — a base
 * fare of ₹249, a promo of ₹50 off, "32 drivers" and "42 mins" with no routing
 * behind them. Every control below is bound to a field the backend reads, and
 * the three places the mockup promised something this build does not have (a
 * wallet balance or coupon say so in the same slot they would otherwise have
 * shown a made-up value. The route preview uses the device map provider.
 */
import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, TextInput, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  Button,
  Card,
  Chip,
  Divider,
  Screen,
  SectionCard,
  SelectBox,
  Sheet,
  StateView,
  StatusPill,
  Tag,
  Text,
  useTheme,
} from '@drivx/ui';
import {
  isQuoteExpired,
  SERVICE_TYPE_IDS,
  type FareBreakdown,
  type CarType,
  type MoneyPaise,
  type Place,
  type ServiceTypeId,
  type TripDirection,
  type Transmission,
} from '@drivx/domain';
import { QuickTripTemplates } from '../../features/customer/TripTemplates';
import { BrandBar } from '../../components/BrandBar';
import { MobileWelcomeHero } from '../../components/MobileWelcomeHero';
import { useSession } from '../../features/auth/AuthProvider';
import {
  useCustomerProfile,
  useBookingDetail,
  useSavedPlaces,
} from '../../features/customer/queries';
import { PlaceSearchPanel } from '../../features/customer/PlaceSearchPanel';
import { newIdempotencyKey, useCreateBooking } from '../../features/customer/mutations';
import { trackBookingFunnel } from '../../features/customer/bookingFunnel';
import { TripMapPanel } from '../../features/customer/TripMapPanel';
import { PricingSheet } from '../../features/customer/PricingPanel';
import { PickupTimeWheelModal } from '../../features/customer/PickupTimeWheelModal';
import {
  clockLabel,
  nextScheduleSlot,
  MIN_LEAD_MS,
  pickupTimeNeedsMoreNotice,
  scheduledEpochMs,
  tripIdentity,
  useBookingOptions,
  useEnabledServiceCatalogue,
  useFareQuote,
  type ScheduleSlot,
  type TripDraft,
} from '../../features/customer/booking';
import { useBookingClock } from '../../features/customer/useBookingClock';
import { dateTime, money } from '../../features/customer/labels';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';

const CAR_OPTIONS: { id: CarType; title: string }[] = [
  { id: 'hatchback', title: 'Hatchback' },
  { id: 'sedan', title: 'Sedan' },
  { id: 'suv', title: 'SUV' },
  { id: 'luxury', title: 'Luxury' },
  { id: 'ev', title: 'Electric' },
  { id: 'either', title: 'Other' },
];
const TRANSMISSION_OPTIONS: { id: Transmission; title: string }[] = [
  { id: 'manual', title: 'Manual' },
  { id: 'automatic', title: 'Automatic' },
  { id: 'either', title: 'No preference' },
];

/** One end of the trip, chosen from search, GPS or a saved place. */
type PickedEnd = { place: Place; name: string; key: string };

function initialsOf(name: string | null, phone: string | null): string {
  const fromName = (name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('');
  if (fromName) return fromName;
  return (phone ?? '').replace(/\D/g, '').slice(-2) || 'MS';
}

/** The small right-hand control inside a card header, drawn as text + glyph. */
function HeaderAction({
  label,
  icon,
  onPress,
  disabled = false,
}: {
  label: string;
  icon: 'swap-horizontal' | 'chevron-down' | 'chevron-up';
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      hitSlop={8}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.spacing.xxs,
          opacity: disabled ? 0.4 : pressed ? 0.6 : 1,
        },
      ]}
    >
      <Ionicons name={icon} size={15} color={theme.colors.primaryInk} />
      <Text variant="label" tone="primary">
        {label}
      </Text>
    </Pressable>
  );
}

/** A tiny bordered pill that sits at the right edge of an itinerary row. */
function Marker({ kind }: { kind: 'pickup' | 'dropoff' }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 14,
        height: 14,
        borderRadius: kind === 'pickup' ? 7 : 4,
        backgroundColor: kind === 'pickup' ? theme.palette.brandBright : theme.colors.textBrand,
      }}
    />
  );
}

export default function CustomerHome() {
  const theme = useTheme();
  const [entrance] = useState(() => new Animated.Value(0));
  const { width, fontScale } = useWindowDimensions();
  const wide = width >= 1080;
  const compactModes = width < 440 || fontScale > 1.25;
  const params = useLocalSearchParams<{ rebookBookingId?: string | string[]; preferredDriverBookingId?: string | string[] }>();
  const rebookBookingId = Array.isArray(params.rebookBookingId) ? params.rebookBookingId[0] : params.rebookBookingId;
  const requestedDriverBookingId = Array.isArray(params.preferredDriverBookingId)
    ? params.preferredDriverBookingId[0]
    : params.preferredDriverBookingId;
  const { user } = useSession();
  const userId = user?.uid ?? null;
  const profile = useCustomerProfile();
  const savedPlaces = useSavedPlaces();
  const rebookQuery = useBookingDetail(rebookBookingId);
  const options = useBookingOptions();
  const catalogue = useEnabledServiceCatalogue();
  const booking = useCreateBooking();
  const [rewardsReload, setRewardsReload] = useState(0);
  const [rewardLoadState, setRewardLoadState] = useState<{
    userId: string;
    reload: number;
    account: { walletPaise: number; milesPoints: number } | null;
    error: boolean;
  } | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [couponPreview, setCouponPreview] = useState<{
    identity: string;
    couponCode: string;
    baseFarePaise: number;
    discountPaise: number;
    customerPayablePaise: number;
  } | null>(null);
  const [couponPreviewPendingIdentity, setCouponPreviewPendingIdentity] = useState<string | null>(null);
  const [couponPreviewErrorState, setCouponPreviewErrorState] = useState<{ identity: string; message: string } | null>(null);
  const [useWallet, setUseWallet] = useState(false);
  const [useMiles, setUseMiles] = useState(false);
  const [business, setBusiness] = useState<{ uid: string; id: string; name: string; gstin: string; maxBookingPaise: number } | null>(null);
  const [useBusiness, setUseBusiness] = useState(false);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void callFunction<Record<string, never>, { account: { id: string; name: string; gstin: string; maxBookingPaise: number } | null }>(firebase(), 'getMyBusinessAccount', {})
      .then(({ account }) => { if (active && account) setBusiness({ ...account, uid: userId }); })
      .catch(() => { /* Personal booking remains available when business access cannot be checked. */ });
    return () => { active = false; };
  }, [userId]);
  const businessAccount = business?.uid === userId ? business : null;
  const [gstDetailsOpen, setGstDetailsOpen] = useState(false);
  const [gstBusinessName, setGstBusinessName] = useState('');
  const [gstin, setGstin] = useState('');
  const [gstDetailsError, setGstDetailsError] = useState<string | null>(null);
  const [conditionOptIn, setConditionOptIn] = useState(false);
  const [whatsappUpdatesOptIn, setWhatsappUpdatesOptIn] = useState(false);
  const [rebookAppliedId, setRebookAppliedId] = useState<string | null>(null);
  const [preferredDriverBookingId, setPreferredDriverBookingId] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    void callFunction<{ role: 'customer' }, { account: { walletPaise: number; milesPoints: number } }>(firebase(), 'getRewards', { role: 'customer' })
      .then((result) => { if (active) setRewardLoadState({ userId, reload: rewardsReload, account: result.account, error: false }); })
      .catch(() => { if (active) setRewardLoadState({ userId, reload: rewardsReload, account: null, error: true }); });
    return () => { active = false; };
  }, [userId, rewardsReload]);

  const hasCurrentRewards = Boolean(userId && rewardLoadState?.userId === userId && rewardLoadState.reload === rewardsReload);
  const rewardCheckout = hasCurrentRewards ? rewardLoadState?.account ?? null : null;
  const rewardsLoadError = hasCurrentRewards && rewardLoadState?.error === true;

  useEffect(() => {
    Animated.timing(entrance, { toValue: 1, duration: 320, useNativeDriver: true }).start();
  }, [entrance]);

  const [serviceTypeId, setServiceTypeId] = useState<ServiceTypeId | null>(null);
  const [hoveredMode, setHoveredMode] = useState<string | null>(null);
  const [pickupId, setPickupId] = useState<string | null>(null);
  const [destinationId, setDestinationId] = useState<string | null>(null);
  /**
   * An address from search is not a saved place, so it cannot be stored as one.
   * These hold the resolved `Place` itself; the saved-place ids below stay the
   * fallback when the customer picks from their list instead.
   */
  const [pickupPicked, setPickupPicked] = useState<PickedEnd | null>(null);
  const [destinationPicked, setDestinationPicked] = useState<PickedEnd | null>(null);
  const [stops, setStops] = useState<PickedEnd[]>([]);
  const [picking, setPicking] = useState<'pickup' | 'dropoff' | 'stop' | null>(null);
  const [openBox, setOpenBox] = useState<'duration' | null>(null);
  const [pickupTimeOpen, setPickupTimeOpen] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);
  /** The applied pickup slot, restored when the customer opens the wheel again. */
  const [initialSchedule] = useState(() => {
    const now = Date.now();
    const slot = nextScheduleSlot(now);
    return { slot, scheduledForMs: scheduledEpochMs(slot, now) };
  });
  const [slot, setSlot] = useState<ScheduleSlot>(() => initialSchedule.slot);
  const [scheduledForMs, setScheduledForMs] = useState<number | null>(() => initialSchedule.scheduledForMs);
  const [tierId, setTierId] = useState<string | null>(null);
  const [direction, setDirection] = useState<TripDirection>('one_way');
  const [carType, setCarType] = useState<CarType>('either');
  const [transmission, setTransmission] = useState<Transmission>('either');
  const [vehicleDescription, setVehicleDescription] = useState('');
  const [dailyInstructions, setDailyInstructions] = useState('');
  // Customers see the full server quote immediately; they can still collapse it.
  const [showFareDetails, setShowFareDetails] = useState(true);
  const [showTerms, setShowTerms] = useState(false);
  // One key per booking *attempt*, kept across retries so a request that times
  // out and is sent again cannot become two bookings.
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

  // This one-time form hydration is the intended response to an async Firestore
  // result; the form remains editable after it has been copied into local state.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const previous = rebookQuery.data?.booking;
    if (!rebookBookingId || !previous || rebookAppliedId === rebookBookingId) return;
    setRebookAppliedId(rebookBookingId);
    if (previous.status !== 'completed') {
      setPreferredDriverBookingId(null);
      return;
    }

    if (previous.pickup) {
      setPickupPicked({ place: previous.pickup, name: previous.pickup.label, key: `rebook-${previous.id}-pickup` });
      setPickupId(null);
    }
    if (previous.destination) {
      setDestinationPicked({ place: previous.destination, name: previous.destination.label, key: `rebook-${previous.id}-dropoff` });
      setDestinationId(null);
    }
    setStops(previous.stops.map((place, index) => ({
      place, name: place.label, key: `rebook-${previous.id}-stop-${index}`,
    })));
    if (previous.serviceTypeId && SERVICE_TYPE_IDS.includes(previous.serviceTypeId)) {
      setServiceTypeId(previous.serviceTypeId);
    }
    if (previous.tripDirection) setDirection(previous.tripDirection);
    if (previous.packageTierId) setTierId(previous.packageTierId);
    if (previous.customerPreferences?.carType) setCarType(previous.customerPreferences.carType);
    if (previous.customerPreferences?.transmission) setTransmission(previous.customerPreferences.transmission);
    setVehicleDescription(previous.customerPreferences?.vehicleDescription ?? '');
    setDailyInstructions(previous.customerPreferences?.notes ?? '');
    setSlot(initialSchedule.slot);
    setScheduledForMs(initialSchedule.scheduledForMs);
    setScheduleNotice(null);
    setCouponCode('');
    setCouponPreview(null);
    setUseWallet(false);
    setUseMiles(false);
    setUseBusiness(false);
    setGstBusinessName('');
    setGstin('');
    setGstDetailsError(null);
    setConditionOptIn(false);
    setWhatsappUpdatesOptIn(false);
    setIdempotencyKey(newIdempotencyKey());
    setPreferredDriverBookingId(
      requestedDriverBookingId === previous.id && previous.assignedDriverUid ? previous.id : null,
    );
  }, [initialSchedule, rebookBookingId, rebookAppliedId, rebookQuery.data, requestedDriverBookingId]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const places = savedPlaces.data ?? [];
  const optionResult = options.data;
  const services = optionResult && !optionResult.failed ? optionResult.options.services : [];
  const unavailable = optionResult && !optionResult.failed ? optionResult.options.unavailable : [];
  const visibleServiceIds = services.length > 0
    ? services.map((row) => row.id)
    : (catalogue.data ?? []).map((row) => row.id);

  const service = services.find((row) => row.id === serviceTypeId) ?? services[0] ?? null;

  /**
   * A round trip is only on offer when the server has a price for one.
   * `roundTripTiers` is null for a service with no round-trip rule, and the
   * alternative to hiding the switch is a control that leads to a refusal.
   */
  const roundTripTiers = service?.roundTripTiers ?? null;
  const offersRoundTrip = roundTripTiers !== null && roundTripTiers.length > 0;
  const tripDirection: TripDirection =
    offersRoundTrip && direction === 'round_trip' ? 'round_trip' : 'one_way';
  // The tier list always comes from the rule that will price the trip.
  const tiers = (tripDirection === 'round_trip' ? roundTripTiers : service?.tiers) ?? [];
  const packageTierId = tiers.some((tier) => tier.id === tierId)
    ? tierId
    : (tiers[0]?.id ?? null);
  const chosenTier = tiers.find((tier) => tier.id === packageTierId) ?? null;
  const activeFareTerms = tripDirection === 'round_trip'
    ? service?.roundTripTerms ?? service?.terms
    : service?.terms;
  const waitingSummary = activeFareTerms && activeFareTerms.waitChargePerMinutePaise > 0
    ? `${activeFareTerms.includedWaitMinutes} minutes free waiting, then ${money(activeFareTerms.waitChargePerMinutePaise)}/min`
    : 'Waiting follows the selected package rules';

  const effectivePickupId = pickupPicked?.key ?? pickupId ?? places[0]?.id ?? null;
  const effectiveDestinationId =
    destinationPicked?.key ?? destinationId ?? places[1]?.id ?? places[0]?.id ?? null;
  const savedPickup = places.find((place) => place.id === effectivePickupId) ?? null;
  const savedDestination = places.find((place) => place.id === effectiveDestinationId) ?? null;
  const pickup = pickupPicked?.place ?? savedPickup?.place ?? null;
  const destination = tripDirection === 'round_trip'
    ? pickup
    : destinationPicked?.place ?? savedDestination?.place ?? null;
  const pickupName = pickupPicked?.name ?? savedPickup?.name ?? 'Choose pickup';
  const destinationName = tripDirection === 'round_trip'
    ? (pickupPicked?.name ?? savedPickup?.name ?? 'Return to pickup')
    : destinationPicked?.name ?? savedDestination?.name ?? 'Choose drop-off';

  const activeStops = tripDirection === 'one_way' && service?.id !== 'chauffeur_daily' ? stops.map((stop) => stop.place) : [];
  const draft: TripDraft = {
    serviceTypeId: service?.id ?? null,
    tripDirection,
    pickup,
    destination,
    stops: activeStops,
    scheduledForMs,
    packageTierId,
  };
  const identity = tripIdentity(draft);
  const quote = useFareQuote(draft);
  const outcome = quote.data;
  const breakdown = outcome && !outcome.failed ? outcome.quote.breakdown : null;
  const nowMs = useBookingClock(scheduledForMs, breakdown?.expiresAtMs ?? null);
  const normalizedCouponCode = couponCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
  const couponPreviewBusy = couponPreviewPendingIdentity === identity;
  const couponPreviewError = couponPreviewErrorState?.identity === identity ? couponPreviewErrorState.message : null;
  const setCouponPreviewError = (message: string | null) => {
    setCouponPreviewErrorState(message ? { identity, message } : null);
  };
  const activeCoupon = couponPreview?.identity === identity && couponPreview.couponCode === normalizedCouponCode
    ? couponPreview
    : null;
  const displayedPayablePaise = activeCoupon?.customerPayablePaise ?? breakdown?.totalPaise ?? null;

  /*
   * A price that moves on the *same* trip has to be said out loud before the
   * customer confirms, because the alternative is someone tapping a number they
   * never agreed to. A different trip changing price is the customer's own doing
   * — a new destination, a longer package — and interrupting them for that would
   * train them to dismiss the alert that matters. So the comparison is keyed on
   * the trip's identity, not on the quote.
   */
  const quoted = useRef<{ identity: string; breakdown: FareBreakdown } | null>(null);
  const [priceChange, setPriceChange] = useState<{
    fromPaise: number;
    toPaise: number;
    changed: string[];
  } | null>(null);

  useEffect(() => {
    if (!breakdown) return;
    const before = quoted.current;
    quoted.current = { identity, breakdown };
    if (!before || before.identity !== identity || identity === 'incomplete') return;
    if (before.breakdown.totalPaise === breakdown.totalPaise) return;
    const moved = [
      ...breakdown.items.filter(
        (item) => before.breakdown.items.find((row) => row.key === item.key)?.amountPaise !== item.amountPaise,
      ),
      ...before.breakdown.items.filter((row) => !breakdown.items.some((item) => item.key === row.key)),
    ].map((row) => row.label);
    setPriceChange({ fromPaise: before.breakdown.totalPaise, toPaise: breakdown.totalPaise, changed: moved });
  }, [breakdown, identity]);

  const quoteExpired = breakdown ? isQuoteExpired(breakdown, nowMs) : false;
  const visibleServiceId = breakdown && !quoteExpired ? service?.id : undefined;
  useEffect(() => {
    if (userId) trackBookingFunnel(idempotencyKey, 'opened');
  }, [userId, idempotencyKey]);
  useEffect(() => {
    if (userId && visibleServiceId) {
      trackBookingFunnel(idempotencyKey, 'fare_shown', visibleServiceId);
    }
  }, [userId, idempotencyKey, visibleServiceId]);
  const samePlace = tripDirection !== 'round_trip' &&
    pickup !== null &&
    destination !== null &&
    pickup.location.lat === destination.location.lat &&
    pickup.location.lng === destination.location.lng;
  const attempted = booking.data;

  function chooseNextAvailablePickup() {
    const now = Date.now();
    const next = nextScheduleSlot(now);
    setSlot(next);
    setScheduledForMs(scheduledEpochMs(next, now));
    setScheduleNotice(null);
    setOpenBox(null);
    setPickupTimeOpen(true);
  }

  function chooseSlot(next: ScheduleSlot) {
    setSlot(next);
    setScheduledForMs(scheduledEpochMs(next, Date.now()));
    setScheduleNotice(null);
  }

  const startTooSoon = pickupTimeNeedsMoreNotice(scheduledForMs, nowMs);
  const nextPickupAtMs = scheduledEpochMs(nextScheduleSlot(nowMs), nowMs);
  const startLabel = scheduledForMs === null
    ? 'Choose pickup time'
    : `${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }).format(new Date(scheduledForMs))} · ${clockLabel(slot)}`;

  const modeSegments: { key: string; serviceId: ServiceTypeId; direction: TripDirection; title: string; description: string; icon: 'arrow-forward-outline' | 'git-compare-outline' | 'map-outline' | 'calendar-outline' }[] = [
    { key: 'one_way', serviceId: 'chauffeur_own_car', direction: 'one_way', title: 'One Way', description: 'One-way city ride', icon: 'arrow-forward-outline' },
    { key: 'round_trip', serviceId: 'chauffeur_own_car', direction: 'round_trip', title: 'Round trip', description: 'Return to pickup', icon: 'git-compare-outline' },
    { key: 'outstation', serviceId: 'chauffeur_outstation', direction: 'one_way', title: 'Outstation', description: 'Intercity journey', icon: 'map-outline' },
    { key: 'daily', serviceId: 'chauffeur_daily', direction: 'round_trip', title: 'Daily', description: 'Full-day driver for your own car', icon: 'calendar-outline' },
  ];
  const modeGap = theme.spacing.xs;
  const unavailableById = new Map(unavailable.map((row) => [row.id, row]));
  const outstationService = services.find((row) => row.id === 'chauffeur_outstation') ?? null;
  const outstationOffersRoundTrip = (outstationService?.roundTripTiers?.length ?? 0) > 0;
  const selectedMode = service?.id === 'chauffeur_outstation'
    ? 'outstation'
    : service?.id === 'chauffeur_daily'
      ? 'daily'
      : direction === 'round_trip'
        ? 'round_trip'
        : 'one_way';

  return (
    <Screen layout="scroll" bleed paddedBottom maxContentWidth={1200}>
      <BrandBar
        tagline="Safar aapka, driver hamara"
        right={
          <View
            accessibilityLabel={`Signed in as ${profile.data?.fullName ?? user?.phoneNumber ?? 'customer'}`}
            style={{
              width: theme.sizing.avatarMd,
              height: theme.sizing.avatarMd,
              borderRadius: theme.sizing.avatarMd / 2,
              backgroundColor: theme.colors.surfaceMuted,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text variant="label" tone="brand">
              {initialsOf(profile.data?.fullName ?? null, user?.phoneNumber ?? null)}
            </Text>
          </View>
        }
      />

      <Animated.View
        style={{
          gap: theme.spacing.lg,
          paddingHorizontal: wide ? theme.spacing.xl : theme.sizing.screenGutter,
          paddingBottom: theme.spacing.lg,
          opacity: entrance,
          transform: [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
        }}
      >
        {options.isError || (optionResult?.failed ?? false) ? (
          <Card style={{ gap: theme.spacing.xs, borderColor: theme.colors.primary }}>
            <Text variant="label" tone="brand">Services are available · live fares are temporarily offline</Text>
            <Text variant="caption" tone="muted">
              Choose a service below. Live fare estimates are temporarily unavailable, so a booking cannot be confirmed yet. No booking was placed.
            </Text>
            <Button label="Retry live services" appearance="ghost" onPress={() => void options.refetch()} />
          </Card>
        ) : null}

        {optionResult && !optionResult.failed && services.length === 0 ? (
          <StateView
            kind="unavailable"
            title="No service is bookable here yet"
            message="Every service is either switched off or has no pricing rule. An administrator has to enable one."
          />
        ) : null}

        <MobileWelcomeHero
          name={profile.data?.fullName}
          fallback="there"
          role="customer"
        />

        {rebookBookingId ? (
          rebookQuery.isPending ? (
            <Card tone="inset" style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
              <Ionicons name="sparkles-outline" size={20} color={theme.colors.primary} />
              <Text variant="caption" tone="muted" style={{ flex: 1 }}>Getting your previous trip ready…</Text>
            </Card>
          ) : rebookQuery.isError ? (
            <Card tone="inset" style={{ gap: theme.spacing.xs, borderColor: theme.colors.danger }}>
              <Text variant="label" tone="danger">Could not load that trip</Text>
              <Text variant="caption" tone="muted">Go back to Trips and choose a completed booking again.</Text>
            </Card>
          ) : rebookQuery.data?.booking?.status === 'completed' ? (
            <Card tone="raised" style={{ gap: theme.spacing.sm, borderColor: theme.colors.borderFocus }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
                <View style={{ width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.primarySoft }}>
                  <Ionicons name="repeat-outline" size={20} color={theme.colors.onPrimary} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text variant="label" tone="brand">Previous trip loaded</Text>
                  <Text variant="caption" tone="muted" numberOfLines={2}>
                    {rebookQuery.data.booking.serviceTypeId === 'chauffeur_daily'
                      ? 'Daily Driver · full-day duty in your car'
                      : `${rebookQuery.data.booking.pickup?.label ?? 'Pickup'} → ${rebookQuery.data.booking.destination?.label ?? 'Drop-off'}`}
                  </Text>
                </View>
              </View>
              {rebookQuery.data.booking.assignedDriverUid ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: preferredDriverBookingId === rebookQuery.data.booking.id }}
                  accessibilityLabel="Request the same driver first"
                  onPress={() => setPreferredDriverBookingId((current) => current === rebookQuery.data!.booking!.id ? null : rebookQuery.data!.booking!.id)}
                  style={({ pressed }) => ({
                    minHeight: 52,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: theme.spacing.sm,
                    padding: theme.spacing.sm,
                    borderRadius: theme.radius.md,
                    borderWidth: 1,
                    borderColor: preferredDriverBookingId === rebookQuery.data!.booking!.id ? theme.colors.primary : theme.colors.border,
                    backgroundColor: preferredDriverBookingId === rebookQuery.data!.booking!.id ? theme.colors.primarySoft : theme.colors.surface,
                    opacity: pressed ? 0.78 : 1,
                  })}
                >
                  <Ionicons
                    name={preferredDriverBookingId === rebookQuery.data.booking.id ? 'checkmark-circle' : 'person-circle-outline'}
                    size={22}
                    color={preferredDriverBookingId === rebookQuery.data.booking.id ? theme.colors.onPrimary : theme.colors.primary}
                  />
                  <View style={{ flex: 1 }}>
                    <Text variant="label" tone="brand" style={preferredDriverBookingId === rebookQuery.data.booking.id ? { color: theme.colors.onPrimary } : undefined}>Request {rebookQuery.data.booking.driver?.fullName ?? 'the same driver'} first</Text>
                    <Text variant="caption" tone="muted" style={preferredDriverBookingId === rebookQuery.data.booking.id ? { color: theme.colors.onPrimary } : undefined}>We’ll search for another eligible driver if they’re unavailable.</Text>
                  </View>
                </Pressable>
              ) : (
                <Text variant="caption" tone="muted">This trip had no assigned driver. We’ll find an available driver for the repeat booking.</Text>
              )}
            </Card>
          ) : (
            <Card tone="inset" style={{ gap: theme.spacing.xs }}>
              <Text variant="label" tone="warning">This trip can’t be repeated yet</Text>
              <Text variant="caption" tone="muted">Choose a completed trip from your Trips list.</Text>
            </Card>
          )
        ) : null}

        <QuickTripTemplates />
        <View style={{ gap: theme.spacing.xs }}>
          <Text variant="overline" tone="primary">YOUR DRIVX JOURNEY</Text>
          <Text variant="heading" tone="brand">Choose your service</Text>
          <Text variant="caption" tone="muted">Select a trip type, then add your pickup and destination.</Text>
        </View>

        <View style={{ flexDirection: 'row', flexWrap: compactModes ? 'wrap' : 'nowrap', gap: modeGap, padding: 5, borderRadius: theme.radius.xl, backgroundColor: theme.colors.surfaceMuted, borderWidth: 1, borderColor: theme.colors.border }}>
          {modeSegments.map((mode) => {
            const enabledInCatalogue = visibleServiceIds.includes(mode.serviceId);
            const modeService = services.find((row) => row.id === mode.serviceId) ?? null;
            const modeOffersRoundTrip = (modeService?.roundTripTiers?.length ?? 0) > 0;
            const disabled = !enabledInCatalogue || (mode.key === 'round_trip' && services.length > 0 && !modeOffersRoundTrip);
            const selected = mode.key === 'outstation'
              ? serviceTypeId === mode.serviceId || (!serviceTypeId && selectedMode === mode.key)
              : serviceTypeId === mode.serviceId && direction === mode.direction || (!serviceTypeId && selectedMode === mode.key);
            const reason = unavailableById.get(mode.serviceId)?.reason;
            return (
              <Pressable
                key={mode.key}
                accessibilityRole="tab"
                accessibilityState={{ selected, disabled }}
                accessibilityLabel={reason ? `${mode.title}. ${reason}` : mode.title}
                disabled={disabled}
                onHoverIn={() => setHoveredMode(mode.key)}
                onHoverOut={() => setHoveredMode((current) => current === mode.key ? null : current)}
                onPress={() => {
                  setServiceTypeId(mode.serviceId);
                  // Outstation has its own nested direction switch. Reopening
                  // that tab keeps the current outstation choice; entering it
                  // from another service starts with one-way.
                  setDirection((current) => mode.key === 'outstation' && serviceTypeId === mode.serviceId
                    ? current
                    : mode.direction);
                  setTierId(null);
                }}
                style={({ pressed }) => ({
                  flexGrow: 1,
                  flexShrink: 1,
                  flexBasis: compactModes ? '46%' : 0,
                  minWidth: 0,
                  minHeight: compactModes ? 54 : 78,
                  flexDirection: compactModes ? 'row' : 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingHorizontal: compactModes ? 6 : 3,
                  paddingVertical: 8,
                  borderRadius: theme.radius.lg,
                  backgroundColor: selected
                    ? theme.colors.surfaceBrand
                    : hoveredMode === mode.key && !disabled
                      ? theme.colors.primary
                      : 'transparent',
                  borderWidth: selected ? 1 : 1,
                  borderColor: selected
                    ? theme.colors.surfaceBrand
                    : hoveredMode === mode.key && !disabled
                      ? theme.colors.primary
                      : 'transparent',
                  opacity: disabled ? 0.48 : pressed ? 0.82 : 1,
                  transform: [{ translateY: hoveredMode === mode.key && !disabled ? -2 : 0 }],
                  ...(selected ? { shadowColor: '#111113', shadowOpacity: 0.14, shadowRadius: 9, shadowOffset: { width: 0, height: 4 }, elevation: 3 } : {}),
                })}
              >
                <View style={{ width: 31, height: 31, borderRadius: 11, backgroundColor: selected ? 'rgba(255,255,255,0.12)' : theme.colors.primary, alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name={mode.icon} size={17} color={theme.colors.onPrimary} />
                </View>
                <Text variant="caption" tone={selected ? 'default' : disabled ? 'faint' : 'brand'} style={{ flexShrink: 1, color: selected || hoveredMode === mode.key ? theme.colors.onPrimary : undefined, fontWeight: selected ? '700' : '600' }}>{mode.title}</Text>
                {selected && !compactModes ? <View style={{ position: 'absolute', bottom: 4, width: 20, height: 2, borderRadius: 2, backgroundColor: theme.colors.primary }} /> : null}
              </Pressable>
            );
          })}
        </View>

        {selectedMode === 'outstation' ? (
          <Card style={{ gap: theme.spacing.sm, padding: theme.spacing.md, borderColor: theme.colors.border }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs }}>
              <Ionicons name="map-outline" size={17} color={theme.colors.primary} />
              <Text variant="label" tone="brand">Outstation trip type</Text>
            </View>
            <View style={{ flexDirection: 'row', gap: theme.spacing.xs, padding: 4, borderRadius: theme.radius.lg, backgroundColor: theme.colors.surfaceMuted }}>
              {([
                { tripDirection: 'one_way' as const, title: 'One way', icon: 'arrow-forward-outline' as const },
                { tripDirection: 'round_trip' as const, title: 'Round trip', icon: 'git-compare-outline' as const },
              ]).map((choice) => {
                const disabled = !visibleServiceIds.includes('chauffeur_outstation') ||
                  (choice.tripDirection === 'round_trip' && services.length > 0 && !outstationOffersRoundTrip);
                const selected = direction === choice.tripDirection;
                return (
                  <Pressable
                    key={choice.tripDirection}
                    accessibilityRole="tab"
                    accessibilityState={{ selected, disabled }}
                    accessibilityLabel={choice.title}
                    disabled={disabled}
                    onPress={() => {
                      setServiceTypeId('chauffeur_outstation');
                      setDirection(choice.tripDirection);
                      setTierId(null);
                    }}
                    style={({ pressed }) => ({
                      flex: 1,
                      minHeight: 46,
                      borderRadius: theme.radius.md,
                      paddingHorizontal: theme.spacing.sm,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: theme.spacing.xs,
                      backgroundColor: selected ? theme.colors.surface : 'transparent',
                      borderWidth: selected ? 1 : 0,
                      borderColor: theme.colors.border,
                      opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
                    })}
                  >
                    <Ionicons name={choice.icon} size={16} color={selected ? theme.colors.primaryInk : theme.colors.textMuted} />
                    <Text variant="label" tone={selected ? 'brand' : disabled ? 'faint' : 'muted'}>{choice.title}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text variant="caption" tone="muted">
              {direction === 'round_trip'
                ? 'Day-based outstation packages. Kilometres are not billed separately.'
                : 'Choose an outstation kilometre package. Extra distance uses the outstation rate.'}
            </Text>
            {services.length > 0 && !outstationOffersRoundTrip ? (
              <Text variant="caption" tone="warning">Outstation round-trip packages are not enabled yet. Ask an admin to attach the outstation day-rate chart.</Text>
            ) : null}
          </Card>
        ) : null}

        <View style={{ minHeight: 30, marginTop: -theme.spacing.sm, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs, paddingHorizontal: theme.spacing.xs }}>
          <Ionicons name="sparkles-outline" size={14} color={theme.colors.primary} />
          <Text variant="caption" tone="muted" numberOfLines={2} style={{ flex: 1 }}>
            {(() => {
              const current = modeSegments.find((mode) => mode.key === selectedMode);
              const currentService = current ? unavailableById.get(current.serviceId) : undefined;
              const currentModeService = current ? services.find((row) => row.id === current.serviceId) : null;
              const currentDisabled = current && (!visibleServiceIds.includes(current.serviceId) || (current.key === 'round_trip' && services.length > 0 && !(currentModeService?.roundTripTiers?.length)) || (current.key === 'outstation' && direction === 'round_trip' && services.length > 0 && !outstationOffersRoundTrip));
              return currentDisabled
                ? currentService?.reason ?? `${current?.title ?? 'This trip'} is temporarily unavailable.`
                : `${current?.description ?? 'Choose a trip'} · clear fare details before you confirm.`;
            })()}
          </Text>
        </View>

        <View style={{ gap: theme.spacing.sm }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text variant="heading" tone="brand" style={{ flexShrink: 1, marginRight: theme.spacing.sm }}>Where do you want to go?</Text>
            {service ? <Tag label={service.driversOnline > 0 ? `${service.driversOnline} NEARBY` : 'LIVE AVAILABILITY'} tone={service.driversOnline > 0 ? 'success' : 'neutral'} /> : null}
          </View>
          <View style={{ gap: theme.spacing.xs }}>
            {(selectedMode === 'daily'
              ? ([['pickup', pickupName, 'Pickup']] as const)
              : ([['pickup', pickupName, 'Pickup'], ['dropoff', destinationName, 'Where to?']] as const)
            ).map(([end, value, fallback]) => (
              <Pressable
                key={end}
                accessibilityRole="button"
                accessibilityLabel={`${end === 'pickup' ? 'Set pickup' : 'Set destination'}: ${value}`}
                disabled={end === 'dropoff' && tripDirection === 'round_trip'}
                onPress={() => setPicking(end)}
                style={({ pressed }) => ({
                  minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10,
                  borderRadius: theme.radius.md, paddingHorizontal: 14,
                  backgroundColor: theme.colors.surface, opacity: pressed ? 0.82 : 1,
                  borderWidth: 1, borderColor: theme.colors.border,
                })}
              >
                <Marker kind={end} />
                <Text variant="bodyStrong" style={{ flex: 1, minWidth: 0 }}>{value === 'Choose pickup' || value === 'Choose drop-off' ? fallback : value}</Text>
                {end === 'dropoff' && tripDirection === 'round_trip'
                  ? <Ionicons name="return-down-back-outline" size={18} color={theme.colors.textBrand} />
                  : <Ionicons name="search-outline" size={18} color={theme.colors.textBrand} />}
              </Pressable>
            ))}
          </View>
          <View style={{ height: wide ? 360 : 250, borderRadius: theme.radius.xl, overflow: 'hidden', position: 'relative', borderWidth: 1, borderColor: theme.colors.border }}>
            <TripMapPanel pickup={pickup} destination={selectedMode === 'daily' ? null : destination} title={pickup && destination ? 'Your route' : 'Gurugram map'} height={wide ? 360 : 250} compact />
            {selectedMode !== 'daily' && pickup && destination ? (
              <View style={{ position: 'absolute', right: 12, bottom: 12, backgroundColor: theme.colors.surface, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: theme.colors.border }}>
                <Text variant="caption" tone="brand">Route ready · live fare below</Text>
              </View>
            ) : null}
          </View>
        </View>

        <View
          style={{ gap: theme.spacing.lg }}
          >
            <View
              style={{
                // In the stacked layout the row's main axis is vertical and its
                // height is whatever the content needs, so a zero flex basis
                // would collapse both columns to nothing and let them overlap.
                width: '100%',
                minWidth: 0,
                gap: theme.spacing.lg,
              }}
            >
              <SectionCard
                title="Vehicle details"
                icon={<Ionicons name="car-outline" size={16} color={theme.colors.onPrimary} />}
              >
                <Text variant="caption" tone="muted">Tell your driver which car to expect.</Text>
                <TextInput
                  accessibilityLabel="Car make and model"
                  placeholder="Make and model · e.g. Honda City"
                  placeholderTextColor={theme.colors.textFaint}
                  value={vehicleDescription}
                  onChangeText={setVehicleDescription}
                  maxLength={80}
                  returnKeyType="done"
                  style={{
                    minHeight: 48, borderWidth: 1, borderColor: theme.colors.border,
                    borderRadius: theme.radius.md, paddingHorizontal: theme.spacing.md,
                    color: theme.colors.text, backgroundColor: theme.colors.surface,
                  }}
                />
                <Text variant="label" tone="muted">Car type</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.xs }}>
                  {CAR_OPTIONS.map((option) => (
                    <Chip key={option.id} title={option.title} selected={carType === option.id} onPress={() => setCarType(option.id)} />
                  ))}
                </View>
                <Text variant="label" tone="muted">Transmission</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.xs }}>
                  {TRANSMISSION_OPTIONS.map((option) => (
                    <Chip key={option.id} title={option.title} selected={transmission === option.id} onPress={() => setTransmission(option.id)} />
                  ))}
                </View>
              </SectionCard>

              <SectionCard
                title="Trip itinerary"
                icon={<Ionicons name="location" size={16} color={theme.colors.onPrimary} />}
                action={tripDirection === 'round_trip' ? undefined :
                  <HeaderAction
                    label="Swap"
                    icon="swap-horizontal"
                    disabled={pickup === null || destination === null}
                    onPress={() => {
                      // Swap the resolved addresses, not the pickers: after a
                      // swap both ends are whatever the customer was looking at,
                      // whether that came from search, GPS or a saved place.
                      if (pickup === null || destination === null) return;
                      setPickupPicked({ place: destination, name: destinationName, key: `swapped-${effectiveDestinationId}` });
                      setDestinationPicked({ place: pickup, name: pickupName, key: `swapped-${effectivePickupId}` });
                    }}
                  />
                }
                footer={
                  samePlace ? (
                    <Text variant="caption" tone="warning">
                      Pickup and drop-off are the same place. Choose a different destination.
                    </Text>
                  ) : null
                }
              >
                {selectedMode === 'daily' ? (
                  <View style={{ gap: theme.spacing.xs }}>
                    <Text variant="caption" tone="faint">A verified driver uses your own car for local stops during the selected duty package. The package includes the hours and kilometres shown below; extra km and overtime are charged at the displayed rates.</Text>
                    <TextInput
                      accessibilityLabel="Daily duty stops or instructions"
                      placeholder="Optional stops or driver instructions"
                      placeholderTextColor={theme.colors.textFaint}
                      value={dailyInstructions}
                      onChangeText={setDailyInstructions}
                      maxLength={280}
                      multiline
                      textAlignVertical="top"
                      style={{ minHeight: 78, borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.md, paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm, color: theme.colors.text, backgroundColor: theme.colors.surface }}
                    />
                    <Text variant="caption" tone="faint">Optional · up to 280 characters</Text>
                  </View>
                ) : tripDirection === 'round_trip' ? (
                  <Text variant="caption" tone="faint">
                    {service?.id === 'chauffeur_outstation'
                      ? 'This outstation round trip returns to pickup. Select a day package; kilometres are not billed separately. The customer arranges the driver’s meals.'
                      : 'The driver returns you to pickup. Fare is time-based; distance is not charged separately.'}
                  </Text>
                ) : service?.id === 'chauffeur_outstation' ? (
                  <Text variant="caption" tone="faint">
                    Outstation one-way packages follow the listed rates through 3,000 km; distance beyond the selected package is ₹10/km. A one-time night charge applies when scheduled pickup is between 10 PM and 6 AM, or the map-estimated trip overlaps those hours. The customer arranges the driver’s meals.
                  </Text>
                ) : null}

                {selectedMode !== 'daily' && tripDirection === 'one_way' ? <View style={{ gap: theme.spacing.xs }}>
                  {stops.map((stop, index) => <View key={stop.key + index} style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
                    <View style={{ flex: 1 }}><Text variant="caption" tone="muted">Stop {index + 1}</Text>
                      <Text variant="bodyStrong" numberOfLines={2}>{stop.name}</Text></View>
                    <Button label="Remove" size="sm" appearance="secondary" onPress={() => setStops((items) => items.filter((_, i) => i !== index))} />
                  </View>)}
                  {stops.length < 2 ? <Button label="Add a stop" appearance="secondary" onPress={() => setPicking('stop')} /> : null}
                </View> : null}

                <View style={{ flexDirection: wide ? 'row' : 'column', gap: theme.spacing.sm }}>
                  <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                    <SelectBox
                      label="Pickup date & time"
                      value={startLabel}
                      valueNumberOfLines={0}
                      valueSize="prominent"
                      outlined
                      style={{ minHeight: 72 }}
                      icon={<Ionicons name="calendar-outline" size={16} color={theme.colors.primary} />}
                      expanded={pickupTimeOpen}
                      disabled={service?.allowsScheduling === false}
                      onPress={() => {
                        setOpenBox(null);
                        setPickupTimeOpen(true);
                      }}
                      trailing={
                        <Ionicons
                          name={pickupTimeOpen ? 'chevron-up' : 'chevron-down'}
                          size={15}
                          color={theme.colors.textMuted}
                        />
                      }
                    />
                  </View>
                  <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
                    <SelectBox
                      label={selectedMode === 'daily' ? 'Daily package' : tripDirection === 'round_trip' ? service?.id === 'chauffeur_outstation' ? 'Package days' : 'Package hours' : 'Rental duration'}
                      value={
                        chosenTier
                          ? tripDirection === 'round_trip'
                            ? service?.id === 'chauffeur_outstation'
                              ? `${Math.max(1, Math.round(chosenTier.hours / 24))} ${Math.round(chosenTier.hours / 24) === 1 ? 'day' : 'days'} · ${money(chosenTier.packagePricePaise)}`
                              : `${chosenTier.hours} ${chosenTier.hours === 1 ? 'hour' : 'hours'}${selectedMode === 'daily' ? ` · ${chosenTier.includedKilometers} km included` : ''} · ${money(chosenTier.packagePricePaise)}`
                            : `${chosenTier.hours} hours (${chosenTier.includedKilometers} km included)`
                          : 'By distance'
                      }
                      valueNumberOfLines={0}
                      valueSize="prominent"
                      outlined
                      style={{ minHeight: 72 }}
                      icon={<Ionicons name="time-outline" size={16} color={theme.colors.primary} />}
                      expanded={openBox === 'duration'}
                      disabled={tiers.length === 0}
                      onPress={() => setOpenBox(openBox === 'duration' ? null : 'duration')}
                      trailing={
                        tiers.length > 0 ? (
                          <Ionicons
                            name={openBox === 'duration' ? 'chevron-up' : 'chevron-down'}
                            size={15}
                            color={theme.colors.textMuted}
                          />
                        ) : null
                      }
                    />
                  </View>
                </View>

                {openBox === 'duration' && tiers.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm }}>
                    {tiers.map((tier) => (
                      <Chip
                        key={tier.id}
                        title={tripDirection === 'round_trip'
                          ? `${tier.label}${selectedMode === 'daily' ? ` · ${tier.includedKilometers} km` : ''} · ${money(tier.packagePricePaise)}`
                          : `${tier.label} · ${tier.includedKilometers} km · ${money(tier.packagePricePaise)}`}
                        selected={packageTierId === tier.id}
                        onPress={() => {
                          setTierId(tier.id);
                          setOpenBox(null);
                        }}
                      />
                    ))}
                  </View>
                ) : null}

                {scheduledForMs !== null ? (
                  <Text variant="caption" tone="muted">
                    Departing {dateTime(scheduledForMs)}.
                  </Text>
                ) : null}
              </SectionCard>

              <SectionCard
                title="DrivX fare estimate"
                icon={<Ionicons name="receipt-outline" size={16} color={theme.colors.onPrimary} />}
                action={
                  breakdown ? (
                    <HeaderAction
                      label={showFareDetails ? 'Hide details' : 'Fare details'}
                      icon={showFareDetails ? 'chevron-up' : 'chevron-down'}
                      onPress={() => setShowFareDetails((open) => !open)}
                    />
                  ) : null
                }
                footer={
                  <View style={{ gap: theme.spacing.sm }}>
                    {rewardCheckout ? (
                      <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                        <Text variant="label" tone="brand">DrivX Rewards</Text>
                        <Text variant="caption" tone="muted">Available: {money(rewardCheckout.walletPaise)} wallet credit · {rewardCheckout.milesPoints} Miles (100 Miles = ₹20)</Text>
                        <TextInput
                          value={couponCode}
                          onChangeText={(value) => {
                            setCouponCode(value.toUpperCase());
                            setCouponPreview(null);
                            setCouponPreviewError(null);
                          }}
                          placeholder="Enter coupon code"
                          autoCapitalize="characters"
                          accessibilityLabel="Coupon code"
                          style={{ minHeight: 44, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, paddingHorizontal: 12, color: theme.colors.text }}
                        />
                        {activeCoupon ? (
                          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: theme.spacing.sm }}>
                            <Text variant="caption" tone="success">
                              {activeCoupon.couponCode} applied · save {money(activeCoupon.discountPaise)}
                            </Text>
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => { setCouponCode(''); setCouponPreview(null); setCouponPreviewError(null); }}
                              hitSlop={8}
                            >
                              <Text variant="caption" tone="primary">Remove</Text>
                            </Pressable>
                          </View>
                        ) : (
                          <Button
                            label="Apply coupon"
                            appearance="secondary"
                            onPress={async () => {
                              if (!service || !pickup || !destination || !normalizedCouponCode) {
                                setCouponPreviewError('Enter a coupon code and add pickup and destination first.');
                                return;
                              }
                              setCouponPreviewPendingIdentity(identity);
                              setCouponPreviewError(null);
                              setCouponPreview(null);
                              try {
                                const result = await callFunction<{
                                  serviceTypeId: ServiceTypeId;
                                  tripDirection: TripDirection;
                                  pickup: Place;
                                  destination: Place;
                                  stops?: Place[];
                                  scheduledForMs: number | null;
                                  packageTierId: string | null;
                                  couponCode: string;
                                }, {
                                  couponCode: string;
                                  baseFarePaise: number;
                                  discountPaise: number;
                                  customerPayablePaise: number;
                                  currency: 'INR';
                                }>(firebase(), 'previewCoupon', {
                                  serviceTypeId: service.id,
                                  tripDirection,
                                  pickup,
                                  destination,
                                  stops: activeStops,
                                  scheduledForMs,
                                  packageTierId,
                                  couponCode: normalizedCouponCode,
                                });
                                setCouponPreview({ identity, ...result });
                              } catch (error) {
                                setCouponPreviewError(error instanceof Error ? error.message : 'Could not apply this coupon.');
                              } finally {
                                setCouponPreviewPendingIdentity((pendingIdentity) => pendingIdentity === identity ? null : pendingIdentity);
                              }
                            }}
                            disabled={!normalizedCouponCode || !pickup || !destination || couponPreviewBusy}
                            loading={couponPreviewBusy}
                            fullWidth
                          />
                        )}
                        {!activeCoupon ? (
                          <Text variant="caption" tone="muted">Apply a coupon to preview the reduced fare. The server validates it before you confirm the ride.</Text>
                        ) : null}
                        {couponPreviewError ? (
                          <Text variant="caption" tone="danger" accessibilityRole="alert">{couponPreviewError}</Text>
                        ) : null}
                        {activeCoupon ? (
                          <Text variant="caption" tone="muted">
                            Fare {money(activeCoupon.baseFarePaise)} − coupon {money(activeCoupon.discountPaise)} = {money(activeCoupon.customerPayablePaise)} before wallet or Miles.
                          </Text>
                        ) : null}
                        {rewardCheckout.walletPaise > 0 ? <Pressable onPress={() => setUseWallet((v) => !v)}><Text variant="caption" tone={useWallet ? 'success' : 'primary'}>{useWallet ? '✓ ' : '○ '}Use wallet credit up to {money(rewardCheckout.walletPaise)}</Text></Pressable> : null}
                        {rewardCheckout.milesPoints > 0 ? <Pressable onPress={() => setUseMiles((v) => !v)}><Text variant="caption" tone={useMiles ? 'success' : 'primary'}>{useMiles ? '✓ ' : '○ '}Use {rewardCheckout.milesPoints} available Miles</Text></Pressable> : null}
                        <Text variant="caption" tone="faint">The server checks this coupon again when you confirm. Nothing is charged until your ride is completed.</Text>
                      </Card>
                    ) : rewardsLoadError ? (
                      <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                        <Text variant="label" tone="brand">DrivX Rewards</Text>
                        <Text variant="caption" tone="danger" accessibilityRole="alert">Could not load your wallet and Miles right now.</Text>
                        <Button label="Retry rewards" appearance="secondary" onPress={() => setRewardsReload((value) => value + 1)} />
                      </Card>
                    ) : user ? (
                      <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                        <Text variant="label" tone="brand">DrivX Rewards</Text>
                        <Text variant="caption" tone="muted">Loading your wallet and Miles…</Text>
                      </Card>
                    ) : null}
                    {breakdown ? (
                      <Text variant="caption" tone={quoteExpired ? 'danger' : 'faint'}>
                        {quoteExpired
                          ? `This price lapsed at ${dateTime(breakdown.expiresAtMs)}. Refresh before confirming.`
                          : `Valid until ${dateTime(breakdown.expiresAtMs)}.`}
                      </Text>
                    ) : (
                      <Text variant="caption" tone="muted">
                        Add both places to see the fare.
                      </Text>
                    )}
                    {businessAccount ? <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: useBusiness }}
                        onPress={() => { setUseBusiness(!useBusiness); setGstDetailsError(null); }}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, minHeight: 48 }}>
                        <Ionicons name={useBusiness ? 'checkbox' : 'square-outline'} size={24} color={theme.colors.primary} />
                        <View style={{ flex: 1 }}><Text variant="bodyStrong">Book for {businessAccount.name}</Text>
                          <Text variant="caption" tone="muted">GSTIN {businessAccount.gstin} · Estimate limit {money(businessAccount.maxBookingPaise)}</Text></View>
                      </Pressable>
                    </Card> : null}
                    {!useBusiness || !businessAccount ? <Card tone="inset" style={{ gap: theme.spacing.sm, padding: theme.spacing.md }}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: gstDetailsOpen }}
                        onPress={() => { setGstDetailsOpen((open) => !open); setGstDetailsError(null); }}
                        style={{ minHeight: 48, gap: theme.spacing.xs }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
                          <View style={{ width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.primarySoft }}>
                            <Ionicons name="receipt-outline" size={20} color={theme.colors.onPrimary} />
                          </View>
                          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                            <Text variant="label" tone="brand">Business invoice details</Text>
                            {!compactModes ? <Text variant="caption" tone="muted">Optional · Add a GSTIN for your business invoice.</Text> : null}
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                            <Text variant="caption" tone="brand">{gstDetailsOpen ? 'Hide' : 'Add'}</Text>
                            <Ionicons name={gstDetailsOpen ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.primary} />
                          </View>
                        </View>
                        {compactModes ? <Text variant="caption" tone="muted">Optional · Add a GSTIN for your business invoice.</Text> : null}
                      </Pressable>
                      {gstDetailsOpen ? <View style={{ gap: theme.spacing.sm }}>
                        <View style={{ gap: 6 }}>
                          <Text variant="caption" tone="muted">Registered business name</Text>
                          <TextInput value={gstBusinessName} onChangeText={setGstBusinessName} placeholder="e.g. Acme Private Limited" placeholderTextColor={theme.colors.textFaint} accessibilityLabel="GST invoice business name" autoCapitalize="words" maxLength={120} style={{ minHeight: 50, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 14, paddingHorizontal: 14, backgroundColor: theme.colors.surface, color: theme.colors.text }} />
                        </View>
                        <View style={{ gap: 6 }}>
                          <Text variant="caption" tone="muted">GSTIN</Text>
                          <TextInput value={gstin} onChangeText={(value) => setGstin(value.toUpperCase().replace(/\s/g, ''))} placeholder="15-character GSTIN" placeholderTextColor={theme.colors.textFaint} accessibilityLabel="Customer GSTIN" autoCapitalize="characters" autoCorrect={false} maxLength={15} style={{ minHeight: 50, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 14, paddingHorizontal: 14, backgroundColor: theme.colors.surface, color: theme.colors.text, letterSpacing: 0.5 }} />
                        </View>
                        <Text variant="caption" tone="faint">We’ll print these details on your trip invoice. Leave both blank for a personal invoice; enter both to continue.</Text>
                        {gstDetailsError ? <Text variant="caption" tone="danger" accessibilityRole="alert">{gstDetailsError}</Text> : null}
                      </View> : null}
                    </Card> : null}
                    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: conditionOptIn }}
                      onPress={() => setConditionOptIn((v) => !v)}
                      style={{ minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
                      <Ionicons name={conditionOptIn ? 'checkbox' : 'square-outline'} size={23} color={theme.colors.primary} />
                      <View style={{ flex: 1 }}><Text variant="bodyStrong">Optional car condition report</Text>
                        <Text variant="caption" tone="muted">Allow the driver to add pickup and drop-off photos for this trip. Visible to you, the driver and DrivX staff for up to 30 days.</Text></View>
                    </Pressable>
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: whatsappUpdatesOptIn }}
                      onPress={() => setWhatsappUpdatesOptIn((checked) => !checked)}
                      style={{ minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, paddingHorizontal: theme.spacing.sm, paddingVertical: theme.spacing.xs }}
                    >
                      <View style={{ width: 22, height: 22, borderRadius: 7, borderWidth: 1.5, borderColor: whatsappUpdatesOptIn ? theme.colors.primary : theme.colors.border, backgroundColor: whatsappUpdatesOptIn ? theme.colors.primary : theme.colors.surface, alignItems: 'center', justifyContent: 'center' }}>
                        {whatsappUpdatesOptIn ? <Ionicons name="checkmark" size={16} color={theme.colors.textOnBrand} /> : null}
                      </View>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text variant="label">Booking updates and trip PDFs on WhatsApp</Text>
                        <Text variant="caption" tone="muted">Optional for this booking: driver/pickup updates and booking or invoice PDFs go to your DrivX number. Promotions are separate.</Text>
                      </View>
                    </Pressable>
                    {startTooSoon ? (
                      <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                        <Text variant="label" tone="danger" accessibilityRole="alert">Pickup time is too soon</Text>
                        <Text variant="caption" tone="muted">
                          A driver needs at least {MIN_LEAD_MS / 60_000} minutes’ notice. Move the pickup later to continue.
                        </Text>
                        <Button
                          label={`Use next available time · ${dateTime(nextPickupAtMs)}`}
                          appearance="secondary"
                          size="sm"
                          onPress={chooseNextAvailablePickup}
                        />
                      </Card>
                    ) : scheduleNotice ? (
                      <Card tone="inset">
                        <Text variant="caption" tone="warning" accessibilityRole="alert">{scheduleNotice}</Text>
                      </Card>
                    ) : null}
                    <Button
                      label="Confirm DrivX ride"
                      onPress={() => {
                        if (pickupTimeNeedsMoreNotice(scheduledForMs, Date.now())) {
                          chooseNextAvailablePickup();
                          setScheduleNotice('Your selected pickup moved inside the 30-minute notice window. We set the next available time; please review it before confirming.');
                          return;
                        }
                        if (!service || !pickup || !destination) return;
                        const cleanBusinessName = gstBusinessName.trim();
                        const cleanGstin = gstin.trim().toUpperCase();
                        const hasTaxDetails = !(useBusiness && businessAccount) && (cleanBusinessName.length > 0 || cleanGstin.length > 0);
                        if (hasTaxDetails && (!cleanBusinessName || !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanGstin))) {
                          setGstDetailsOpen(true);
                          setGstDetailsError('Enter both a business name and a valid 15-character GSTIN, or leave both empty.');
                          return;
                        }
                        trackBookingFunnel(idempotencyKey, 'submitted', service.id);
                        booking.mutate(
                          {
                            pickup,
                            destination,
                            stops: activeStops,
                            serviceTypeId: service.id,
                            tripDirection,
                            preferences: {
                              transmission,
                              carType,
                              vehicleDescription: vehicleDescription.trim() || undefined,
                              notes: selectedMode === 'daily' ? dailyInstructions.trim() || null : null,
                            },
                            scheduledForMs,
                            packageTierId,
                            couponCode: activeCoupon?.couponCode,
                            redeemWalletPaise: useWallet ? (rewardCheckout?.walletPaise ?? 0) : 0,
                            redeemMilesPoints: useMiles ? (rewardCheckout?.milesPoints ?? 0) : 0,
                            whatsappUpdatesOptIn,
                            conditionReportOptIn: conditionOptIn,
                            ...(preferredDriverBookingId ? { preferredDriverBookingId } : {}),
                            ...(useBusiness && businessAccount ? { businessAccountId: businessAccount.id } : {}),
                            ...(hasTaxDetails ? { customerTaxDetails: { businessName: cleanBusinessName, gstin: cleanGstin } } : {}),
                            idempotencyKey,
                          },
                          {
                            // The trip screen is the confirmation: it already shows
                            // the reference, the status and the stored fare, so the
                            // composer keeps nothing of a finished booking behind.
                            onSuccess: (outcome) => {
                              if (!outcome.ok) {
                                trackBookingFunnel(idempotencyKey, 'submit_failed', service.id, undefined, outcome.error);
                                return;
                              }
                              const { bookingId } = outcome.result;
                              trackBookingFunnel(idempotencyKey, 'confirmed', service.id, bookingId);
                              booking.reset();
                              setIdempotencyKey(newIdempotencyKey());
                              router.push(`/(customer)/trips/${bookingId}`);
                            },
                            onError: (error) => trackBookingFunnel(idempotencyKey, 'submit_failed', service.id, undefined, error),
                          },
                        );
                      }}
                      disabled={
                        !breakdown ||
                        quoteExpired ||
                        samePlace ||
                        startTooSoon ||
                        booking.isPending ||
                        couponPreviewBusy ||
                        (normalizedCouponCode.length > 0 && !activeCoupon) ||
                        // Held until the customer acknowledges the new number: a
                        // price they have not seen is a price they have not agreed to.
                        priceChange !== null
                      }
                      loading={booking.isPending}
                      fullWidth
                      style={{ minHeight: theme.sizing.buttonLg }}
                    />
                    <Text variant="caption" tone="muted">
                      {breakdown
                        ? `Total includes ${money(breakdown.taxPaise)} tax${activeCoupon ? ` · coupon saves ${money(activeCoupon.discountPaise)}` : ''}. Nothing is charged now.`
                        : 'Nothing is charged now.'}
                    </Text>
                  </View>
                }
              >
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: theme.spacing.md }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text variant="fare" tone="brand">
                      {displayedPayablePaise !== null ? money(displayedPayablePaise) : '—'}
                    </Text>
                  </View>
                  {service ? (
                    <Tag
                      label={service.driversOnline > 0 ? `${service.driversOnline} NEARBY` : 'NONE ONLINE'}
                      tone={service.driversOnline > 0 ? 'success' : 'neutral'}
                      dot={service.driversOnline > 0}
                    />
                  ) : null}
                </View>

                <Text variant="caption" tone="muted">
                  {breakdown
                    ? `Includes ${money(breakdown.taxPaise)} GST · ${waitingSummary}`
                    : waitingSummary}
                </Text>

                {service ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowTerms(true)}
                    hitSlop={8}
                    style={({ pressed }) => [
                      {
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: theme.spacing.xxs,
                        alignSelf: 'flex-start',
                        opacity: pressed ? 0.6 : 1,
                      },
                    ]}
                  >
                    <Ionicons
                      name="information-circle-outline"
                      size={15}
                      color={theme.colors.primaryInk}
                    />
                    <Text variant="label" tone="primary">
                      Price rules and what to know
                    </Text>
                  </Pressable>
                ) : null}

                {quote.isFetching ? (
                  <Text variant="caption" tone="muted">
                    Pricing this trip…
                  </Text>
                ) : null}

                {outcome?.failed ? (
                  <View style={{ gap: theme.spacing.xxs }}>
                    <StatusPill label={`Refused · ${outcome.error.code}`} tone="warning" />
                    <Text variant="caption" tone="warning">
                      {outcome.error.message}
                    </Text>
                  </View>
                ) : null}

                {showFareDetails && breakdown ? (
                  <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                    {breakdown.items.map((item) => (
                      <View
                        key={`${item.key}-${item.label}`}
                        style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.sm }}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text variant="caption">{item.label}</Text>
                          {item.detail ? (
                            <Text variant="caption" tone="faint">
                              {item.detail}
                            </Text>
                          ) : null}
                        </View>
                        <Text variant="caption" tone={item.amountPaise < 0 ? 'success' : 'default'}>
                          {money(item.amountPaise)}
                        </Text>
                      </View>
                    ))}
                    <Divider size="sm" />
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text variant="label" tone="muted">
                        Subtotal
                      </Text>
                      <Text variant="label">{money(breakdown.subtotalPaise)}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text variant="label" tone="muted">
                        tax
                      </Text>
                      <Text variant="label">{money(breakdown.taxPaise)}</Text>
                    </View>
                    {activeCoupon ? (
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text variant="label" tone="success">Coupon · {activeCoupon.couponCode}</Text>
                        <Text variant="label" tone="success">−{money(activeCoupon.discountPaise)}</Text>
                      </View>
                    ) : null}
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text variant="subheading" tone="brand">
                        {activeCoupon ? 'You pay' : 'Total'}
                      </Text>
                      <Text variant="subheading" tone="brand">
                        {money(displayedPayablePaise ?? breakdown.totalPaise)}
                      </Text>
                    </View>
                  </Card>
                ) : null}

                {selectedMode !== 'daily' && outcome && !outcome.failed ? (
                  <Text variant="caption" tone="muted">
                    Route distance · {(outcome.quote.distanceMeters / 1000).toFixed(1)} km
                    {outcome.quote.durationSeconds !== null
                      ? ` · ${Math.round(outcome.quote.durationSeconds / 60)} min estimated driving`
                      : outcome.quote.distanceSource === 'haversine_fallback'
                        ? ' · straight-line estimate; final route is checked by the server'
                        : ''}
                  </Text>
                ) : null}

                {breakdown ? (
                  <Button
                    label="Refresh this price"
                    onPress={() => void quote.refetch()}
                    appearance={quoteExpired ? 'brand' : 'ghost'}
                    size="sm"
                    loading={quote.isFetching}
                  />
                ) : null}

              </SectionCard>

              {attempted && !attempted.ok ? (
                /* A refusal has to stay on the screen: the tap produced no booking,
                   and the customer needs the server's own reason, not a toast. */
                <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                  <StatusPill label={`Refused · ${attempted.error.code}`} tone="danger" />
                  <Text variant="caption" tone="danger">
                    {attempted.error.message}
                  </Text>
                  <Text variant="caption" tone="faint">
                    Nothing was booked and nothing was charged. Keep the same details and tap again —
                    the retry cannot create a second booking.
                  </Text>
                </Card>
              ) : booking.isError ? (
                /* A thrown mutation has no `data` to read a code from — an HTTP 500
                   from the functions emulator arrives this way. Without this branch
                   the tap silently does nothing. */
                <Card tone="inset" style={{ gap: theme.spacing.xs }}>
                  <StatusPill label="Booking failed" tone="danger" />
                  <Text variant="caption" tone="danger">
                    {booking.error instanceof Error
                      ? booking.error.message
                      : 'The booking request did not reach the backend.'}
                  </Text>
                  <Text variant="caption" tone="faint">
                    Nothing was booked. Tap again to retry.
                  </Text>
                </Card>
              ) : null}
            </View>

          </View>
      </Animated.View>

      {pickupTimeOpen ? (
        <PickupTimeWheelModal
          initialEpochMs={scheduledForMs}
          onClose={() => setPickupTimeOpen(false)}
          onConfirm={(next) => {
            chooseSlot(next);
            setPickupTimeOpen(false);
          }}
        />
      ) : null}

      <PricingSheet
        service={service}
        tripDirection={tripDirection}
        open={showTerms}
        onClose={() => setShowTerms(false)}
      />

      <Sheet
        open={picking !== null}
        title={picking === 'pickup' ? 'Choose pickup' : picking === 'stop' ? 'Choose a stop' : 'Choose destination'}
        subtitle="Search an address, use your location, or pick a saved place."
        onClose={() => setPicking(null)}
        label="Done"
      >
        {picking ? (
          <PlaceSearchPanel
            title={picking === 'pickup' ? 'Pickup address' : picking === 'stop' ? 'Stop address' : 'Destination address'}
            savedPlaces={places}
            pickedPlaceId={picking === 'pickup' ? effectivePickupId : picking === 'stop' ? null : effectiveDestinationId}
            onPick={(place, name, key) => {
              const picked = { place, name, key };
              if (picking === 'stop') {
                setStops((items) => items.length < 2 && !items.some((item) => item.key === key) ? [...items, picked] : items);
              } else if (picking === 'pickup') {
                setPickupPicked(picked);
                setPickupId(null);
              } else {
                setDestinationPicked(picked);
                setDestinationId(null);
              }
              setPicking(null);
            }}
            onOpenSavedPlaces={() => {
              setPicking(null);
              router.push('/(customer)/saved-places');
            }}
          />
        ) : null}
      </Sheet>

      <Sheet
        open={priceChange !== null}
        title="Price updated"
        subtitle="This trip was quoted again before you confirmed, and the total moved."
        onClose={() => setPriceChange(null)}
        label="Got it, continue"
      >
        {priceChange ? (
          <View style={{ gap: theme.spacing.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: theme.spacing.md }}>
              <Text variant="body" tone="muted" style={{ textDecorationLine: 'line-through' }}>
                {money(priceChange.fromPaise)}
              </Text>
              <Text variant="fare" tone="brand">
                {money(priceChange.toPaise)}
              </Text>
            </View>
            <Text
              variant="caption"
              tone={priceChange.toPaise > priceChange.fromPaise ? 'warning' : 'success'}
            >
              {priceChange.toPaise > priceChange.fromPaise
                ? `${money((priceChange.toPaise - priceChange.fromPaise) as MoneyPaise)} more than the price you were shown.`
                : `${money((priceChange.fromPaise - priceChange.toPaise) as MoneyPaise)} less than the price you were shown.`}
            </Text>
            {priceChange.changed.length > 0 ? (
              <Text variant="caption" tone="muted">
                What moved: {priceChange.changed.join(', ')}.
              </Text>
            ) : null}
            <Text variant="caption" tone="faint">
              Nothing is booked and nothing is charged until you tap Confirm DrivX ride.
            </Text>
          </View>
        ) : null}
      </Sheet>
    </Screen>
  );
}
