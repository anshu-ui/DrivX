import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { REGION, RESEND_API_KEY, RESEND_FROM_EMAIL, WHATSAPP_ACCESS_TOKEN } from '../lib/config';
import { retryWhatsAppTripInvoiceDeliveries, sendTripCompletionInvoices } from '../lib/tripInvoices';

const options = {
  region: REGION,
  document: 'bookings/{bookingId}',
  secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL, WHATSAPP_ACCESS_TOKEN],
  retry: true,
  // Bound background scaling to protect the regional Cloud Run CPU quota.
  cpu: 'gcf_gen1' as const,
  memory: '256MiB' as const,
  concurrency: 1,
  maxInstances: 2,
  timeoutSeconds: 120,
};

/** Delivers immutable customer and driver PDFs on the first completed transition. */
export const sendTripInvoicesOnCompletion = onDocumentUpdated(options, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  const bookingId = event.params.bookingId;
  if (!before || !after || !bookingId || before.status === 'completed' || after.status !== 'completed') return;
  await sendTripCompletionInvoices(bookingId, after as Record<string, unknown>);
});

/** Imported completed trips still receive their two invoice records and PDFs. */
export const sendTripInvoicesOnImportedTrip = onDocumentCreated(options, async (event) => {
  const booking = event.data?.data();
  const bookingId = event.params.bookingId;
  if (booking?.status !== 'completed' || !bookingId) return;
  await sendTripCompletionInvoices(bookingId, booking as Record<string, unknown>);
});

/** Keeps consented WhatsApp invoice PDFs moving after templates or service windows become available. */
export const retryWhatsAppTripInvoiceDeliveriesOnSchedule = onSchedule(
  { region: REGION, schedule: 'every 15 minutes', secrets: [WHATSAPP_ACCESS_TOKEN], cpu: 'gcf_gen1', memory: '256MiB', maxInstances: 1, timeoutSeconds: 120 },
  retryWhatsAppTripInvoiceDeliveries,
);
