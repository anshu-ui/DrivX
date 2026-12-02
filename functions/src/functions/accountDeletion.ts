import { createHash } from 'node:crypto';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { BOOKING_STATUSES, holdsRole, TRIP_TERMINAL_STATUSES } from '@drivx/domain';
import { z } from 'zod';
import { authAdmin, bucket, db, deleteField, rtdb } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION, RESEND_API_KEY, RESEND_FROM_EMAIL } from '../lib/config';
import { failedPrecondition, parseInput, permissionDenied } from '../lib/errors';
import { requireAuth, type Caller } from '../lib/guards';

const requestSchema = z.object({ confirmation: z.literal('DELETE') }).strict();
const PAGE_SIZE = 250;
const LEASE_MS = 12 * 60_000;
const ACTIVE_BOOKING_STATUSES = BOOKING_STATUSES.filter(
  (status) => !(TRIP_TERMINAL_STATUSES as readonly string[]).includes(status),
);
const CUSTOMER_TRIP_REDACTION: Record<string, unknown> = {
  customerUid: null,
  customerTaxDetails: deleteField(),
  customerContact: deleteField(),
  whatsappUpdatesOptIn: deleteField(),
  customerRating: deleteField(),
  preferredDriverUid: deleteField(),
  preferredDriverName: deleteField(),
  preferredDriverSourceBookingId: deleteField(),
  pickup: deleteField(),
  destination: deleteField(),
  pickupGeofence: deleteField(),
  destinationGeofence: deleteField(),
  customerPreferences: deleteField(),
  routeGeometryRef: deleteField(),
  routePolyline: deleteField(),
  pickupRoutePolyline: deleteField(),
  'cancellation.reasonText': deleteField(),
};
const DRIVER_TRIP_REDACTION: Record<string, unknown> = {
  assignedDriverUid: null,
  driver: deleteField(),
  preferredDriverUid: deleteField(),
  preferredDriverName: deleteField(),
  preferredDriverSourceBookingId: deleteField(),
};

async function deleteQuery(query: FirebaseFirestore.Query): Promise<number> {
  let removed = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(PAGE_SIZE).get();
    if (page.empty) return removed;
    const batch = db().batch();
    page.docs.forEach((document) => batch.delete(document.ref));
    await batch.commit();
    removed += page.size;
    cursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) return removed;
  }
}

async function queryAll(query: FirebaseFirestore.Query): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  const documents: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(PAGE_SIZE).get();
    documents.push(...page.docs);
    if (page.size < PAGE_SIZE) return documents;
    cursor = page.docs[page.docs.length - 1];
  }
}

async function updateQuery(
  query: FirebaseFirestore.Query,
  makePatch: (data: FirebaseFirestore.DocumentData) => FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData> | null,
): Promise<void> {
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(PAGE_SIZE).get();
    if (page.empty) return;
    const batch = db().batch();
    let updates = 0;
    for (const document of page.docs) {
      const patch = makePatch(document.data());
      if (patch) {
        batch.update(document.ref, patch);
        updates += 1;
      }
    }
    if (updates > 0) await batch.commit();
    cursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) return;
  }
}

async function userBookings(uid: string): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  const [asCustomer, asDriver] = await Promise.all([
    queryAll(db().collection('bookings').where('customerUid', '==', uid)),
    queryAll(db().collection('bookings').where('assignedDriverUid', '==', uid)),
  ]);
  return [...new Map([...asCustomer, ...asDriver].map((document) => [document.id, document])).values()];
}

async function deleteOwnedSupportTickets(uid: string): Promise<void> {
  const [opened, linkedFromWhatsApp] = await Promise.all([
    queryAll(db().collection('supportTickets').where('openedByUid', '==', uid)),
    queryAll(db().collection('supportTickets').where('whatsappUserUid', '==', uid)),
  ]);
  const tickets = [...new Map([...opened, ...linkedFromWhatsApp].map((ticket) => [ticket.id, ticket])).values()];
  await Promise.all(tickets.map(async (ticket) => {
    await Promise.all([
      deleteQuery(db().collection('supportEmailEvents').where('ticketId', '==', ticket.id)),
      db().recursiveDelete(ticket.ref),
    ]);
  }));
}

async function clearStoragePrefix(prefix: string): Promise<void> {
  await bucket().deleteFiles({ prefix, force: true });
}

async function clearRealtimeIdentity(uid: string, bookingIds: string[]): Promise<void> {
  const realtime = rtdb();
  const tasks: Promise<unknown>[] = [
    realtime.ref(`driverLocations/${uid}`).remove(),
    realtime.ref(`presence/${uid}`).remove(),
  ];
  for (const bookingId of bookingIds) {
    tasks.push(
      realtime.ref(`activeBookings/${bookingId}`).remove(),
      realtime.ref(`authz/${bookingId}`).remove(),
    );
  }
  const grid = await realtime.ref('dispatchGrid').get();
  const zones = grid.val() as Record<string, Record<string, unknown>> | null;
  for (const zoneId of Object.keys(zones ?? {})) {
    if (zones?.[zoneId] && Object.hasOwn(zones[zoneId]!, uid)) {
      tasks.push(realtime.ref(`dispatchGrid/${zoneId}/${uid}`).remove());
    }
  }
  await Promise.all(tasks);
}

async function removeBookingLinkedData(
  uid: string,
  bookings: FirebaseFirestore.QueryDocumentSnapshot[],
): Promise<void> {
  for (const booking of bookings) {
    const data = booking.data();
    const patch: Record<string, unknown> = {};
    if (data.customerUid === uid) Object.assign(patch, CUSTOMER_TRIP_REDACTION);
    if (data.assignedDriverUid === uid) Object.assign(patch, DRIVER_TRIP_REDACTION);

    const summaryRef = db().doc(`tripSummaries/${booking.id}`);
    const summary = await summaryRef.get();
    if (summary.exists) {
      const summaryPatch: Record<string, unknown> = {};
      if (summary.get('customerUid') === uid) {
        summaryPatch.customerUid = null;
        summaryPatch.pickupAddressSummary = '';
        summaryPatch.destinationAddressSummary = '';
      }
      if (summary.get('driverUid') === uid) summaryPatch.driverUid = null;
      if (typeof summary.get('traceRef') === 'string') summaryPatch.traceRef = null;
      if (Object.keys(summaryPatch).length > 0) await summaryRef.update(summaryPatch);
    }

    // Trip status/fare totals remain available to the other participant and the
    // business ledger; identity, route details, GPS traces and invoice PDFs go.
    const invoiceRef = db().doc(`tripInvoices/${booking.id}`);
    const invoice = await invoiceRef.get();
    if (invoice.exists) {
      await clearStoragePrefix(`trip-invoices/${booking.id}/`);
      await invoiceRef.delete();
    }
    await clearStoragePrefix(`trip-traces/${booking.id}/`);
    await Promise.all([
      db().recursiveDelete(booking.ref.collection('events')),
      db().recursiveDelete(booking.ref.collection('assignments')),
      deleteQuery(db().collection('tripTrackingShares').where('bookingId', '==', booking.id)),
      deleteQuery(db().collection('emailDeliveryEvents').where('bookingId', '==', booking.id)),
      deleteQuery(db().collection('whatsappBookingDeliveryEvents').where('bookingId', '==', booking.id)),
      deleteQuery(db().collection('whatsappTripUpdateEvents').where('bookingId', '==', booking.id)),
      deleteQuery(db().collection('whatsappTripInvoiceDeliveryEvents').where('bookingId', '==', booking.id)),
    ]);

    // Keep the booking linked to this account until every child record, trace
    // and invoice has been purged. If a cleanup step fails, the retried job can
    // still find this booking and finish its nested cleanup before anonymizing
    // the owner fields below.
    if (Object.keys(patch).length > 0) await booking.ref.update(patch);
  }

  // Retain payment/refund amounts and provider references needed for accounting,
  // while removing the account link and any user-entered free text.
  await updateQuery(db().collection('payments').where('customerUid', '==', uid), () => ({
    customerUid: null,
    failureReason: deleteField(),
  }));
  await updateQuery(db().collection('refunds').where('customerUid', '==', uid), (data) => ({
    customerUid: null,
    reason: '',
    actorUid: data.actorUid === uid ? null : data.actorUid ?? null,
  }));
  await updateQuery(db().collection('tripSummaries').where('driverUid', '==', uid), () => ({
    driverUid: null,
    traceRef: null,
  }));
  await updateQuery(db().collection('tripSummaries').where('customerUid', '==', uid), () => ({
    customerUid: null,
    pickupAddressSummary: '',
    destinationAddressSummary: '',
  }));
}

async function sendDeletionCompletionEmail(email: string, uid: string): Promise<void> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return;
  try {
    const apiKey = RESEND_API_KEY.value();
    const from = RESEND_FROM_EMAIL.value();
    if (!apiKey || !from) return;
    const idempotencyKey = createHash('sha256').update(`account-deletion:${uid}`).digest('hex');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `drivx-account-deletion-${idempotencyKey}`,
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: 'Your DrivX account has been deleted',
        text: 'Your DrivX account and associated profile data have been deleted. Records legally required for payments, tax or disputes may remain in anonymized form. If you did not request this, contact DrivX support.',
        html: '<p>Your DrivX account and associated profile data have been deleted.</p><p>Records legally required for payments, tax or disputes may remain in anonymized form.</p><p>If you did not request this, contact DrivX support.</p>',
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { name?: unknown };
      console.error(JSON.stringify({ level: 'error', fn: 'accountDeletion', phase: 'completion_email', code: String(body.name ?? `http_${response.status}`) }));
    }
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', fn: 'accountDeletion', phase: 'completion_email', code: (error as { code?: string }).code ?? 'unknown' }));
  }
}

async function purgeAccount(uid: string, job: FirebaseFirestore.DocumentData): Promise<void> {
  const bookings = await userBookings(uid);
  const bookingIds = bookings.map((booking) => booking.id);
  await removeBookingLinkedData(uid, bookings);
  await clearRealtimeIdentity(uid, bookingIds);

  const phone = typeof job.phoneNumberE164 === 'string' ? job.phoneNumberE164 : '';
  const email = typeof job.email === 'string' ? job.email.toLowerCase() : '';
  const globalDeletes: Promise<number>[] = [
    deleteQuery(db().collection('ratings').where('raterUid', '==', uid)),
    deleteQuery(db().collection('ratings').where('ratedUid', '==', uid)),
    deleteOwnedSupportTickets(uid).then(() => 0),
    deleteQuery(db().collectionGroup('messages').where('authorUid', '==', uid)),
    deleteQuery(db().collection('rewardReferrals').where('referrerUid', '==', uid)),
    deleteQuery(db().collection('rewardReferrals').where('referredUid', '==', uid)),
    deleteQuery(db().collection('rewardPayouts').where('uid', '==', uid)),
    deleteQuery(db().collection('rewardCouponUsage').where('uid', '==', uid)),
    deleteQuery(db().collection('rewardCodes').where('uid', '==', uid)),
    deleteQuery(db().collection('whatsappAnnouncementDeliveries').where('uid', '==', uid)),
    deleteQuery(db().collection('whatsappConversationLinks').where('selectedAccountUid', '==', uid)),
    deleteQuery(db().collection('tripTrackingShares').where('createdByUid', '==', uid)),
    deleteQuery(db().collection('notificationPushOutbox').where('uid', '==', uid)),
    deleteQuery(db().collection('emailDeliveryEvents').where('recipientUid', '==', uid)),
    deleteQuery(db().collection('supportEmailEvents').where('recipientUid', '==', uid)),
    ...(phone ? [
      deleteQuery(db().collection('whatsappInboundMessages').where('senderPhoneE164', '==', phone)),
      deleteQuery(db().collection('whatsappConversationLinks').where('senderPhoneE164', '==', phone)),
      deleteQuery(db().collection('whatsappAnnouncementDeliveries').where('recipient', '==', phone)),
    ] : []),
    ...(email ? [deleteQuery(db().collection('emailDeliveryEvents').where('recipient', '==', email))] : []),
    ...[
      db().collection('adminAuditLogs').where('targetId', '==', uid),
      db().collection('adminAuditLogs').where('actorUid', '==', uid),
    ].map((query) => queryAll(query).then(async (rows) => {
      const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
      for (let offset = 0; offset < unique.length; offset += PAGE_SIZE) {
        const batch = db().batch();
        unique.slice(offset, offset + PAGE_SIZE).forEach((row) => {
          const data = row.data();
          const isTarget = data.targetId === uid;
          batch.update(row.ref, {
            actorUid: data.actorUid === uid ? null : data.actorUid ?? null,
            targetId: isTarget ? 'deleted-account' : data.targetId ?? null,
            ...(isTarget ? { before: null, after: null, reason: null } : {}),
          });
        });
        if (unique.length > 0) await batch.commit();
      }
      return unique.length;
    })),
  ];
  await Promise.all(globalDeletes);

  await Promise.all([
    db().recursiveDelete(db().doc(`users/${uid}`)),
    db().recursiveDelete(db().doc(`customerProfiles/${uid}`)),
    db().recursiveDelete(db().doc(`driverProfiles/${uid}`)),
    db().recursiveDelete(db().doc(`savedPlaces/${uid}`)),
    db().recursiveDelete(db().doc(`rewardAccounts/${uid}`)),
    db().doc(`driverRewardPayoutRequests/${uid}`).delete().catch(() => undefined),
    clearStoragePrefix(`avatars/${uid}/`),
    clearStoragePrefix(`drivers/${uid}/`),
  ]);
}

async function processDeletionJob(uid: string): Promise<void> {
  const jobRef = db().doc(`accountDeletionJobs/${uid}`);
  const now = Date.now();
  const job = await db().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(jobRef);
    if (!snapshot.exists || snapshot.get('status') === 'complete') return null;
    const leaseUntilMs = Number(snapshot.get('leaseUntilMs') ?? 0);
    if (snapshot.get('status') === 'processing' && leaseUntilMs > now) return null;
    const next = {
      ...snapshot.data(),
      status: 'processing',
      leaseUntilMs: now + LEASE_MS,
      attempts: Number(snapshot.get('attempts') ?? 0) + 1,
    };
    transaction.set(jobRef, next);
    return next as FirebaseFirestore.DocumentData;
  });
  if (!job) return;

  try {
    await purgeAccount(uid, job);
    try {
      await authAdmin().deleteUser(uid);
    } catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    }
    await sendDeletionCompletionEmail(
      typeof job.completionEmail === 'string' ? job.completionEmail : '',
      uid,
    );
    await jobRef.delete();
  } catch (error) {
    await jobRef.set({ status: 'pending', leaseUntilMs: 0, lastErrorAtMs: Date.now() }, { merge: true });
    throw error;
  }
}

/** Shared implementation for the callable and the authenticated Hosting gateway. */
export async function requestAccountDeletionForCaller(
  caller: Caller,
  data: unknown,
  token: Record<string, unknown>,
): Promise<{ accepted: true; status: 'deletion_requested' }> {
  const input = parseInput(requestSchema, data);
  if (caller.claims.admin || caller.claims.ops || (!holdsRole(caller.claims, 'customer') && !holdsRole(caller.claims, 'driver'))) {
    throw permissionDenied('Only a customer or driver account can be deleted here.');
  }
  if (input.confirmation !== 'DELETE') throw permissionDenied('Confirm account deletion in the app first.');

  const userRef = db().doc(`users/${caller.uid}`);
  const jobRef = db().doc(`accountDeletionJobs/${caller.uid}`);
  const driverRef = db().doc(`driverProfiles/${caller.uid}`);
  const [user, existingJob, bookings] = await Promise.all([userRef.get(), jobRef.get(), userBookings(caller.uid)]);
  if (existingJob.exists) {
    try {
      await authAdmin().updateUser(caller.uid, { disabled: true });
      await authAdmin().revokeRefreshTokens(caller.uid);
    } catch {
      // The scheduled deletion worker still owns the durable request.
    }
    return { accepted: true, status: 'deletion_requested' as const };
  }
  const active = bookings.filter((booking) => !TRIP_TERMINAL_STATUSES.includes(String(booking.get('status')) as never));
  if (active.length > 0) {
    throw failedPrecondition('Complete or cancel your open bookings before deleting your DrivX account.');
  }

  const account = user.data() ?? {};
  const phoneNumberE164 = String(account.phoneNumberE164 ?? token.phone_number ?? '');
  const email = String(account.email ?? token.email ?? '');
  const completionEmail = token.email_verified === true ? email : '';
  const role = holdsRole(caller.claims, 'driver') ? 'driver' : 'customer';
  await db().runTransaction(async (transaction) => {
    const [latestUser, latestJob, driverProfile, activeCustomerBookings, activeDriverBookings] = await Promise.all([
      transaction.get(userRef), transaction.get(jobRef), transaction.get(driverRef),
      transaction.get(db().collection('bookings')
        .where('customerUid', '==', caller.uid)
        .where('status', 'in', ACTIVE_BOOKING_STATUSES)),
      transaction.get(db().collection('bookings')
        .where('assignedDriverUid', '==', caller.uid)
        .where('status', 'in', ACTIVE_BOOKING_STATUSES)),
    ]);
    if (latestJob.exists) return;
    if (!activeCustomerBookings.empty || !activeDriverBookings.empty) {
      throw failedPrecondition('Complete or cancel your open bookings before deleting your DrivX account.');
    }
    const latest = latestUser.data() ?? account;
    transaction.set(userRef, {
      ...latest,
      uid: caller.uid,
      phoneNumberE164: String(latest.phoneNumberE164 ?? phoneNumberE164),
      role: latest.role ?? role,
      accountStatus: 'deletion_requested',
      deletionScheduledAtMs: Date.now(),
    });
    transaction.create(jobRef, {
      uid: caller.uid,
      phoneNumberE164,
      email,
      completionEmail,
      status: 'pending',
      attempts: 0,
      requestedAtMs: Date.now(),
      leaseUntilMs: 0,
    });
    if (driverProfile.exists) {
      transaction.set(driverRef, {
        accountStatus: 'suspended',
        availabilityState: 'offline',
        availabilitySinceMs: null,
        updatedAtMs: Date.now(),
      }, { merge: true });
    }
  });

  // The job is already durable if the Auth service is briefly unavailable; the
  // retried Firestore worker will still remove the account and its data.
  try {
    await authAdmin().updateUser(caller.uid, { disabled: true });
    await authAdmin().revokeRefreshTokens(caller.uid);
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', fn: 'requestAccountDeletion', uid: caller.uid, phase: 'disable_auth', code: (error as { code?: string }).code ?? 'unknown' }));
  }
  return { accepted: true, status: 'deletion_requested' as const };
}

/** User-facing endpoint: creates an idempotent deletion job and disables sign-in immediately. */
export const requestAccountDeletion = onCall(CALLABLE_OPTIONS, async (request: CallableRequest<unknown>) =>
  requestAccountDeletionForCaller(
    requireAuth(request),
    request.data,
    request.auth!.token as Record<string, unknown>,
  ));

export const finalizeAccountDeletion = onDocumentCreated(
  { region: REGION, document: 'accountDeletionJobs/{uid}', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL], retry: true, memory: '1GiB', timeoutSeconds: 540, maxInstances: 3 },
  async (event) => {
    if (event.data) await processDeletionJob(event.params.uid);
  },
);

/** Recover a job if its Firestore trigger failed or its worker lease expired. */
export const retryAccountDeletionJobs = onSchedule(
  { region: REGION, schedule: 'every 5 minutes', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL], memory: '1GiB', timeoutSeconds: 540, maxInstances: 1 },
  async () => {
    const now = Date.now();
    const jobs = await db().collection('accountDeletionJobs')
      .where('status', 'in', ['pending', 'processing'])
      .limit(10)
      .get();
    for (const job of jobs.docs) {
      if (job.get('status') === 'processing' && Number(job.get('leaseUntilMs') ?? 0) > now) continue;
      try {
        await processDeletionJob(job.id);
      } catch (error) {
        console.error(JSON.stringify({ level: 'error', fn: 'retryAccountDeletionJobs', uid: job.id, code: (error as { code?: string }).code ?? 'unknown' }));
      }
    }
  },
);
