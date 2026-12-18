import { createHash } from 'node:crypto';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { db, serverTimestamp } from '../lib/admin';
import {
  REGION,
  WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_BOOKING_TEMPLATE_NAME,
  WHATSAPP_DRIVER_ASSIGNMENT_TEMPLATE_NAME,
  WHATSAPP_PHONE_NUMBER_ID,
} from '../lib/config';
import { buildCustomerAssignmentPdf, buildDriverAssignmentPdf } from '../lib/bookingAssignmentEmail';
import { isWhatsAppTemplateUnavailable, sendWhatsAppPdf } from '../lib/whatsapp';

type Data = Record<string, unknown>;
const text = (input: unknown): string => typeof input === 'string' ? input.trim() : '';

function templateLanguage(): string {
  return process.env.WHATSAPP_BOOKING_TEMPLATE_LANGUAGE?.trim() || 'en';
}

function approvedBookingTemplateName(): string {
  const configured = WHATSAPP_BOOKING_TEMPLATE_NAME.value().trim();
  return configured.toUpperCase() === 'DISABLED' ? '' : configured;
}

function approvedDriverTemplateName(): string {
  const configured = WHATSAPP_DRIVER_ASSIGNMENT_TEMPLATE_NAME.value().trim();
  return configured.toUpperCase() === 'DISABLED' ? '' : configured;
}

async function serviceWindowOpen(phoneNumberId: string, phone: string): Promise<boolean> {
  const conversationKey = createHash('sha256').update(`${phoneNumberId}:${phone.replace(/\D/g, '')}`).digest('hex');
  const conversation = await db().doc(`whatsappConversationLinks/${conversationKey}`).get();
  const lastInboundAtMs = Number(conversation.get('lastInboundAtMs') ?? 0);
  return Number.isFinite(lastInboundAtMs) && Date.now() - lastInboundAtMs < 24 * 60 * 60 * 1000;
}

async function sendCustomerBookingPdf(bookingId: string, booking: Data, customerUid: string, driverUid: string, card: Data): Promise<void> {
  if (booking.whatsappUpdatesOptIn !== true) return;
  const eventId = createHash('sha256').update(`${bookingId}:${driverUid}`).digest('hex');
  const eventRef = db().doc(`whatsappBookingDeliveryEvents/${eventId}`);
  const current = await eventRef.get();
  if (current.get('status') === 'sent' || Number(current.get('retryAfterMs') ?? 0) > Date.now()) return;

  const [userSnap, profileSnap] = await Promise.all([
    db().doc(`users/${customerUid}`).get(),
    db().doc(`customerProfiles/${customerUid}`).get(),
  ]);
  const user = (userSnap.data() ?? {}) as Data;
  const profile = (profileSnap.data() ?? {}) as Data;
  const phone = text(user.phoneNumberE164);
  const phoneNumberId = WHATSAPP_PHONE_NUMBER_ID.value().replace(/\D/g, '');
  if (!/^\+\d{10,15}$/.test(phone) || !phoneNumberId || !WHATSAPP_ACCESS_TOKEN.value()) {
    await eventRef.set({ bookingId, customerUid, driverUid, status: 'failed', error: 'whatsapp_sender_or_recipient_not_configured', updatedAtMs: serverTimestamp() }, { merge: true });
    return;
  }

  const reference = text(booking.reference) || bookingId;
  const driverName = text(card.fullName) || 'your DrivX driver';
  const customerName = text(profile.fullName) || text(user.displayName) || 'there';
  const pdf = await buildCustomerAssignmentPdf(bookingId, booking);
  if (!pdf) return;
  const inWindow = await serviceWindowOpen(phoneNumberId, phone);
  const templateName = approvedBookingTemplateName();
  if (!inWindow && !templateName) {
    await eventRef.set({
      bookingId, customerUid, driverUid, recipient: phone,
      status: 'awaiting_approved_template',
      requiredTemplate: 'drivx_booking_assigned (approved document header template)',
      updatedAtMs: serverTimestamp(),
    }, { merge: true });
    return;
  }

  await eventRef.set({ bookingId, customerUid, driverUid, recipient: phone, status: 'sending', updatedAtMs: serverTimestamp() }, { merge: true });
  try {
    const providerMessageId = await sendWhatsAppPdf({
      phoneNumberId,
      recipientE164: phone,
      filename: `DrivX-${reference.replace(/[^a-zA-Z0-9_-]/g, '-')}-booking-confirmation.pdf`,
      pdf,
      caption: `DrivX booking ${reference}: ${driverName} is assigned. Your route, driver and estimated fare breakdown are attached.`,
      ...(!inWindow ? { templateName, templateLanguage: templateLanguage(), templateVariables: [customerName, driverName, reference] } : {}),
    });
    await eventRef.set({ status: 'sent', providerMessageId, sentAtMs: serverTimestamp(), updatedAtMs: serverTimestamp(), error: null }, { merge: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message.match(/^whatsapp_[a-z0-9_]+/)?.[0] ?? 'whatsapp_delivery_failed' : 'whatsapp_delivery_failed';
    const waiting = isWhatsAppTemplateUnavailable(reason);
    await eventRef.set({ status: waiting ? 'awaiting_approved_template' : 'failed', error: reason, retryAfterMs: Date.now() + (waiting ? 6 * 60 : 30) * 60 * 1000, updatedAtMs: serverTimestamp() }, { merge: true });
    if (waiting) return;
    console.error(JSON.stringify({ fn: 'sendCustomerBookingPdf', bookingId, outcome: 'failed', code: reason }));
  }
}

async function sendDriverBookingPdf(bookingId: string, booking: Data, customerUid: string, driverUid: string, card: Data): Promise<void> {
  const eventId = createHash('sha256').update(`${bookingId}:${driverUid}:driver`).digest('hex');
  const eventRef = db().doc(`whatsappBookingDeliveryEvents/${eventId}`);
  const current = await eventRef.get();
  if (current.get('status') === 'sent' || Number(current.get('retryAfterMs') ?? 0) > Date.now()) return;

  const [userSnap, profileSnap] = await Promise.all([
    db().doc(`users/${driverUid}`).get(),
    db().doc(`driverProfiles/${driverUid}`).get(),
  ]);
  const user = (userSnap.data() ?? {}) as Data;
  const profile = (profileSnap.data() ?? {}) as Data;
  const phone = text(user.phoneNumberE164) || text(profile.phoneE164);
  if (profile.whatsappUpdatesOptIn !== true) {
    await eventRef.set({ bookingId, customerUid, driverUid, recipient: phone || null, status: 'awaiting_driver_consent', updatedAtMs: serverTimestamp() }, { merge: true });
    return;
  }

  const phoneNumberId = WHATSAPP_PHONE_NUMBER_ID.value().replace(/\D/g, '');
  if (!/^\+\d{10,15}$/.test(phone) || !phoneNumberId || !WHATSAPP_ACCESS_TOKEN.value()) {
    await eventRef.set({ bookingId, customerUid, driverUid, status: 'failed', error: 'whatsapp_sender_or_recipient_not_configured', updatedAtMs: serverTimestamp() }, { merge: true });
    return;
  }
  const reference = text(booking.reference) || bookingId;
  const driverName = text(card.fullName) || text(profile.fullName) || 'DrivX Captain';
  const contact = booking.customerContact && typeof booking.customerContact === 'object' ? booking.customerContact as Data : {};
  const customerName = text(contact.fullName) || 'DrivX customer';
  const pdf = await buildDriverAssignmentPdf(bookingId, booking);
  if (!pdf) return;
  const inWindow = await serviceWindowOpen(phoneNumberId, phone);
  const templateName = approvedDriverTemplateName();
  if (!inWindow && !templateName) {
    await eventRef.set({
      bookingId, customerUid, driverUid, recipient: phone,
      status: 'awaiting_approved_template',
      requiredTemplate: 'drivx_driver_assignment (approved document header template)',
      updatedAtMs: serverTimestamp(),
    }, { merge: true });
    return;
  }

  await eventRef.set({ bookingId, customerUid, driverUid, recipient: phone, status: 'sending', updatedAtMs: serverTimestamp() }, { merge: true });
  try {
    const providerMessageId = await sendWhatsAppPdf({
      phoneNumberId,
      recipientE164: phone,
      filename: `DrivX-${reference.replace(/[^a-zA-Z0-9_-]/g, '-')}-driver-trip-sheet.pdf`,
      pdf,
      caption: `DrivX booking ${reference} is assigned to you. Customer contact, route and fare estimate are attached.`,
      ...(!inWindow ? { templateName, templateLanguage: templateLanguage(), templateVariables: [driverName, reference, customerName] } : {}),
    });
    await eventRef.set({ status: 'sent', providerMessageId, sentAtMs: serverTimestamp(), updatedAtMs: serverTimestamp(), error: null }, { merge: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message.match(/^whatsapp_[a-z0-9_]+/)?.[0] ?? 'whatsapp_delivery_failed' : 'whatsapp_delivery_failed';
    const waiting = isWhatsAppTemplateUnavailable(reason);
    await eventRef.set({ status: waiting ? 'awaiting_approved_template' : 'failed', error: reason, retryAfterMs: Date.now() + (waiting ? 6 * 60 : 30) * 60 * 1000, updatedAtMs: serverTimestamp() }, { merge: true });
    if (waiting) return;
    console.error(JSON.stringify({ fn: 'sendDriverBookingPdf', bookingId, outcome: 'failed', code: reason }));
  }
}

async function sendAssignedBookingToWhatsApp(bookingId: string, booking: Data): Promise<void> {
  const customerUid = text(booking.customerUid);
  const driverUid = text(booking.assignedDriverUid);
  const card = booking.driver && typeof booking.driver === 'object' ? booking.driver as Data : {};
  if (booking.status !== 'assigned' || !customerUid || !driverUid || text(card.uid) !== driverUid) return;
  await Promise.all([
    sendCustomerBookingPdf(bookingId, booking, customerUid, driverUid, card),
    sendDriverBookingPdf(bookingId, booking, customerUid, driverUid, card),
  ]);
}

/** Sends the assigned customer's opted-in booking PDF once the safe driver card is on the booking. */
export const notifyWhatsAppBookingAssignmentCreated = onDocumentCreated(
  { region: REGION, document: 'bookings/{bookingId}', secrets: [WHATSAPP_ACCESS_TOKEN], cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1, timeoutSeconds: 60 },
  async (event) => {
    const booking = event.data?.data();
    if (booking) await sendAssignedBookingToWhatsApp(event.params.bookingId, booking as Data);
  },
);

export const notifyWhatsAppBookingAssignmentUpdated = onDocumentUpdated(
  { region: REGION, document: 'bookings/{bookingId}', secrets: [WHATSAPP_ACCESS_TOKEN], cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1, timeoutSeconds: 60 },
  async (event) => {
    const before = event.data?.before.data() as Data | undefined;
    const after = event.data?.after.data() as Data | undefined;
    if (!after) return;
    const beforeCardUid = text((before?.driver as Data | undefined)?.uid);
    const afterCardUid = text((after.driver as Data | undefined)?.uid);
    if (before?.assignedDriverUid === after.assignedDriverUid && beforeCardUid === afterCardUid) return;
    await sendAssignedBookingToWhatsApp(event.params.bookingId, after);
  },
);

/** Pick up opted-in assignments that were waiting for an approved Meta template. */
export const retryWhatsAppBookingAssignments = onSchedule(
  { region: REGION, schedule: 'every 15 minutes', secrets: [WHATSAPP_ACCESS_TOKEN], cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1, timeoutSeconds: 60 },
  async () => {
    const pending = await db().collection('whatsappBookingDeliveryEvents')
      .where('status', 'in', ['awaiting_approved_template', 'awaiting_driver_consent', 'failed'])
      .limit(40)
      .get();
    for (const row of pending.docs) {
      if (Number(row.get('retryAfterMs') ?? 0) > Date.now()) continue;
      const bookingId = text(row.get('bookingId'));
      if (!bookingId) continue;
      const booking = await db().doc(`bookings/${bookingId}`).get();
      const driverUid = text(row.get('driverUid'));
      const card = booking.get('driver') as Data | undefined;
      if (booking.exists && booking.get('status') === 'assigned' && driverUid &&
          text(booking.get('assignedDriverUid')) === driverUid && text(card?.uid) === driverUid) {
        await sendAssignedBookingToWhatsApp(bookingId, booking.data() as Data);
      } else {
        await row.ref.set({ status: 'superseded', updatedAtMs: serverTimestamp() }, { merge: true });
      }
    }
  },
);
