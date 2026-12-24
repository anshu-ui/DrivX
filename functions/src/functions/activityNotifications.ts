import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { REGION, WHATSAPP_ACCESS_TOKEN } from '../lib/config';
import { deliverInbox } from '../lib/notify';
import { retryWhatsAppTripUpdates } from '../lib/whatsappTripUpdates';
import {
  customerWhatsAppTripUpdate,
  driverWhatsAppTripUpdate,
  notifyWhatsAppBookingReceived,
  sendWhatsAppTripUpdate,
} from '../lib/whatsappTripUpdates';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function money(paise: unknown): string | null {
  const amount = Number(paise);
  return Number.isFinite(amount) && amount >= 0
    ? `₹${(amount / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : null;
}

function place(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  return text(data.label) ?? ([data.addressLine1, data.addressLine2, data.city, data.state]
    .map((part) => text(part))
    .filter((part): part is string => part !== null)
    .join(', ') || null);
}

function scheduledTime(value: unknown): string | null {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(timestamp));
}

/** Durable inbox + opted-in device push for the important booking lifecycle. */
export const notifyBookingCreated = onDocumentCreated(
  {
    region: REGION,
    document: 'bookings/{bookingId}',
    secrets: [WHATSAPP_ACCESS_TOKEN],
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
    retry: true,
  },
  async (event) => {
    const booking = event.data?.data();
    const uid = text(booking?.customerUid);
    if (!booking || !uid) return;
    const reference = text(booking.reference) ?? event.params.bookingId;
    const estimate = booking.estimate && typeof booking.estimate === 'object' ? booking.estimate as Record<string, unknown> : {};
    const rewards = booking.rewardSnapshot && typeof booking.rewardSnapshot === 'object' ? booking.rewardSnapshot as Record<string, unknown> : {};
    const total = money(rewards.customerPayablePaise ?? estimate.totalPaise);
    const coupon = text(rewards.couponCode);
    const details = [
      text(booking.serviceTypeName ?? booking.serviceTypeId)?.replaceAll('_', ' '),
      place(booking.pickup) ? `Pickup: ${place(booking.pickup)}` : null,
      place(booking.destination) ? `Drop: ${place(booking.destination)}` : null,
      scheduledTime(booking.scheduledForMs) ? `Pickup time: ${scheduledTime(booking.scheduledForMs)}` : null,
      total ? `Estimated total: ${total}${coupon ? ` · coupon ${coupon} applied` : ''}` : null,
    ].filter((part): part is string => part !== null).join('\n');
    await deliverInbox({
      uid,
      surface: 'customer',
      id: `booking_confirmed_${event.params.bookingId}`,
      type: 'booking_confirmed',
      title: 'Booking request received',
      body: `Booking ${reference} received and is being offered to available drivers.\n${details}\nWe’ll notify you when a driver accepts.`,
      pushBody: `Booking ${reference} received. Open DrivX to see your fare and trip details.`,
      route: `/trips/${event.params.bookingId}`,
      bookingId: event.params.bookingId,
    });
    await notifyWhatsAppBookingReceived(event.params.bookingId, booking as Record<string, unknown>);
  },
);

export const notifyBookingStateChanged = onDocumentUpdated(
  {
    region: REGION,
    document: 'bookings/{bookingId}',
    secrets: [WHATSAPP_ACCESS_TOKEN],
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
    retry: true,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;
    const statusChanged = before.status !== after.status;
    const assignmentChanged = before.assignedDriverUid !== after.assignedDriverUid;
    const beforeEta = before.driverEnRouteEta as { minutes?: unknown } | null;
    const afterEta = after.driverEnRouteEta as { minutes?: unknown; distanceMeters?: unknown } | null;
    const beforeEtaMinutes = Number(beforeEta?.minutes);
    const afterEtaMinutes = Number(afterEta?.minutes);
    const afterEtaDistanceMeters = Number(afterEta?.distanceMeters);
    const etaDistanceLabel = Number.isFinite(afterEtaDistanceMeters)
      ? `${(Math.max(0, afterEtaDistanceMeters) / 1000).toFixed(1)} km away and `
      : '';
    const etaChanged = Number.isFinite(afterEtaMinutes) &&
      (!Number.isFinite(beforeEtaMinutes) || Math.abs(afterEtaMinutes - beforeEtaMinutes) >= 5 ||
        ((beforeEtaMinutes <= 15) !== (afterEtaMinutes <= 15)));
    const driverUid = text(after.assignedDriverUid);
    const beforeCardUid = text((before.driver as { uid?: unknown } | null)?.uid);
    const afterCardUid = text((after.driver as { uid?: unknown } | null)?.uid);
    const assignmentCardChanged = beforeCardUid !== afterCardUid;
    if (!statusChanged && !assignmentChanged && !assignmentCardChanged && !etaChanged) return;
    const bookingId = event.params.bookingId;
    const status = String(after.status ?? '');
    const reference = text(after.reference) ?? bookingId;
    const customerUid = text(after.customerUid);
    const version = Number(after.stateVersion ?? 0);
    const route = `/trips/${bookingId}`;

    if (statusChanged && customerUid) {
      const driver = after.driver as { fullName?: unknown; phoneE164?: unknown } | null;
      const estimate = after.estimate && typeof after.estimate === 'object' ? after.estimate as Record<string, unknown> : {};
      const pricingSnapshot = after.pricingRuleSnapshot && typeof after.pricingRuleSnapshot === 'object' ? after.pricingRuleSnapshot as Record<string, unknown> : {};
      const freeWaitMinutes = Number.isFinite(Number(pricingSnapshot.includedWaitMinutes)) ? Number(pricingSnapshot.includedWaitMinutes) : 10;
      const waitPerMinute = Number.isFinite(Number(pricingSnapshot.waitChargePerMinutePaise)) ? money(Number(pricingSnapshot.waitChargePerMinutePaise)) : '₹2';
      const rewards = after.rewardSnapshot && typeof after.rewardSnapshot === 'object' ? after.rewardSnapshot as Record<string, unknown> : {};
      const payable = money(rewards.customerPayablePaise ?? estimate.totalPaise);
      const tripDetails = [
        place(after.pickup) ? `Pickup: ${place(after.pickup)}` : null,
        place(after.destination) ? `Drop: ${place(after.destination)}` : null,
        scheduledTime(after.scheduledForMs) ? `Pickup time: ${scheduledTime(after.scheduledForMs)}` : null,
        payable ? `Estimated total: ${payable}` : null,
      ].filter((part): part is string => part !== null).join('\n');
      const driverName = text(driver?.fullName);
      const assignedBody = driverName
        ? `${driverName} accepted booking ${reference}${text(driver?.phoneE164) ? ` · call ${text(driver?.phoneE164)}` : ''}.\n${tripDetails}\nOpen your trip for the vehicle, rating and photo.`
        : `A driver accepted booking ${reference}.\n${tripDetails}\nOpen your trip to see driver details.`;
      const customerMessage: Record<string, { type: 'driver_assigned' | 'trip_started' | 'trip_completed' | 'booking_cancelled' | 'driver_arrived'; title: string; body: string }> = {
        assigned: { type: 'driver_assigned', title: 'Driver assigned', body: assignedBody },
        driver_en_route: { type: 'driver_assigned', title: 'Your driver is on the way', body: `Your driver has started toward pickup for ${reference}.` },
        driver_arrived: { type: 'driver_arrived', title: 'Your driver has arrived', body: `Your driver is at pickup for ${reference}. You have ${freeWaitMinutes} free minutes; after that, waiting is ${waitPerMinute} per started minute until the trip start code is used.` },
        trip_started: { type: 'trip_started', title: 'Trip started', body: `Your trip ${reference} is now underway.` },
        completed: { type: 'trip_completed', title: 'Trip completed', body: `Trip ${reference} is complete. Final fare: ₹${(Number(after.finalFare?.totalPaise ?? 0) / 100).toFixed(2)}.` },
        cancelled: { type: 'booking_cancelled', title: 'Booking cancelled', body: `Booking ${reference} was cancelled.` },
      };
      const message = customerMessage[status];
      // The assigned-driver-card trigger sends the richer assignment alert.
      // If the card is already present in this write, send a single fallback.
      if (message && (status !== 'assigned' || afterCardUid === driverUid)) {
        await deliverInbox({
          uid: customerUid,
          id: `booking_${status}_${bookingId}_${version}`,
          surface: 'customer',
          ...message,
          ...(status === 'assigned' ? { pushBody: `A driver was assigned to ${reference}. Open DrivX for driver, route and fare details.` } : {}),
          route,
          bookingId,
        });
      }
    }

    if (etaChanged && customerUid && status === 'driver_en_route') {
      const calculatedAt = Number((after.driverEnRouteEta as { calculatedAtMs?: unknown } | null)?.calculatedAtMs ?? Date.now());
      await deliverInbox({
        uid: customerUid,
        surface: 'customer',
        id: `booking_eta_${bookingId}_${calculatedAt}`,
        type: 'driver_assigned',
        title: afterEtaMinutes <= 15 ? 'Pickup ETA updated' : 'Your driver may be delayed',
        body: afterEtaMinutes <= 15
          ? `Your driver is ${etaDistanceLabel}around ${afterEtaMinutes} min from pickup for ${reference}.`
          : `Your driver is ${etaDistanceLabel}around ${afterEtaMinutes} min from pickup for ${reference}. If that timing no longer works, contact support or cancel and choose a later pickup time.`,
        route,
        bookingId,
      });
    }

    if (!statusChanged) return;

    const driverMessage: Record<string, { type: 'driver_assigned' | 'trip_started' | 'trip_completed' | 'booking_cancelled'; title: string; body: string; route: string }> = {
      assigned: { type: 'driver_assigned', title: 'New trip assigned', body: `You accepted booking ${reference}. Open Trips for the pickup, customer and vehicle details.`, route: '/trips' },
      driver_en_route: { type: 'driver_assigned', title: 'Pickup reminder', body: `You are on the way to the pickup for ${reference}. Arrive by the booked time to avoid the late-start penalty.`, route: '/trip' },
      driver_arrived: { type: 'driver_assigned', title: 'Pickup reached', body: `You marked yourself at pickup for ${reference}. Confirm the start OTP with the customer.`, route: '/trip' },
      trip_started: { type: 'trip_started', title: 'Trip started', body: `Trip ${reference} is underway. Keep location sharing on until the trip ends.`, route: '/trip' },
      completed: { type: 'trip_completed', title: 'Trip completed', body: `Trip ${reference} is complete. Your settlement amount is being added to dues.`, route: '/dues' },
      cancelled: { type: 'booking_cancelled', title: 'Booking cancelled', body: `Booking ${reference} was cancelled.`, route: '/' },
    };
    const driverMessageForStatus = driverMessage[status];
    if (driverUid && driverMessageForStatus) {
      const estimate = after.estimate && typeof after.estimate === 'object' ? after.estimate as Record<string, unknown> : {};
      const contact = after.customerContact && typeof after.customerContact === 'object' ? after.customerContact as Record<string, unknown> : {};
      const preferences = after.customerPreferences && typeof after.customerPreferences === 'object' ? after.customerPreferences as Record<string, unknown> : {};
      const assignmentDetails = [
        text(after.serviceTypeId)?.replaceAll('_', ' '),
        place(after.pickup) ? `Pickup: ${place(after.pickup)}` : null,
        place(after.destination) ? `Drop: ${place(after.destination)}` : null,
        scheduledTime(after.scheduledForMs) ? `Pickup time: ${scheduledTime(after.scheduledForMs)}` : null,
        money(estimate.totalPaise) ? `Estimated fare: ${money(estimate.totalPaise)}` : null,
        text(contact.fullName) ? `Customer: ${text(contact.fullName)}` : null,
        text(contact.phoneE164) ? `Customer phone: ${text(contact.phoneE164)}` : null,
        text(preferences.carType) ? `Vehicle preference: ${text(preferences.carType)}` : null,
      ].filter((part): part is string => part !== null).join('\n');
      await deliverInbox({
        uid: driverUid,
        surface: 'driver',
        id: `driver_booking_${status}_${bookingId}_${version}`,
        ...driverMessageForStatus,
        ...(status === 'assigned' ? {
          body: `${driverMessageForStatus.body}\n${assignmentDetails}\nOpen the trip in DrivX for the full trip sheet and customer details.`,
          pushBody: `New trip ${reference} assigned. Open DrivX for customer, route and fare details.`,
        } : {}),
        bookingId,
      });
    }

    const stateKey = `${status}_${version}`;
    const customerUpdate = customerWhatsAppTripUpdate(status, after, bookingId);
    if (customerUid && customerUpdate) {
      await sendWhatsAppTripUpdate({ bookingId, stateKey, side: 'customer', booking: after, body: customerUpdate });
    }
    const driverUpdate = driverWhatsAppTripUpdate(status, after, bookingId);
    if (driverUid && driverUpdate) {
      await sendWhatsAppTripUpdate({ bookingId, stateKey, side: 'driver', booking: after, body: driverUpdate });
    }
  },
);

/** Retry consented updates after an approved template is configured or a temporary send failure recovers. */
export const retryWhatsAppTripUpdatesOnSchedule = onSchedule(
  { region: REGION, schedule: 'every 15 minutes', secrets: [WHATSAPP_ACCESS_TOKEN], cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1, timeoutSeconds: 120 },
  retryWhatsAppTripUpdates,
);

/** New onboarding/remittance dues and their settlement are visible to the driver. */
export const notifyDriverDueCreated = onDocumentCreated(
  {
    region: REGION,
    document: 'driverProfiles/{driverUid}/dues/{dueId}',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async (event) => {
    const due = event.data?.data();
    if (!due || due.status !== 'unpaid') return;
    // Per-trip rows are private accrual ledger entries. Drivers receive one
    // notice when the combined daily settlement is actually ready.
    if (due.kind === 'commission' || due.kind === 'speed_penalty') return;
    const onboarding = due.kind === 'onboarding_fee';
    const daily = due.kind === 'daily_settlement';
    const amount = (Number(due.totalPaise ?? 0) / 100).toFixed(2);
    await deliverInbox({
      uid: event.params.driverUid,
      surface: 'driver',
      id: `due_created_${event.params.dueId}`,
      type: 'payment_update',
      title: onboarding ? 'Onboarding fee ready' : daily ? 'End-of-day settlement ready' : due.kind === 'late_arrival_penalty' ? 'Late start penalty added' : 'DrivX charge added',
      body: onboarding
        ? `Your one-time onboarding fee of ₹${amount} is ready.`
        : daily
          ? `Your combined commission and approved safety charges for ${String(due.settlementDay ?? 'the last service day')} total ₹${amount}. Pay it before taking new bookings today.`
          : due.kind === 'late_arrival_penalty'
            ? `A late-start penalty of ₹${amount} was added after trip completion.`
            : `${String(due.title ?? 'DrivX charge')}: ₹${amount} is now due.`,
      route: '/dues',
      bookingId: text(due.bookingId),
    });
  },
);

export const notifyDriverDueSettled = onDocumentUpdated(
  {
    region: REGION,
    document: 'driverProfiles/{driverUid}/dues/{dueId}',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after || before.status === 'paid' || after.status !== 'paid') return;
    if (after.dailySettlementDueId) return;
    await deliverInbox({
      uid: event.params.driverUid,
      surface: 'driver',
      id: `due_paid_${event.params.dueId}`,
      type: 'payment_update',
      title: 'Payment successful',
      body: `${String(after.title ?? 'DrivX charge')} · ₹${(Number(after.totalPaise ?? 0) / 100).toFixed(2)} paid${text(after.reference) ? ` · ${text(after.reference)}` : ''}.`,
      route: '/dues',
      bookingId: text(after.bookingId),
    });
  },
);

export const notifyDriverVerification = onDocumentUpdated(
  {
    region: REGION,
    document: 'driverProfiles/{driverUid}',
    cpu: 'gcf_gen1',
    memory: '256MiB',
    maxInstances: 1,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after || before.verificationStatus === after.verificationStatus) return;
    const status = String(after.verificationStatus ?? '');
    if (!['pending_review', 'approved', 'rejected'].includes(status)) return;
    const title = status === 'approved' ? 'Driver account approved' : status === 'rejected' ? 'Application needs an update' : 'Application submitted';
    const body = status === 'approved'
      ? `Your DrivX driver profile is approved${text(after.driverId) ? ` · ${text(after.driverId)}` : ''}. You can now go online.`
      : status === 'rejected'
        ? `Please review the Admin note and resubmit your driver documents. ${text(after.rejectionReason) ?? ''}`
        : 'Your paid application and documents are with the Admin team for review.';
    await deliverInbox({
      uid: event.params.driverUid,
      surface: 'driver',
      id: `verification_${status}_${event.id}`,
      type: 'verification_update', title, body, route: '/', bookingId: null,
    });
  },
);

