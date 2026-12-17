import { onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { BOOKING_STATUSES, TRIP_TERMINAL_STATUSES, holdsRole } from '@drivx/domain';
import { authAdmin, db, epochMs, serverTimestamp, writeAuditLog } from '../lib/admin';
import { CALLABLE_OPTIONS } from '../lib/config';
import { failedPrecondition, notFound, parseInput, permissionDenied } from '../lib/errors';
import { requireAdmin, requireAdminCaller, type Caller } from '../lib/guards';

const uidSchema = z.string().min(1).max(128).regex(/^[^/]+$/);
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), phone: z.string().max(32).optional(), cursor: z.string().max(2048).optional() }),
  z.object({ action: z.literal('detail'), uid: uidSchema, cursor: uidSchema.optional() }),
  z.object({ action: z.literal('status'), uid: uidSchema, status: z.enum(['active', 'suspended']), reason: z.string().trim().min(8).max(400) }),
  z.object({ action: z.literal('deletions') }),
]);
const activeStatuses = BOOKING_STATUSES.filter((status) => !(TRIP_TERMINAL_STATUSES as readonly string[]).includes(status));
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const phoneNumber = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  throw failedPrecondition('Enter a complete phone number, including the country code for non-Indian numbers.');
};

async function customerRows(accounts: import('firebase-admin/auth').UserRecord[]) {
  const candidates = accounts.filter((user) => user.phoneNumber && !user.customClaims?.admin && !user.customClaims?.ops);
  if (!candidates.length) return [];
  const refs = candidates.flatMap((user) => [db().doc(`users/${user.uid}`), db().doc(`customerProfiles/${user.uid}`)]);
  const snapshots = await db().getAll(...refs);
  return candidates.flatMap((user, index) => {
    const account = snapshots[index * 2]?.data() ?? {};
    const profile = snapshots[index * 2 + 1]?.data() ?? {};
    const hasProfile = snapshots[index * 2 + 1]?.exists;
    const claims = user.customClaims ?? {};
    if (!hasProfile && account.role !== 'customer' && Object.keys(claims).length > 0 &&
        !holdsRole(claims as never, 'customer')) return [];
    return [{
      uid: user.uid, phone: user.phoneNumber ?? '', name: text(profile.fullName) || text(account.displayName) || user.displayName || '',
      email: text(profile.email) || text(account.email) || user.email || '',
      status: text(account.accountStatus) || 'not_provisioned', disabled: user.disabled,
      createdAtMs: epochMs(account.createdAtMs) ?? Date.parse(user.metadata.creationTime),
      lastSignInAtMs: user.metadata.lastSignInTime ? Date.parse(user.metadata.lastSignInTime) : null,
      hasDriver: Array.isArray(user.customClaims?.roles) && user.customClaims.roles.includes('driver'),
    }];
  });
}

export async function manageAdminCustomersForCaller(caller: Caller, raw: unknown) {
  const actor = requireAdminCaller(caller);
  const input = parseInput(inputSchema, raw);
  if (input.action === 'list') {
    if (input.phone?.trim()) {
      try {
        const user = await authAdmin().getUserByPhoneNumber(phoneNumber(input.phone));
        return { items: await customerRows([user]), nextCursor: null };
      } catch (error) {
        if ((error as { code?: string }).code === 'auth/user-not-found') return { items: [], nextCursor: null };
        throw error;
      }
    }
    const page = await authAdmin().listUsers(50, input.cursor);
    return { items: await customerRows(page.users), nextCursor: page.pageToken ?? null };
  }
  if (input.action === 'deletions') {
    const [pending, completed] = await Promise.all([
      db().collection('accountDeletionJobs').orderBy('requestedAtMs', 'desc').limit(100).get(),
      db().collection('accountDeletionReceipts').orderBy('completedAtMs', 'desc').limit(100).get(),
    ]);
    return {
      pending: pending.docs.map((doc) => ({
        id: doc.id, status: doc.get('status'), phone: text(doc.get('phoneNumberE164')),
        phoneLast4: text(doc.get('phoneNumberE164')).slice(-4),
        requestedAtMs: doc.get('requestedAtMs') ?? null, attempts: doc.get('attempts') ?? 0,
        phase: doc.get('lastErrorPhase') ?? null, code: doc.get('lastErrorCode') ?? null,
      })),
      completed: completed.docs.map((doc) => ({
        id: doc.id, status: doc.get('status'), phoneLast4: doc.get('phoneLast4') ?? null,
        requestedAtMs: doc.get('requestedAtMs') ?? null, completedAtMs: doc.get('completedAtMs') ?? null,
        retainedCategories: doc.get('retainedCategories') ?? [],
      })),
    };
  }
  const user = await authAdmin().getUser(input.uid);
  const rows = await customerRows([user]);
  if (!rows.length) throw permissionDenied('This account is not a customer account.');
  if (input.action === 'status') {
    if (input.uid === actor.uid) throw permissionDenied('You cannot change your own staff account.');
    const userRef = db().doc(`users/${input.uid}`);
    const driverRef = db().doc(`driverProfiles/${input.uid}`);
    const jobRef = db().doc(`accountDeletionJobs/${input.uid}`);
    const prior = await db().runTransaction(async (tx) => {
      const [account, job, driver, customerTrips, driverTrips] = await Promise.all([
        tx.get(userRef), tx.get(jobRef), tx.get(driverRef),
        tx.get(db().collection('bookings').where('customerUid', '==', input.uid).where('status', 'in', activeStatuses).limit(1)),
        tx.get(db().collection('bookings').where('assignedDriverUid', '==', input.uid).where('status', 'in', activeStatuses).limit(1)),
      ]);
      if (!account.exists) throw notFound('Account profile not found.');
      if (job.exists || ['deletion_requested', 'deleted'].includes(String(account.get('accountStatus')))) {
        throw failedPrecondition('A deletion is in progress. A deleted account cannot be reactivated.');
      }
      if (input.status === 'suspended' && (!customerTrips.empty || !driverTrips.empty)) {
        throw failedPrecondition('Finish or cancel active bookings before suspending this account.');
      }
      const previous = account.get('accountStatus') ?? 'active';
      tx.update(userRef, { accountStatus: input.status, accountStatusUpdatedAtMs: serverTimestamp() });
      if (driver.exists && input.status === 'suspended') {
        tx.set(driverRef, {
          suspensionPreviousStatus: driver.get('accountStatus') ?? 'active',
          accountStatus: 'suspended', availabilityState: 'offline', availabilitySinceMs: null,
        }, { merge: true });
      } else if (driver.exists && driver.get('suspensionPreviousStatus')) {
        tx.set(driverRef, { accountStatus: driver.get('suspensionPreviousStatus'), suspensionPreviousStatus: null }, { merge: true });
      }
      return previous;
    });
    try {
      await authAdmin().updateUser(input.uid, { disabled: input.status === 'suspended' });
      if (input.status === 'suspended') await authAdmin().revokeRefreshTokens(input.uid);
      else if ((await jobRef.get()).exists) {
        await authAdmin().updateUser(input.uid, { disabled: true });
        throw failedPrecondition('Deletion started while the account was being reactivated.');
      }
    } catch (error) {
      if (input.status === 'active') await userRef.set({ accountStatus: 'suspended' }, { merge: true });
      throw error;
    }
    await writeAuditLog({ actorUid: actor.uid, actorRole: 'admin', action: 'customer_account_status', targetType: 'customer',
      targetId: input.uid, before: { status: prior }, after: { status: input.status }, reason: input.reason });
    return { status: input.status };
  }
  const bookingQuery = db().collection('bookings').where('customerUid', '==', input.uid).orderBy('createdAtMs', 'desc');
  let pageQuery: FirebaseFirestore.Query = bookingQuery.limit(50);
  if (input.cursor) {
    const cursor = await db().doc(`bookings/${input.cursor}`).get();
    if (!cursor.exists || cursor.get('customerUid') !== input.uid) throw failedPrecondition('Invalid booking cursor.');
    pageQuery = pageQuery.startAfter(cursor);
  }
  const [bookings, count] = await Promise.all([pageQuery.get(), db().collection('bookings').where('customerUid', '==', input.uid).count().get()]);
  const profile = (await db().doc(`customerProfiles/${input.uid}`).get()).data() ?? {};
  const driverUids = [...new Set(bookings.docs.map((doc) => text(doc.get('assignedDriverUid'))).filter(Boolean))];
  const drivers = driverUids.length ? await db().getAll(...driverUids.map((uid) => db().doc(`driverProfiles/${uid}`))) : [];
  const driverMap = new Map(drivers.map((doc) => [doc.id, doc.data() ?? {}]));
  const items = bookings.docs.map((doc) => {
    const data = doc.data();
    const driverUid = text(data.assignedDriverUid);
    const driver = driverMap.get(driverUid) ?? {};
    const fare = object(data.finalFare ?? data.runningFare ?? data.estimate);
    return {
      id: doc.id, reference: text(data.reference) || doc.id, status: text(data.status), service: text(data.serviceTypeId),
      pickup: text(object(data.pickup).label), destination: text(object(data.destination).label),
      createdAtMs: epochMs(data.createdAtMs), scheduledForMs: epochMs(data.scheduledForMs),
      driverUid, driverName: text(object(data.driver).fullName) || text(driver.fullName),
      driverPhone: text(object(data.driver).phoneE164) || text(driver.phoneE164),
      farePaise: typeof fare.totalPaise === 'number' ? fare.totalPaise : null,
      taxPaise: typeof fare.taxPaise === 'number' ? fare.taxPaise : null,
      paymentStatus: text(data.paymentStatus),
    };
  });
  await writeAuditLog({ actorUid: actor.uid, actorRole: 'admin', action: 'customer_details_viewed', targetType: 'customer', targetId: input.uid });
  return {
    customer: rows[0],
    profile: {
      defaultPickup: text(object(profile.defaultPickup).label),
      preferredCarTypes: Array.isArray(profile.preferredCarTypes) ? profile.preferredCarTypes.filter((value): value is string => typeof value === 'string') : [],
      preferredTransmission: text(profile.preferredTransmission),
      ratingAverage: typeof profile.ratingAverage === 'number' ? profile.ratingAverage : null,
      ratingCount: typeof profile.ratingCount === 'number' ? profile.ratingCount : 0,
      privacy: { marketingOptIn: object(profile.privacy).marketingOptIn === true, whatsappMarketingOptIn: object(profile.privacy).whatsappMarketingOptIn === true },
    },
    bookingCount: count.data().count, bookings: items, nextCursor: bookings.size === 50 ? bookings.docs.at(-1)?.id ?? null : null,
  };
}
export const manageAdminCustomers = onCall(CALLABLE_OPTIONS, (request) => manageAdminCustomersForCaller(requireAdmin(request), request.data));
