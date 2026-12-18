import { createHash } from 'node:crypto';
import { db, epochMs, serverTimestamp } from './admin';
import {
  WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_TRIP_UPDATE_TEMPLATE_NAME,
} from './config';
import { isWhatsAppTemplateUnavailable, sendWhatsAppTemplateText, sendWhatsAppText } from './whatsapp';

type Data = Record<string, unknown>;
type Side = 'customer' | 'driver';

const text = (value: unknown, fallback = ''): string => typeof value === 'string' && value.trim() ? value.trim() : fallback;

async function serviceWindowOpen(phoneNumberId: string, recipientPhone: string): Promise<boolean> {
  const key = createHash('sha256').update(`${phoneNumberId}:${recipientPhone.replace(/\D/g, '')}`).digest('hex');
  const conversation = await db().doc(`whatsappConversationLinks/${key}`).get();
  const lastInboundAtMs = epochMs(conversation.get('lastInboundAtMs')) ?? 0;
  return lastInboundAtMs > 0 && Date.now() - lastInboundAtMs < 24 * 60 * 60 * 1000;
}

/** Sends only booking and trip lifecycle messages, after the relevant account opted in. */
export async function sendWhatsAppTripUpdate(input: {
  bookingId: string;
  stateKey: string;
  side: Side;
  booking: Data;
  body: string;
}): Promise<void> {
  const { bookingId, stateKey, side, booking, body } = input;
  const uid = text(side === 'customer' ? booking.customerUid : booking.assignedDriverUid);
  const eventId = createHash('sha256').update(`trip-update:${bookingId}:${stateKey}:${side}`).digest('hex');
  const eventRef = db().doc(`whatsappTripUpdateEvents/${eventId}`);
  if ((await eventRef.get()).get('status') === 'sent') return;

  if (!uid) {
    await eventRef.set({ bookingId, stateKey, side, status: 'skipped_missing_account', updatedAtMs: serverTimestamp() }, { merge: true });
    return;
  }
  const [userSnapshot, profileSnapshot] = await Promise.all([
    db().doc(`users/${uid}`).get(),
    db().doc(`${side === 'customer' ? 'customerProfiles' : 'driverProfiles'}/${uid}`).get(),
  ]);
  const user = userSnapshot.data() ?? {};
  const profile = profileSnapshot.data() ?? {};
  const optedIn = side === 'customer'
    ? booking.whatsappUpdatesOptIn === true
    : profile.whatsappUpdatesOptIn === true;
  const recipientPhone = text(user.phoneNumberE164, side === 'driver' ? text(profile.phoneE164) : '');
  const phoneNumberId = WHATSAPP_PHONE_NUMBER_ID.value().replace(/\D/g, '');
  const setStatus = async (status: string, extra: Data = {}) => eventRef.set({
    bookingId,
    stateKey,
    side,
    recipientUid: uid,
    recipientPhone: recipientPhone || null,
    status,
    ...extra,
    updatedAtMs: serverTimestamp(),
  }, { merge: true });

  if (!optedIn) {
    await setStatus('skipped_no_whatsapp_opt_in');
    return;
  }
  if (!/^\+\d{10,15}$/.test(recipientPhone) || !phoneNumberId || !WHATSAPP_ACCESS_TOKEN.value()) {
    await setStatus('failed', { error: 'whatsapp_sender_or_recipient_not_configured', retryAfterMs: Date.now() + 30 * 60 * 1000 });
    return;
  }

  const reference = text(booking.reference, bookingId);
  const configuredTemplateName = WHATSAPP_TRIP_UPDATE_TEMPLATE_NAME.value().trim();
  const templateName = configuredTemplateName.toUpperCase() === 'DISABLED' ? '' : configuredTemplateName;
  try {
    const inWindow = await serviceWindowOpen(phoneNumberId, recipientPhone);
    if (!inWindow && !templateName) {
      await setStatus('awaiting_approved_template', {
        requiredTemplate: 'drivx_trip_update (approved Utility template with booking reference and trip status variables)',
        retryAfterMs: Date.now() + 15 * 60 * 1000,
      });
      return;
    }
    const claimed = await db().runTransaction(async (transaction) => {
      const snapshot = await transaction.get(eventRef);
      const updatedAtMs = epochMs(snapshot.get('updatedAtMs'));
      if (snapshot.get('status') === 'sent') return false;
      if (snapshot.get('status') === 'sending' && updatedAtMs !== null && Date.now() - updatedAtMs < 10 * 60 * 1000) return false;
      transaction.set(eventRef, {
        bookingId, stateKey, side, recipientUid: uid, recipientPhone,
        status: 'sending', retryAfterMs: null, updatedAtMs: serverTimestamp(),
      }, { merge: true });
      return true;
    });
    if (!claimed) return;
    const providerMessageId = inWindow
      ? await sendWhatsAppText({ phoneNumberId, recipientE164: recipientPhone, body })
      : await sendWhatsAppTemplateText({
          phoneNumberId,
          recipientE164: recipientPhone,
          templateName,
          language: process.env.WHATSAPP_TRIP_UPDATE_TEMPLATE_LANGUAGE?.trim() || 'en',
          variables: [reference, body],
        });
    await setStatus('sent', { providerMessageId, sentAtMs: serverTimestamp(), provider: 'whatsapp_cloud_api', error: null, retryAfterMs: null });
  } catch (error) {
    const reason = error instanceof Error ? error.message.match(/^whatsapp_[a-z0-9_]+/)?.[0] ?? 'whatsapp_delivery_failed' : 'whatsapp_delivery_failed';
    if (isWhatsAppTemplateUnavailable(reason)) {
      await setStatus('awaiting_approved_template', { error: reason, retryAfterMs: Date.now() + 6 * 60 * 60 * 1000 });
      return;
    }
    await setStatus('failed', { error: reason, retryAfterMs: Date.now() + 30 * 60 * 1000 });
    console.error(JSON.stringify({ fn: 'sendWhatsAppTripUpdate', bookingId, stateKey, side, code: reason }));
  }
}

function statusForStateKey(stateKey: string): string | null {
  const statuses = ['booking_received', 'driver_en_route', 'driver_arrived', 'trip_started', 'completed', 'cancelled'];
  return statuses.find((status) => stateKey === status || stateKey.startsWith(`${status}_`)) ?? null;
}

/** Retries opt-in trip updates that waited for a template or a temporary API recovery. */
export async function retryWhatsAppTripUpdates(): Promise<void> {
  const pending = await db().collection('whatsappTripUpdateEvents')
    .where('status', 'in', ['awaiting_approved_template', 'failed', 'sending'])
    .limit(80)
    .get();

  for (const row of pending.docs) {
    const event = row.data();
    const status = text(event.status);
    const retryAfterMs = Number(event.retryAfterMs ?? 0);
    const updatedAtMs = epochMs(event.updatedAtMs);
    const staleSend = status === 'sending' && updatedAtMs !== null && Date.now() - updatedAtMs >= 10 * 60 * 1000;
    if (!staleSend && retryAfterMs > Date.now()) continue;

    const bookingId = text(event.bookingId);
    const stateKey = text(event.stateKey);
    const side = event.side;
    if (!bookingId || !stateKey || (side !== 'customer' && side !== 'driver')) continue;

    const bookingSnapshot = await db().doc(`bookings/${bookingId}`).get();
    if (!bookingSnapshot.exists) {
      await row.ref.set({ status: 'failed', error: 'booking_missing_for_retry', retryAfterMs: Date.now() + 6 * 60 * 60 * 1000, updatedAtMs: serverTimestamp() }, { merge: true });
      continue;
    }
    const booking = bookingSnapshot.data() ?? {};
    const lifecycleStatus = statusForStateKey(stateKey);
    if (!lifecycleStatus) continue;
    const bookingStatus = text(booking.status);
    const stillCurrent = lifecycleStatus === 'booking_received'
      ? bookingStatus === 'requested' || bookingStatus === 'searching_driver'
      : bookingStatus === lifecycleStatus;
    if (!stillCurrent) {
      await row.ref.set({ status: 'superseded', error: null, updatedAtMs: serverTimestamp() }, { merge: true });
      continue;
    }

    if (lifecycleStatus === 'booking_received') {
      if (side !== 'customer') continue;
      await notifyWhatsAppBookingReceived(bookingId, booking);
      continue;
    }

    const body = side === 'customer'
      ? customerWhatsAppTripUpdate(lifecycleStatus, booking, bookingId)
      : driverWhatsAppTripUpdate(lifecycleStatus, booking, bookingId);
    if (!body) continue;
    await sendWhatsAppTripUpdate({ bookingId, stateKey, side, booking, body });
  }
}

export function customerWhatsAppTripUpdate(status: string, booking: Data, bookingId: string): string | null {
  const reference = text(booking.reference, bookingId);
  switch (status) {
    case 'driver_en_route': return `Your DrivX driver is on the way to pickup for booking ${reference}.`;
    case 'driver_arrived': {
      const pricingSnapshot = booking.pricingRuleSnapshot && typeof booking.pricingRuleSnapshot === 'object'
        ? booking.pricingRuleSnapshot as Data
        : {};
      const freeMinutes = Number.isFinite(Number(pricingSnapshot.includedWaitMinutes)) ? Number(pricingSnapshot.includedWaitMinutes) : 10;
      const ratePaise = Number.isFinite(Number(pricingSnapshot.waitChargePerMinutePaise)) ? Number(pricingSnapshot.waitChargePerMinutePaise) : 200;
      return `Your driver has reached pickup for booking ${reference}. You have ${freeMinutes} free waiting minutes; then waiting is INR ${(ratePaise / 100).toFixed(2)} per started minute until the trip starts with your OTP.`;
    }
    case 'trip_started': return `Your trip ${reference} has started. Have a safe ride.`;
    case 'completed': {
      const finalFare = booking.finalFare && typeof booking.finalFare === 'object' ? booking.finalFare as Data : {};
      const total = Number(finalFare.totalPaise ?? 0);
      return `Trip ${reference} is complete${Number.isFinite(total) && total > 0 ? `. Final fare: INR ${(total / 100).toFixed(2)}` : ''}. Your trip invoice PDF is being prepared.`;
    }
    case 'cancelled': return `Booking ${reference} has been cancelled. Contact DrivX support if you need help.`;
    default: return null;
  }
}

export function driverWhatsAppTripUpdate(status: string, booking: Data, bookingId: string): string | null {
  const reference = text(booking.reference, bookingId);
  switch (status) {
    case 'driver_en_route': return `Pickup journey started for DrivX booking ${reference}.`;
    case 'driver_arrived': return `Pickup marked as reached for DrivX booking ${reference}. Confirm the start OTP with the customer.`;
    case 'trip_started': return `DrivX trip ${reference} is underway. Keep trip location sharing on until it ends.`;
    case 'completed': return `DrivX trip ${reference} is complete. Your settlement PDF is being prepared.`;
    case 'cancelled': return `DrivX booking ${reference} has been cancelled.`;
    default: return null;
  }
}

export async function notifyWhatsAppBookingReceived(bookingId: string, booking: Data): Promise<void> {
  if (booking.whatsappUpdatesOptIn !== true) return;
  const reference = text(booking.reference, bookingId);
  const estimate = booking.estimate && typeof booking.estimate === 'object' ? booking.estimate as Data : {};
  const total = Number(estimate.totalPaise ?? 0);
  const amount = Number.isFinite(total) && total > 0 ? ` Estimated fare: INR ${(total / 100).toFixed(2)}.` : '';
  await sendWhatsAppTripUpdate({
    bookingId,
    stateKey: 'booking_received',
    side: 'customer',
    booking,
    body: `DrivX received booking ${reference} and is finding a verified driver.${amount}`,
  });
}
