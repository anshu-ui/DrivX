import { readBusinessSettlement } from './businessAccounts';
import { onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { DRIVER_ON_DUTY_STATUSES, isActiveTrip, isCancellable, RTDB_PATHS, type BookingStatus } from '@drivx/domain';
import { authAdmin, bucket, db, epochMs, rtdb, serverTimestamp, writeAuditLog } from '../lib/admin';
import { CALLABLE_OPTIONS, CASHFREE_APP_ID, CASHFREE_SECRET_KEY } from '../lib/config';
import { failedPrecondition, notFound, parseInput } from '../lib/errors';
import { requireAdmin, requireStaffCaller, type Caller } from '../lib/guards';
import { prepareOnboardingFeeForReset } from '../lib/onboardingFeeReset';

const reason = z.string().trim().min(8).max(400);

type Data = Record<string, unknown>;
const plainText = (value: unknown, fallback = ''): string => typeof value === 'string' && value.trim() ? value.trim() : fallback;
const rowObject = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const placeText = (value: unknown): string => plainText(rowObject(value).label, 'Location unavailable');

/**
 * Read-only, staff-only aggregate for the Admin operations monitor. It returns
 * only the fields needed to triage dispatch, pickup waits, delivery, and
 * support; phone numbers, email addresses, trip coordinates, and message text
 * stay out of this dashboard response.
 */
export async function getOperationsMonitorForCaller(caller: Caller): Promise<Data> {
  requireStaffCaller(caller);
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
  const store = db();

  const [unassignedSnapshot, waitingSnapshot, assignmentsSnapshot, invoicesSnapshot, whatsappSnapshot, ...ticketSnapshots] = await Promise.all([
    store.collection('bookings').where('status', 'in', ['requested', 'searching_driver']).limit(100).get(),
    store.collection('bookings').where('status', '==', 'driver_arrived').limit(100).get(),
    // This matches the deployed collection-group index (status + offeredAtMs).
    // Assignment response timestamps use both Firestore Timestamp and numeric
    // values, so filtering on updatedAtMs would require a separate group index.
    store.collectionGroup('assignments')
      .where('status', 'in', ['offered', 'accepted', 'declined', 'expired', 'revoked'])
      .where('offeredAtMs', '>=', sevenDaysAgo)
      .orderBy('offeredAtMs', 'desc')
      .limit(120)
      .get(),
    // Invoice records save completedAtMs as an epoch number, matching the
    // booking and invoice snapshot contracts. Compare numbers to numbers so
    // recent invoices appear in this monitor.
    store.collection('tripInvoices').where('completedAtMs', '>=', thirtyDaysAgo).orderBy('completedAtMs', 'desc').limit(100).get(),
    store.collection('whatsappTripUpdateEvents').orderBy('updatedAtMs', 'desc').limit(120).get(),
    ...['open', 'in_progress', 'awaiting_customer'].map((status) => store.collection('supportTickets').where('status', '==', status).limit(100).get()),
  ]);

  const assignmentDocs = assignmentsSnapshot.docs
    .filter((doc) => (epochMs(doc.get('updatedAtMs')) ?? epochMs(doc.get('offeredAtMs')) ?? 0) >= sevenDaysAgo)
    .sort((a, b) => (epochMs(b.get('updatedAtMs')) ?? epochMs(b.get('offeredAtMs')) ?? 0) - (epochMs(a.get('updatedAtMs')) ?? epochMs(a.get('offeredAtMs')) ?? 0))
    .slice(0, 80);
  const recentWhatsappDocs = whatsappSnapshot.docs.filter((doc) => (epochMs(doc.get('updatedAtMs')) ?? 0) >= sevenDaysAgo);
  const bookingIds = [...new Set(assignmentDocs.map((doc) => plainText(doc.get('bookingId'))).filter(Boolean))];
  const driverUids = [...new Set(assignmentDocs.map((doc) => plainText(doc.get('driverUid'))).filter(Boolean))];
  const [assignmentBookings, assignmentDrivers] = await Promise.all([
    bookingIds.length ? store.getAll(...bookingIds.map((id) => store.doc(`bookings/${id}`))) : Promise.resolve([]),
    driverUids.length ? store.getAll(...driverUids.map((uid) => store.doc(`driverProfiles/${uid}`))) : Promise.resolve([]),
  ]);
  const bookingById = new Map(assignmentBookings.filter((doc) => doc.exists).map((doc) => [doc.id, doc.data() ?? {}]));
  const driverByUid = new Map(assignmentDrivers.filter((doc) => doc.exists).map((doc) => [doc.id, doc.data() ?? {}]));

  const bookings = unassignedSnapshot.docs
    .filter((doc) => !plainText(doc.get('assignedDriverUid')))
    .map((doc) => {
      const data = doc.data();
      const updatedAtMs = epochMs(data.updatedAtMs);
      return {
        id: doc.id,
        reference: plainText(data.reference, doc.id),
        status: plainText(data.status, 'unknown'),
        pickup: placeText(data.pickup),
        destination: placeText(data.destination),
        updatedAtMs,
        ageMinutes: updatedAtMs === null ? null : Math.max(0, Math.floor((now - updatedAtMs) / 60_000)),
        serviceType: plainText(data.serviceTypeId, 'booking'),
      };
    }).sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));

  const waits = waitingSnapshot.docs.map((doc) => {
    const data = doc.data();
    const pricing = rowObject(data.pricingRuleSnapshot);
    const startMs = epochMs(data.waitingStartedAtMs) ?? epochMs(data.arrivalConfirmedAtMs);
    return {
      id: doc.id,
      reference: plainText(data.reference, doc.id),
      pickup: placeText(data.pickup),
      driverName: plainText(rowObject(data.driver).fullName, 'Assigned driver'),
      arrivalConfirmedAtMs: epochMs(data.arrivalConfirmedAtMs),
      waitingStartedAtMs: startMs,
      pickupWaitingMinutes: typeof data.pickupWaitingMinutes === 'number' ? data.pickupWaitingMinutes : null,
      freeMinutes: Number.isFinite(Number(pricing.includedWaitMinutes)) ? Number(pricing.includedWaitMinutes) : 10,
      ratePaise: Number.isFinite(Number(pricing.waitChargePerMinutePaise)) ? Number(pricing.waitChargePerMinutePaise) : 200,
    };
  }).sort((a, b) => (b.waitingStartedAtMs ?? 0) - (a.waitingStartedAtMs ?? 0));

  const assignmentEvents = assignmentDocs.map((doc) => {
    const data = doc.data();
    const bookingId = plainText(data.bookingId);
    const driverUid = plainText(data.driverUid);
    const booking = bookingById.get(bookingId) ?? {};
    const driver = driverByUid.get(driverUid) ?? {};
    const updatedAtMs = epochMs(data.updatedAtMs);
    const expiresAtMs = epochMs(data.expiresAtMs);
    const status = plainText(data.status, 'unknown');
    return {
      id: doc.id,
      bookingId,
      reference: plainText(booking.reference, bookingId || 'Booking'),
      driverName: plainText(driver.fullName, 'Driver'),
      status: status === 'offered' && expiresAtMs !== null && expiresAtMs <= now ? 'expired' : status,
      strategy: plainText(data.strategy, 'dispatch'),
      offeredAtMs: epochMs(data.offeredAtMs),
      respondedAtMs: epochMs(data.respondedAtMs),
      updatedAtMs,
      expiresAtMs,
      declineReason: /^[a-z0-9_-]{1,48}$/i.test(plainText(data.declineReason)) ? plainText(data.declineReason) : '',
    };
  }).sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));

  const invoices = invoicesSnapshot.docs.map((doc) => {
    const data = doc.data();
    const customer = rowObject(data.customer);
    const driver = rowObject(data.driver);
    return {
      bookingId: doc.id,
      reference: plainText(data.reference, doc.id),
      completedAtMs: epochMs(data.completedAtMs),
      pdfStatus: plainText(data.pdfStatus, 'pending'),
      customer: {
        pdfStatus: plainText(customer.pdfStatus, typeof customer.storagePath === 'string' ? 'ready' : 'pending'),
        emailStatus: plainText(customer.emailStatus, plainText(data.customerEmailStatus, 'pending')),
        whatsappStatus: plainText(customer.whatsappStatus, 'pending'),
      },
      driver: {
        pdfStatus: plainText(driver.pdfStatus, typeof driver.storagePath === 'string' ? 'ready' : 'pending'),
        emailStatus: plainText(driver.emailStatus, plainText(data.driverEmailStatus, 'pending')),
        whatsappStatus: plainText(driver.whatsappStatus, 'pending'),
      },
    };
  });

  const supportTickets = ticketSnapshots.flatMap((snapshot) => snapshot.docs).map((doc) => {
    const data = doc.data();
    return {
      id: doc.id,
      subject: plainText(data.subject, 'Support request').slice(0, 100),
      status: plainText(data.status, 'open'),
      priority: plainText(data.priority, 'normal'),
      channel: plainText(data.channel, 'app'),
      forRole: plainText(data.forRole, 'customer'),
      bookingReference: plainText(data.bookingReference),
      updatedAtMs: epochMs(data.updatedAtMs),
    };
  }).sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));

  const whatsappEvents = recentWhatsappDocs.flatMap((doc) => {
    const data = doc.data();
    const updatedAtMs = epochMs(data.updatedAtMs);
    if (updatedAtMs === null || updatedAtMs < sevenDaysAgo) return [];
    const bookingId = plainText(data.bookingId);
    const rawError = plainText(data.error);
    return [{
      id: doc.id,
      bookingId,
      reference: plainText(bookingById.get(bookingId)?.reference, bookingId || 'Booking'),
      side: plainText(data.side, 'customer'),
      state: plainText(data.stateKey, 'trip update').replaceAll('_', ' '),
      status: plainText(data.status, 'unknown'),
      updatedAtMs,
      errorCode: /^[a-z0-9_]{1,80}$/i.test(rawError) ? rawError : '',
    }];
  });

  return { sampledAtMs: now, unassignedBookings: bookings, pickupWaits: waits, assignmentEvents, invoices, supportTickets, whatsappEvents };
}

/**
 * Restart a driver's application while retaining the Auth UID and all ledger
 * records. This deliberately is not an Auth-user delete: the phone can sign in
 * again, paid money remains auditable, and private submitted paperwork is
 * removed so the driver can upload a fresh set.
 */
export const resetDriverOnboarding = onCall({
  ...CALLABLE_OPTIONS,
  secrets: [CASHFREE_APP_ID, CASHFREE_SECRET_KEY],
}, async (request) => {
  const actor = requireAdmin(request);
  const input = parseInput(z.object({ driverUid: z.string().min(1).max(128), reason }), request.data);
  const profileRef = db().doc(`driverProfiles/${input.driverUid}`);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) throw notFound('Driver profile not found.');

  const [bookings, dues, onboardingDue, documents] = await Promise.all([
    db().collection('bookings').where('assignedDriverUid', '==', input.driverUid)
      .where('status', 'in', [...DRIVER_ON_DUTY_STATUSES]).limit(1).get(),
    profileRef.collection('dues').get(),
    profileRef.collection('dues').doc('onboarding_fee').get(),
    profileRef.collection('documents').get(),
  ]);
  const active = bookings.docs[0];
  if (active) throw failedPrecondition(`Finish active booking ${String(active.get('reference') ?? active.id)} before resetting this driver.`);
  const unpaidCommission = dues.docs.find((row) => row.get('kind') === 'commission' && row.get('status') === 'unpaid');
  if (unpaidCommission) throw failedPrecondition('Clear this driver’s trip remittances before resetting onboarding.');
  await prepareOnboardingFeeForReset(input.driverUid);
  const fee = (await onboardingDue.ref.get()).data() ?? {};

  const filePaths = documents.docs
    .flatMap((row) => [row.get('storagePath'), row.get('backStoragePath')])
    .filter((path): path is string => typeof path === 'string' && path.length > 0);
  if (filePaths.some((path) => !path.startsWith(`drivers/${input.driverUid}/`) && !path.startsWith(`avatars/${input.driverUid}/`))) {
    throw failedPrecondition('A document has an unexpected storage path. Review it before resetting onboarding.');
  }
  await Promise.all(filePaths.map((path) => bucket().file(path).delete({ ignoreNotFound: true })));
  await bucket().deleteFiles({ prefix: `avatars/${input.driverUid}/` });
  await bucket().deleteFiles({ prefix: `drivers/${input.driverUid}/` });
  await db().recursiveDelete(profileRef.collection('documents'));
  const oldZone = typeof profileSnap.get('zoneId') === 'string' ? profileSnap.get('zoneId') as string : null;
  await profileRef.set({
    fullName: null,
    email: null,
    vehicleMake: null,
    vehicleModel: null,
    vehiclePlate: null,
    serviceTypeIds: [],
    zoneId: null,
    dutyTermsVersion: null,
    verificationStatus: 'not_started',
    applicationSubmittedAtMs: null,
    verifiedAtMs: null,
    verifiedByUid: null,
    rejectionReason: null,
    driverId: null,
    availabilityState: 'offline',
    availabilitySinceMs: null,
    photoUrl: null,
    updatedAtMs: serverTimestamp(),
  }, { merge: true });
  await Promise.allSettled([
    rtdb().ref(RTDB_PATHS.driverLocation(input.driverUid)).remove(),
    rtdb().ref(RTDB_PATHS.presence(input.driverUid)).remove(),
    ...(oldZone ? [rtdb().ref(RTDB_PATHS.dispatchGrid(oldZone, input.driverUid)).remove()] : []),
  ]);

  const user = await authAdmin().getUser(input.driverUid);
  await authAdmin().setCustomUserClaims(input.driverUid, {
    ...user.customClaims,
    role: 'driver',
    driverVerified: false,
    roles: [...new Set([...(Array.isArray(user.customClaims?.roles) ? user.customClaims.roles as string[] : []), 'driver'])],
  });
  await writeAuditLog({
    actorUid: actor.uid,
    actorRole: 'admin',
    action: 'driver_onboarding_reset',
    targetType: 'driver',
    targetId: input.driverUid,
    before: { verificationStatus: profileSnap.get('verificationStatus'), driverId: profileSnap.get('driverId') ?? null, documentCount: documents.size, onboardingFeeStatus: fee.status ?? null },
    after: { verificationStatus: 'not_started', driverId: null, documentCount: 0, onboardingFeeStatus: fee.status ?? null },
    reason: input.reason,
  });
  return { reset: true, documentsRemoved: documents.size, paidOnboardingFeePreserved: fee.status === 'paid', uid: input.driverUid };
});

/** Suspend/reactivate a driver without deleting their identity, history, or wallet ledger. */
export const adminSetDriverAccountStatus = onCall(CALLABLE_OPTIONS, async (request) => {
  const actor = requireAdmin(request);
  const input = parseInput(z.object({ driverUid: z.string().min(1).max(128), status: z.enum(['active', 'suspended']), reason }), request.data);
  const profileRef = db().doc(`driverProfiles/${input.driverUid}`);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) throw notFound('Driver profile not found.');
  const profile = profileSnap.data() ?? {};
  const oldZone = typeof profile.zoneId === 'string' ? profile.zoneId : null;
  if (input.status === 'suspended') {
    const active = await db().collection('bookings')
      .where('assignedDriverUid', '==', input.driverUid)
      .where('status', 'in', [...DRIVER_ON_DUTY_STATUSES])
      .limit(1).get();
    const activeBooking = active.docs[0];
    if (activeBooking) {
      throw failedPrecondition(`This driver has an active trip (${String(activeBooking.get('reference') ?? activeBooking.id)}). Let it finish before suspending the account.`);
    }
  }
  await profileRef.set({
    accountStatus: input.status,
    availabilityState: 'offline',
    availabilitySinceMs: null,
    accountStatusUpdatedAtMs: serverTimestamp(),
    accountStatusUpdatedByUid: actor.uid,
    updatedAtMs: serverTimestamp(),
  }, { merge: true });
  await Promise.allSettled([
    rtdb().ref(RTDB_PATHS.driverLocation(input.driverUid)).remove(),
    rtdb().ref(RTDB_PATHS.presence(input.driverUid)).update({ state: 'offline', location: null, updatedAtMs: Date.now() }),
    ...(oldZone ? [rtdb().ref(RTDB_PATHS.dispatchGrid(oldZone, input.driverUid)).remove()] : []),
  ]);
  const auditLogId = await writeAuditLog({
    actorUid: actor.uid, actorRole: 'admin', action: input.status === 'suspended' ? 'driver_account_suspended' : 'driver_account_reactivated',
    targetType: 'driver', targetId: input.driverUid,
    before: { accountStatus: profile.accountStatus ?? 'active', availabilityState: profile.availabilityState ?? 'offline' },
    after: { accountStatus: input.status, availabilityState: 'offline' }, reason: input.reason,
  });
  return { driverUid: input.driverUid, status: input.status, auditLogId };
});

/** Admin closure and hiding are soft actions; financial and event history remain. */
export const adminManageBooking = onCall(CALLABLE_OPTIONS, async (request) => {
  const actor = requireAdmin(request);
  const input = parseInput(z.object({ bookingId: z.string().min(8).max(128), action: z.enum(['cancel', 'archive']), reason }), request.data);
  const ref = db().doc(`bookings/${input.bookingId}`);
  const snapshot = await ref.get();
  if (!snapshot.exists) throw notFound('Booking not found.');
  const booking = snapshot.data() ?? {};
  const status = String(booking.status ?? '');
  if (input.action === 'cancel' && status !== 'cancelled' && !isCancellable(status as BookingStatus)) {
    throw failedPrecondition(isActiveTrip(status as BookingStatus) ? 'A started trip cannot be cancelled in Admin. Contact support and preserve its trip record.' : 'Only open, not-yet-started bookings can be cancelled.');
  }
  if (input.action === 'archive' && !['cancelled', 'completed'].includes(status)) {
    throw failedPrecondition('Only completed or cancelled bookings can be archived. Archive hides the row but keeps its financial and audit history.');
  }
  if (input.action === 'cancel' && status !== 'cancelled') {
    const assignments = await ref.collection('assignments').get();
    const driverUid = typeof booking.assignedDriverUid === 'string' ? booking.assignedDriverUid : null;
    await db().runTransaction(async (tx) => {
      const live = await tx.get(ref);
      const latest = live.data() ?? {};
      if (!isCancellable(String(latest.status ?? '') as BookingStatus)) throw failedPrecondition('Booking state changed; reload and review before cancelling.');
      const settlement = await readBusinessSettlement(tx, latest, 0);
      if (settlement) settlement.apply();
      tx.update(ref, {
        ...(settlement ? { businessReservation: settlement.reservation } : {}),
        status: 'cancelled',
        cancellation: { by: 'admin', reasonCode: 'other', reasonText: input.reason, atMs: serverTimestamp(), feePaise: 0, refundEligible: false },
        updatedAtMs: serverTimestamp(), stateVersion: Number(latest.stateVersion ?? 0) + 1,
      });
      for (const row of assignments.docs) {
        if (['offered', 'accepted'].includes(String(row.get('status')))) tx.update(row.ref, { status: 'revoked', respondedAtMs: Date.now(), updatedAtMs: serverTimestamp(), revokeReason: 'admin_cancelled' });
      }
      if (driverUid) tx.set(db().doc(`driverProfiles/${driverUid}`), { availabilityState: 'offline', availabilitySinceMs: null, updatedAtMs: serverTimestamp() }, { merge: true });
      const eventRef = ref.collection('events').doc(`ev-admin-cancelled-${Date.now()}`);
      tx.set(eventRef, { id: eventRef.id, bookingId: input.bookingId, type: 'booking_cancelled', atMs: serverTimestamp(), actor: { uid: actor.uid, role: 'admin' }, location: null, geofenceKind: null, fromStatus: status, toStatus: 'cancelled', payload: { reason: input.reason, estimatedTotalPaise: latest.estimate?.totalPaise ?? null }, requestId: null });
    });
    if (driverUid) {
      await Promise.allSettled([
        rtdb().ref(RTDB_PATHS.activeBooking(input.bookingId)).remove(),
        rtdb().ref(`authz/${input.bookingId}`).remove(),
        rtdb().ref(RTDB_PATHS.driverLocation(driverUid)).remove(),
        rtdb().ref(RTDB_PATHS.presence(driverUid)).update({ state: 'offline', location: null, updatedAtMs: Date.now() }),
      ]);
    }
  } else if (input.action === 'archive') {
    await ref.set({ adminArchivedAtMs: serverTimestamp(), adminArchivedByUid: actor.uid, adminArchiveReason: input.reason, updatedAtMs: serverTimestamp() }, { merge: true });
  }
  const auditLogId = await writeAuditLog({ actorUid: actor.uid, actorRole: 'admin', action: input.action === 'cancel' ? 'booking_cancelled_by_admin' : 'booking_archived_by_admin', targetType: 'booking', targetId: input.bookingId, before: { status, archived: booking.adminArchivedAtMs != null }, after: { status: input.action === 'cancel' ? 'cancelled' : status, archived: input.action === 'archive' || booking.adminArchivedAtMs != null }, reason: input.reason });
  return { bookingId: input.bookingId, action: input.action, auditLogId };
});
