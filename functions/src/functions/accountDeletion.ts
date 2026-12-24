import { deleteTripCondition } from './tripCondition';
import { createHash } from 'node:crypto';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { BOOKING_STATUSES, holdsRole, TRIP_TERMINAL_STATUSES } from '@drivx/domain';
import { z } from 'zod';
import { authAdmin, bucket, db, deleteField, epochMs, rtdb } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION, RESEND_API_KEY, RESEND_FROM_EMAIL, CASHFREE_APP_ID, CASHFREE_SECRET_KEY } from '../lib/config';
import { reconcileDriverDues } from '../lib/reconcileDriverDues';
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
  pendingTripChange: deleteField(),
  plannedEndAtMs: deleteField(),
  rescheduleDispatchPending: deleteField(),
  whatsappUpdatesOptIn: deleteField(),
  conditionReportOptIn: deleteField(),
  customerRating: deleteField(),
  preferredDriverUid: deleteField(),
  preferredDriverName: deleteField(),
  preferredDriverSourceBookingId: deleteField(),
  pickup: deleteField(),
  destination: deleteField(),
  stops: deleteField(),
  stopReachedAtMs: deleteField(),
  businessAccountId: deleteField(),
  businessReservation: deleteField(),
  pickupGeofence: deleteField(),
  destinationGeofence: deleteField(),
  customerPreferences: deleteField(),
  routeGeometryRef: deleteField(),
  routePolyline: deleteField(),
  pickupRoutePolyline: deleteField(),
  'cancellation.reasonText': deleteField(),
};
const DRIVER_TRIP_REDACTION: Record<string, unknown> = {
  pendingTripChange: deleteField(),
  assignedDriverUid: null,
  driver: deleteField(),
  preferredDriverUid: deleteField(),
  preferredDriverName: deleteField(),
  preferredDriverSourceBookingId: deleteField(),
};
const PREFERRED_DRIVER_REDACTION: Record<string, unknown> = {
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
  const [asCustomer, asDriver, asPreferredDriver, asBackupDriver, asBackupActor] = await Promise.all([
    queryAll(db().collection('bookings').where('customerUid', '==', uid)),
    queryAll(db().collection('bookings').where('assignedDriverUid', '==', uid)),
    queryAll(db().collection('bookings').where('preferredDriverUid', '==', uid)),
    queryAll(db().collection('bookings').where('backupRelease.driverUid', '==', uid)),
    queryAll(db().collection('bookings').where('backupRelease.by', '==', uid)),
  ]);
  return [...new Map([...asCustomer, ...asDriver, ...asPreferredDriver, ...asBackupDriver, ...asBackupActor].map((document) => [document.id, document])).values()];
}

async function deleteOwnedSupportTickets(uid: string, phoneNumberE164: string): Promise<void> {
  const [opened, linkedFromWhatsApp, phoneLinked] = await Promise.all([
    queryAll(db().collection('supportTickets').where('openedByUid', '==', uid)),
    queryAll(db().collection('supportTickets').where('whatsappUserUid', '==', uid)),
    phoneNumberE164
      ? queryAll(db().collection('supportTickets').where('whatsappPhoneE164', '==', phoneNumberE164))
      : Promise.resolve([]),
  ]);
  const tickets = [...new Map([...opened, ...linkedFromWhatsApp, ...phoneLinked].map((ticket) => [ticket.id, ticket])).values()];
  await Promise.all(tickets.map(async (ticket) => {
    await Promise.all([
      deleteQuery(db().collection('supportEmailEvents').where('ticketId', '==', ticket.id)),
      db().recursiveDelete(ticket.ref),
    ]);
  }));
}

async function removeBusinessMembership(uid: string): Promise<void> {
  const ref = db().doc('businessMemberships/' + uid);
  await db().runTransaction(async (tx) => {
    const member = await tx.get(ref);
    const accountId = member.get('accountId');
    if (typeof accountId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
      tx.delete(db().doc('businessAccounts/' + accountId + '/members/' + uid));
    }
    if (member.exists) tx.delete(ref);
  });
}

async function clearStoragePrefix(prefix: string): Promise<void> {
  const [files] = await bucket().getFiles({ prefix });
  // A concurrent retry may already have removed an object. Keep processing the
  // remaining objects and surface any real Storage errors individually.
  for (let offset = 0; offset < files.length; offset += 10) {
    await Promise.all(files.slice(offset, offset + 10).map((file) => file.delete({ ignoreNotFound: true })));
  }
}

function deletionFailureDetails(error: unknown): { code: string; category: string } {
  const detail = Array.isArray(error) ? error[0] : error;
  const rawCode = (detail as { code?: unknown } | null)?.code;
  const code = typeof rawCode === 'number' || (typeof rawCode === 'string' && /^[a-zA-Z0-9_/-]{1,80}$/.test(rawCode))
    ? String(rawCode) : 'unknown';
  const message = String((detail as { message?: unknown } | null)?.message ?? '');
  const category = /index.*(?:required|ready)|requires.*index/i.test(message) ? 'index'
    : /permission|forbidden/i.test(message) ? 'permission'
    : /bucket|storage/i.test(message) ? 'storage'
    : /verification found/i.test(message) ? 'verification'
    : /deadline|timed out/i.test(message) ? 'timeout' : 'other';
  return { code, category };
}

const deletionFailures = new WeakMap<object, { phase: string; code: string; category: string }>();

async function deletionStep<T>(phase: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const details = { phase, ...deletionFailureDetails(error) };
    if (error && typeof error === 'object' && !deletionFailures.has(error)) deletionFailures.set(error, details);
    console.error(JSON.stringify({ fn: 'accountDeletion', ...details }));
    throw error;
  }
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
    const isCustomer = data.customerUid === uid;
    const isAssignedDriver = data.assignedDriverUid === uid;
    const isPreferredDriver = data.preferredDriverUid === uid;
    const isTripParticipant = isCustomer || isAssignedDriver;
    const backup = data.backupRelease as { driverUid?: string; by?: string } | undefined;
    if (backup?.driverUid === uid || backup?.by === uid) {
      patch.backupRelease = { ...backup, ...(backup.driverUid === uid ? { driverUid: null } : {}),
        ...(backup.by === uid ? { by: null, reason: 'Account removed' } : {}) };
    }
    if (isCustomer) Object.assign(patch, CUSTOMER_TRIP_REDACTION);
    if (isAssignedDriver) Object.assign(patch, DRIVER_TRIP_REDACTION);
    else if (isPreferredDriver) Object.assign(patch, PREFERRED_DRIVER_REDACTION);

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
      if (isTripParticipant && typeof summary.get('traceRef') === 'string') summaryPatch.traceRef = null;
      if (Object.keys(summaryPatch).length > 0) await summaryRef.update(summaryPatch);
    }

    if (isTripParticipant) {
      // Issued invoices and their PDFs are retained for statutory accounting.
      // A preferred driver alone must not erase another participant's records.
      await deletionStep('condition_storage', deleteTripCondition(booking.id));
      await deletionStep('trace_storage', clearStoragePrefix(`trip-traces/${booking.id}/`));
      await Promise.all([
        db().recursiveDelete(db().doc('fareReviews/' + booking.id)),
        db().recursiveDelete(booking.ref.collection('events')),
        db().recursiveDelete(booking.ref.collection('assignments')),
        db().doc(`otpCodes/${booking.id}_trip_start`).delete(),
        db().doc(`otpCodes/${booking.id}_trip_end`).delete(),
        deleteQuery(db().collection('driverSpeedIncidents').where('bookingId', '==', booking.id)),
        deleteQuery(db().collection('tripTrackingShares').where('bookingId', '==', booking.id)),
        deleteQuery(db().collection('emailDeliveryEvents').where('bookingId', '==', booking.id)),
        deleteQuery(db().collection('whatsappBookingDeliveryEvents').where('bookingId', '==', booking.id)),
        deleteQuery(db().collection('whatsappTripUpdateEvents').where('bookingId', '==', booking.id)),
        deleteQuery(db().collection('whatsappTripInvoiceDeliveryEvents').where('bookingId', '==', booking.id)),
        rtdb().ref(`activeBookings/${booking.id}/speedSafety`).remove(),
      ]);
    }

    // Keep the booking linked until child records and traces are purged. If a
    // cleanup step fails, the retried job can
    // still find this booking and finish its nested cleanup before anonymizing
    // the owner fields below.
    if (Object.keys(patch).length > 0) await booking.ref.update(patch);
  }

  // Retain payment/refund amounts and provider references needed for accounting,
  // while removing every account link and personal contact field.
  const anonymizeFinancialRecord = (data: FirebaseFirestore.DocumentData) => {
    const patch: Record<string, unknown> = {};
    const ownedFields = ['customerUid', 'driverUid', 'uid', 'actorUid'].filter((field) => data[field] === uid);
    if (ownedFields.length === 0) return null;
    for (const field of ownedFields) patch[field] = null;
    const customerOwned = data.customerUid === uid;
    const driverOwned = data.driverUid === uid;
    for (const field of [
      ...(customerOwned ? ['customerName', 'customerPhone', 'customerEmail'] : []),
      ...(driverOwned ? ['driverName', 'driverPhone', 'driverEmail'] : []),
      ...(data.uid === uid || data.actorUid === uid ? ['name', 'fullName', 'phone', 'phoneNumber', 'email'] : []),
      'failureReason',
    ]) patch[field] = deleteField();
    if (data.reason != null) patch.reason = '';
    return patch as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>;
  };
  await Promise.all([
    ...['customerUid', 'driverUid', 'uid', 'actorUid'].map((field) => updateQuery(
      db().collection('payments').where(field, '==', uid), anonymizeFinancialRecord,
    )),
    ...['customerUid', 'driverUid', 'uid', 'actorUid'].map((field) => updateQuery(
      db().collection('refunds').where(field, '==', uid), anonymizeFinancialRecord,
    )),
  ]);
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


async function retainBillingRecords(uid: string): Promise<void> {
  await deletionStep('payment_reconciliation', reconcileDriverDues(uid));
  // Keep issued invoice snapshots and PDFs intact while removing the live
  // account links and delivery contacts for the deleting participant.
  for (const side of ['customer', 'driver'] as const) {
    await updateQuery(db().collection('tripInvoices').where(`${side}Uid`, '==', uid), () => ({
      [`${side}Uid`]: null,
      [`${side}Email`]: deleteField(),
      [`${side}.recipientEmail`]: deleteField(),
      [`${side}.recipientPhone`]: deleteField(),
    }));
  }
  const dues = await queryAll(db().collection(`driverProfiles/${uid}/dues`).where('status', '==', 'paid'));
  for (const due of dues) {
    const data = due.data();
    const key = createHash('sha256').update(`${uid}:${due.id}`).digest('hex');
    const fields = [
      'kind', 'bookingId', 'currency', 'basePaise', 'rate', 'commissionablePaise',
      'gstRate', 'gstPaise', 'fareTaxPaise', 'fareTaxRate', 'gstType', 'tdsBasePaise',
      'tdsRate', 'tdsPaise', 'totalPaise', 'method', 'reference', 'providerOrderId',
      'providerPaymentId', 'recordedAtMs', 'createdAtMs', 'updatedAtMs',
    ];
    const record = Object.fromEntries(fields.filter((field) => data[field] !== undefined).map((field) => [field, data[field]]));
    await db().doc(`retainedDriverBillingRecords/${key}`).set({ ...record, retentionReason: 'tax_and_payment_records' }, { merge: true });
  }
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
        text: 'Your DrivX account and associated profile data have been deleted. Issued invoices and required billing records may be retained for tax and accounting. If you did not request this, contact DrivX support.',
        html: '<p>Your DrivX account and associated profile data have been deleted.</p><p>Issued invoices and required billing records may be retained for tax and accounting.</p><p>If you did not request this, contact DrivX support.</p>',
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
  await deletionStep('billing_retention', retainBillingRecords(uid));
  const bookings = await deletionStep('find_bookings', userBookings(uid));
  const bookingIds = bookings
    .filter((booking) => booking.get('customerUid') === uid || booking.get('assignedDriverUid') === uid)
    .map((booking) => booking.id);
  await deletionStep('booking_cleanup', removeBookingLinkedData(uid, bookings));
  await deletionStep('realtime_cleanup', clearRealtimeIdentity(uid, bookingIds));

  const phone = typeof job.phoneNumberE164 === 'string' ? job.phoneNumberE164 : '';
  const email = typeof job.email === 'string' ? job.email.toLowerCase() : '';
  const insightSubject = createHash('sha256').update(uid).digest('hex');
  const globalDeletes: Promise<number>[] = [
    deleteQuery(db().collection('bookingFunnelSessions').where('subjectKey', '==', insightSubject)),
    db().doc('bookingFunnelRate/' + insightSubject).delete().then(() => 0),
    db().doc('driverEarningGoals/' + uid).delete().then(() => 0),
    db().doc('customerTripTemplates/' + uid).delete().then(() => 0),
    deleteQuery(db().collection('ratings').where('raterUid', '==', uid)),
    deleteQuery(db().collection('ratings').where('ratedUid', '==', uid)),
    deleteOwnedSupportTickets(uid, phone).then(() => 0),
    deleteQuery(db().collectionGroup('messages').where('authorUid', '==', uid)),
    deleteQuery(db().collectionGroup('assignments').where('driverUid', '==', uid)),
    deleteQuery(db().collectionGroup('events').where('actorUid', '==', uid)),
    deleteQuery(db().collectionGroup('events').where('actor.uid', '==', uid)),
    deleteQuery(db().collection('otpCodes').where('issuedToUid', '==', uid)),
    deleteQuery(db().collection('otpCodes').where('verifiedByUid', '==', uid)),
    deleteQuery(db().collection('rewardReferrals').where('referrerUid', '==', uid)),
    deleteQuery(db().collection('rewardReferrals').where('referredUid', '==', uid)),
    updateQuery(db().collection('rewardPayouts').where('uid', '==', uid), () => ({
      uid: null, reason: deleteField(),
    })).then(() => 0),
    updateQuery(db().collection('paymentFailures').where('driverUid', '==', uid), () => ({
      driverUid: null,
    })).then(() => 0),
    updateQuery(db().collection('paymentReconciliationAlerts').where('driverUid', '==', uid), () => ({
      driverUid: null,
    })).then(() => 0),
    deleteQuery(db().collection('rewardCouponUsage').where('uid', '==', uid)),
    deleteQuery(db().collection('rewardCodes').where('uid', '==', uid)),
    deleteQuery(db().collection('whatsappAnnouncementDeliveries').where('uid', '==', uid)),
    deleteQuery(db().collection('whatsappConversationLinks').where('selectedAccountUid', '==', uid)),
    deleteQuery(db().collection('whatsappBookingDeliveryEvents').where('customerUid', '==', uid)),
    deleteQuery(db().collection('whatsappBookingDeliveryEvents').where('driverUid', '==', uid)),
    deleteQuery(db().collection('whatsappTripUpdateEvents').where('recipientUid', '==', uid)),
    deleteQuery(db().collection('whatsappTripInvoiceDeliveryEvents').where('recipientUid', '==', uid)),
    deleteQuery(db().collection('tripTrackingShares').where('createdByUid', '==', uid)),
    deleteQuery(db().collection('notificationPushOutbox').where('uid', '==', uid)),
    deleteQuery(db().collection('pushDeviceOwners').where('uid', '==', uid)),
    deleteQuery(db().collection('emailDeliveryEvents').where('recipientUid', '==', uid)),
    deleteQuery(db().collection('supportEmailEvents').where('recipientUid', '==', uid)),
    ...(phone ? [
      deleteQuery(db().collection('whatsappInboundMessages').where('senderPhoneE164', '==', phone)),
      deleteQuery(db().collection('whatsappConversationLinks').where('senderPhoneE164', '==', phone)),
      deleteQuery(db().collection('whatsappAnnouncementDeliveries').where('recipient', '==', phone)),
      deleteQuery(db().collection('whatsappTripUpdateEvents').where('recipientPhone', '==', phone)),
      deleteQuery(db().collection('whatsappTripInvoiceDeliveryEvents').where('recipient', '==', phone)),
    ] : []),
    ...(email ? [deleteQuery(db().collection('emailDeliveryEvents').where('recipient', '==', email))] : []),
    ...(email ? [deleteQuery(db().collection('supportEmailEvents').where('recipient', '==', email))] : []),
    Promise.all([
      db().collection('adminAuditLogs').where('targetId', '==', uid),
      db().collection('adminAuditLogs').where('actorUid', '==', uid),
      db().collection('adminAuditLogs').where('after.uid', '==', uid),
      db().collection('adminAuditLogs').where('before.uid', '==', uid),
    ].map(queryAll)).then(async (pages) => {
      const unique = [...new Map(pages.flat().map((row) => [row.id, row])).values()];
      for (let offset = 0; offset < unique.length; offset += PAGE_SIZE) {
        const batch = db().batch();
        unique.slice(offset, offset + PAGE_SIZE).forEach((row) => {
          const data = row.data();
          const isActor = data.actorUid === uid;
          const isTarget = data.targetId === uid;
          const isSnapshot = data.before?.uid === uid || data.after?.uid === uid;
          batch.update(row.ref, {
            actorUid: isActor ? null : data.actorUid ?? null,
            targetId: isTarget ? 'deleted-account' : data.targetId ?? null,
            ...(isTarget || isActor || isSnapshot ? { before: null, after: null, reason: null } : {}),
          });
        });
        if (unique.length > 0) await batch.commit();
      }
      return unique.length;
    }),
  ];
  await deletionStep('linked_records', Promise.all(globalDeletes));

  await deletionStep('profile_cleanup', Promise.all([
    removeBusinessMembership(uid),
    db().recursiveDelete(db().doc(`users/${uid}`)),
    db().recursiveDelete(db().doc(`customerProfiles/${uid}`)),
    db().recursiveDelete(db().doc(`driverProfiles/${uid}`)),
    db().recursiveDelete(db().doc(`savedPlaces/${uid}`)),
    db().recursiveDelete(db().doc(`rewardAccounts/${uid}`)),
    db().doc(`driverRewardPayoutRequests/${uid}`).delete().catch(() => undefined),
    clearStoragePrefix(`avatars/${uid}/`),
    clearStoragePrefix(`drivers/${uid}/`),
  ]));
}

/** Do not remove the Auth identity until the known account pointers are gone. */
async function assertAccountPurged(uid: string, job: FirebaseFirestore.DocumentData): Promise<void> {
  const phone = typeof job.phoneNumberE164 === 'string' ? job.phoneNumberE164 : '';
  const email = typeof job.email === 'string' ? job.email.toLowerCase() : '';
  const rootRefs = [
    db().doc(`users/${uid}`),
    db().doc(`customerProfiles/${uid}`),
    db().doc(`driverProfiles/${uid}`),
    db().doc(`savedPlaces/${uid}`),
    db().doc(`rewardAccounts/${uid}`),
    db().doc(`driverRewardPayoutRequests/${uid}`),
  ];
  const residualQueries: FirebaseFirestore.Query[] = [
    ...['customerUid', 'assignedDriverUid', 'preferredDriverUid', 'backupRelease.driverUid', 'backupRelease.by'].map((field) =>
      db().collection('bookings').where(field, '==', uid)),
    ...['customerUid', 'driverUid'].map((field) => db().collection('tripSummaries').where(field, '==', uid)),
    db().collection('supportTickets').where('openedByUid', '==', uid),
    db().collection('supportTickets').where('whatsappUserUid', '==', uid),
    db().collection('ratings').where('raterUid', '==', uid),
    db().collection('ratings').where('ratedUid', '==', uid),
    db().collectionGroup('assignments').where('driverUid', '==', uid),
    db().collectionGroup('events').where('actorUid', '==', uid),
    db().collectionGroup('events').where('actor.uid', '==', uid),
    db().collectionGroup('messages').where('authorUid', '==', uid),
    db().collection('rewardReferrals').where('referrerUid', '==', uid),
    db().collection('rewardReferrals').where('referredUid', '==', uid),
    db().collection('rewardPayouts').where('uid', '==', uid),
    db().collection('paymentFailures').where('driverUid', '==', uid),
    db().collection('rewardCouponUsage').where('uid', '==', uid),
    db().collection('rewardCodes').where('uid', '==', uid),
    db().collection('whatsappAnnouncementDeliveries').where('uid', '==', uid),
    db().collection('whatsappConversationLinks').where('selectedAccountUid', '==', uid),
    db().collection('whatsappBookingDeliveryEvents').where('customerUid', '==', uid),
    db().collection('whatsappBookingDeliveryEvents').where('driverUid', '==', uid),
    db().collection('whatsappTripUpdateEvents').where('recipientUid', '==', uid),
    db().collection('whatsappTripInvoiceDeliveryEvents').where('recipientUid', '==', uid),
    db().collection('tripTrackingShares').where('createdByUid', '==', uid),
    db().collection('notificationPushOutbox').where('uid', '==', uid),
    db().collection('emailDeliveryEvents').where('recipientUid', '==', uid),
    db().collection('supportEmailEvents').where('recipientUid', '==', uid),
    db().collection('otpCodes').where('issuedToUid', '==', uid),
    db().collection('otpCodes').where('verifiedByUid', '==', uid),
    ...['customerUid', 'driverUid', 'uid', 'actorUid'].map((field) => db().collection('payments').where(field, '==', uid)),
    ...['customerUid', 'driverUid', 'uid', 'actorUid'].map((field) => db().collection('refunds').where(field, '==', uid)),
    ...[
      db().collection('adminAuditLogs').where('actorUid', '==', uid),
      db().collection('adminAuditLogs').where('targetId', '==', uid),
      db().collection('adminAuditLogs').where('after.uid', '==', uid),
      db().collection('adminAuditLogs').where('before.uid', '==', uid),
    ],
    ...(phone ? [
      db().collection('supportTickets').where('whatsappPhoneE164', '==', phone),
      db().collection('whatsappInboundMessages').where('senderPhoneE164', '==', phone),
      db().collection('whatsappConversationLinks').where('senderPhoneE164', '==', phone),
      db().collection('whatsappAnnouncementDeliveries').where('recipient', '==', phone),
      db().collection('whatsappTripUpdateEvents').where('recipientPhone', '==', phone),
      db().collection('whatsappTripInvoiceDeliveryEvents').where('recipient', '==', phone),
    ] : []),
    ...(email ? [
      db().collection('emailDeliveryEvents').where('recipient', '==', email),
      db().collection('supportEmailEvents').where('recipient', '==', email),
    ] : []),
  ];
  const [roots, residuals] = await Promise.all([
    db().getAll(...rootRefs),
    Promise.all(residualQueries.map((query) => query.limit(1).get())),
  ]);
  if (roots.some((snapshot) => snapshot.exists) || residuals.some((snapshot) => !snapshot.empty)) {
    throw new Error('Account deletion verification found account-linked data that still needs cleanup.');
  }
}

/** Phone and email can be reused by a new account. Never erase their records. */
async function scopedDeletionContacts(uid: string, job: FirebaseFirestore.DocumentData): Promise<FirebaseFirestore.DocumentData> {
  const matches = async (lookup: Promise<{ uid: string }>): Promise<boolean> => {
    try { return (await lookup).uid === uid; }
    catch (error) {
      if ((error as { code?: string }).code === 'auth/user-not-found') return false;
      throw error;
    }
  };
  const phone = typeof job.phoneNumberE164 === 'string' ? job.phoneNumberE164 : '';
  const email = typeof job.email === 'string' ? job.email : '';
  const [samePhone, sameEmail] = await Promise.all([
    phone ? matches(authAdmin().getUserByPhoneNumber(phone)) : Promise.resolve(false),
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? matches(authAdmin().getUserByEmail(email)) : Promise.resolve(false),
  ]);
  return { ...job, phoneNumberE164: samePhone ? phone : '', email: sameEmail ? email : '' };
}

async function queueOrphanDriverCleanup(uid: string): Promise<boolean> {
  const jobRef = db().doc(`accountDeletionJobs/${uid}`);
  return db().runTransaction(async (tx) => {
    const [job, profile] = await Promise.all([tx.get(jobRef), tx.get(db().doc(`driverProfiles/${uid}`))]);
    if (job.exists || !profile.exists) return false;
    tx.create(jobRef, {
      uid, origin: 'orphan_driver', phoneNumberE164: '', email: '', completionEmail: '',
      status: 'pending', attempts: 0, requestedAtMs: Date.now(), leaseUntilMs: 0,
    });
    return true;
  });
}

/** Repair old Auth-only deletions after a phone has been registered again. */
export const reconcileOrphanDriverProfiles = onSchedule(
  { region: REGION, schedule: 'every 15 minutes', memory: '256MiB', timeoutSeconds: 120, maxInstances: 1 },
  async () => {
    const stateRef = db().doc('maintenanceState/orphanDriverProfiles');
    const state = await stateRef.get();
    const cursor = typeof state.get('cursor') === 'string' ? state.get('cursor') as string : '';
    let query: FirebaseFirestore.Query = db().collection('driverProfiles').orderBy(FieldPath.documentId())
      .select('phoneE164', 'createdAtMs', 'updatedAtMs').limit(100);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    const found = page.docs.length ? await authAdmin().getUsers(page.docs.map((doc) => ({ uid: doc.id }))) : null;
    let queued = 0;
    for (const missing of found?.notFound ?? []) {
      if (!('uid' in missing)) continue;
      const profile = page.docs.find((doc) => doc.id === missing.uid);
      const phone = profile?.get('phoneE164');
      const modified = epochMs(profile?.get('updatedAtMs')) ?? epochMs(profile?.get('createdAtMs'));
      if (typeof phone !== 'string' || !/^\+[1-9]\d{7,14}$/.test(phone) || modified === null || Date.now() - modified < 24 * 60 * 60 * 1000) continue;
      try {
        const owner = await authAdmin().getUserByPhoneNumber(phone);
        if (owner.uid !== missing.uid && await queueOrphanDriverCleanup(missing.uid)) queued++;
      } catch (error) {
        if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
      }
    }
    await stateRef.set({ cursor: page.size === 100 ? page.docs.at(-1)?.id ?? null : null, scannedAtMs: Date.now() });
    if (queued) console.log(JSON.stringify({ fn: 'reconcileOrphanDriverProfiles', queued }));
  },
);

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
    if (job.origin === 'orphan_driver') {
      try {
        await authAdmin().getUser(uid);
        await jobRef.set({ status: 'needs_review', leaseUntilMs: 0, lastErrorPhase: 'identity_exists' }, { merge: true });
        return;
      } catch (error) {
        if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
      }
    }
    const bookings = await userBookings(uid);
    if (bookings.some((booking) => (booking.get('customerUid') === uid || booking.get('assignedDriverUid') === uid) &&
      !TRIP_TERMINAL_STATUSES.includes(String(booking.get('status')) as never))) {
      await jobRef.set({ status: 'needs_review', leaseUntilMs: 0, lastErrorPhase: 'active_booking' }, { merge: true });
      return;
    }
    const scopedJob = await scopedDeletionContacts(uid, job);
    await purgeAccount(uid, scopedJob);
    await deletionStep('verification', assertAccountPurged(uid, scopedJob));
    try {
      await deletionStep('auth_delete', authAdmin().deleteUser(uid));
    } catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    }
    await sendDeletionCompletionEmail(
      typeof job.completionEmail === 'string' && job.completionEmail === scopedJob.email ? job.completionEmail : '',
      uid,
    );
    const receiptId = createHash('sha256').update(`account-deletion:${uid}`).digest('hex');
    const phone = typeof job.phoneNumberE164 === 'string' ? job.phoneNumberE164 : '';
    const completedAtMs = Date.now();
    const batch = db().batch();
    batch.set(db().doc(`accountDeletionReceipts/${receiptId}`), {
      status: 'complete', phoneLast4: phone ? phone.slice(-4) : null,
      requestedAtMs: job.requestedAtMs ?? null, completedAtMs,
      retainedCategories: ['issued_invoices', 'paid_billing_records'],
      expiresAt: Timestamp.fromMillis(completedAtMs + 90 * 24 * 60 * 60 * 1000),
    });
    batch.delete(jobRef);
    await batch.commit();
  } catch (error) {
    const failure = error && typeof error === 'object' ? deletionFailures.get(error) : undefined;
    await jobRef.set({
      status: 'pending', leaseUntilMs: 0, lastErrorAtMs: Date.now(),
      lastErrorPhase: failure?.phase ?? 'unknown',
      lastErrorCode: failure?.code ?? 'unknown',
      lastErrorCategory: failure?.category ?? 'other',
    }, { merge: true });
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
  const active = bookings.filter((booking) =>
    (booking.get('customerUid') === caller.uid || booking.get('assignedDriverUid') === caller.uid) &&
    !TRIP_TERMINAL_STATUSES.includes(String(booking.get('status')) as never),
  );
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
  { region: REGION, document: 'accountDeletionJobs/{uid}', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL, CASHFREE_APP_ID, CASHFREE_SECRET_KEY], retry: true, memory: '1GiB', timeoutSeconds: 540, maxInstances: 3 },
  async (event) => {
    if (event.data) await processDeletionJob(event.params.uid);
  },
);

/** Recover a job if its Firestore trigger failed or its worker lease expired. */
export const retryAccountDeletionJobs = onSchedule(
  { region: REGION, schedule: 'every 5 minutes', secrets: [RESEND_API_KEY, RESEND_FROM_EMAIL, CASHFREE_APP_ID, CASHFREE_SECRET_KEY], memory: '1GiB', timeoutSeconds: 540, maxInstances: 1 },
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
