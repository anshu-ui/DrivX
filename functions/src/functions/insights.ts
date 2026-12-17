import { createHash } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { RTDB_PATHS } from '@drivx/domain';
import { db, epochMs, rtdb, serverTimestamp, writeAuditLog } from '../lib/admin';
import { cashfreeCredentials, fetchCashfreeOrder } from '../lib/cashfree';
import { onboardingFeeAmounts } from '../lib/dues';
import { requireAdmin, requireAdminCaller, requireAuth, requireCustomerCaller, requireDriver, requireDriverCaller, requireStaff, requireStaffCaller, type Caller } from '../lib/guards';
import { CALLABLE_OPTIONS, CASHFREE_APP_ID, CASHFREE_SECRET_KEY } from '../lib/config';
import { areaCell, FUNNEL_STAGES, funnelCounts, insightWindow } from '../lib/insightMetrics';
import { reconcileDriverDues } from '../lib/reconcileDriverDues';

const periodSchema = z.object({ period: z.enum(['today', '24h', '7d']).default('today') });
const failureCodes = ['invalid-argument', 'unauthenticated', 'permission-denied', 'failed-precondition',
  'not-found', 'resource-exhausted', 'unavailable', 'deadline-exceeded', 'internal', 'unknown'] as const;
const eventSchema = z.object({
  sessionId: z.string().uuid(),
  stage: z.enum(FUNNEL_STAGES),
  platform: z.enum(['android', 'ios', 'web', 'other']),
  serviceTypeId: z.string().regex(/^[a-z0-9_-]{1,48}$/i).optional(),
  bookingId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  failureCode: z.enum(failureCodes).optional(),
});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const str = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;

/** Best-effort, pseudonymous session events. A confirmed event must reference the caller's booking. */
export async function trackBookingFunnelForCaller(caller: Caller, raw: unknown) {
  requireCustomerCaller(caller);
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid funnel event.');
  const input = parsed.data;
  if (input.stage === 'confirmed') {
    if (input.bookingId !== 'bk-' + input.sessionId) throw new HttpsError('invalid-argument', 'Matching booking required.');
    const booking = await db().doc('bookings/' + input.bookingId).get();
    if (!booking.exists || booking.get('customerUid') !== caller.uid) {
      throw new HttpsError('permission-denied', 'Booking does not belong to this account.');
    }
  }
  const now = Date.now();
  const ref = db().doc('bookingFunnelSessions/' + hash(caller.uid + ':' + input.sessionId));
  const rate = db().doc('bookingFunnelRate/' + hash(caller.uid));
  await db().runTransaction(async (tx) => {
    const [session, counter] = await Promise.all([tx.get(ref), tx.get(rate)]);
    if (session.exists && session.get(input.stage) === true) return;
    const minute = Math.floor(now / 60_000);
    const count = counter.get('minute') === minute ? Number(counter.get('count') ?? 0) : 0;
    if (count >= 60) return;
    tx.set(rate, { minute, count: count + 1, expiresAtMs: new Date(now + 86_400_000) });
    tx.set(ref, {
      ...(!session.exists ? { subjectKey: hash(caller.uid), startedAtMs: now, platform: input.platform, expiresAtMs: new Date(now + 90 * 86_400_000) } : {}),
      ...(input.serviceTypeId ? { serviceTypeId: input.serviceTypeId } : {}),
      ...(input.stage === 'submit_failed' ? { failureCode: input.failureCode ?? 'unknown' } : {}),
      opened: true, [input.stage]: true, updatedAtMs: now,
    }, { merge: true });
  });
  return { ok: true };
}

export async function getBookingConversionForCaller(caller: Caller, raw: unknown) {
  requireStaffCaller(caller);
  const parsed = periodSchema.safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid report period.');
  const now = Date.now();
  const start = insightWindow(parsed.data.period, now);
  const snap = await db().collection('bookingFunnelSessions').where('startedAtMs', '>=', start)
    .orderBy('startedAtMs', 'desc').limit(5001).get();
  const rows = snap.docs.slice(0, 5000).map((doc) => doc.data());
  const groups = (field: string) => {
    const map = new Map<string, Array<Record<string, unknown>>>();
    for (const row of rows) {
      const key = str(row[field], 'unknown');
      const group = map.get(key) ?? [];
      group.push(row); map.set(key, group);
    }
    return [...map].map(([key, values]) => ({ key, counts: funnelCounts(values) }))
      .sort((a, b) => b.counts.opened - a.counts.opened);
  };
  return { sampledAtMs: now, startMs: start, limited: snap.size > 5000, counts: funnelCounts(rows),
    platforms: groups('platform'), services: groups('serviceTypeId'),
    failures: Object.entries(rows.reduce<Record<string, number>>((totals, row) => {
      if (row.submit_failed === true) {
        const code = str(row.failureCode, 'unknown');
        totals[code] = (totals[code] ?? 0) + 1;
      }
      return totals;
    }, {})).sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, count })) };
}

export async function getDemandMapForCaller(caller: Caller, raw: unknown) {
  requireStaffCaller(caller);
  const parsed = periodSchema.safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid report period.');
  const now = Date.now();
  const start = insightWindow(parsed.data.period, now);
  const bookings = db().collection('bookings');
  // Current records use Firestore timestamps. Older imported records may use epoch numbers.
  const [timestampRows, numericRows, profiles, pending] = await Promise.all([
    bookings.where('createdAtMs', '>=', Timestamp.fromMillis(start)).orderBy('createdAtMs', 'desc').limit(2001).get(),
    bookings.where('createdAtMs', '>=', start).where('createdAtMs', '<=', now).orderBy('createdAtMs', 'desc').limit(2001).get(),
    db().collection('driverProfiles').where('availabilityState', '==', 'online').limit(501).get(),
    bookings.where('status', 'in', ['requested', 'searching_driver']).limit(501).get(),
  ]);
  const cells = new Map<string, { id: string; lat: number; lng: number; zone: string; bookings: number; online: number; pending: number }>();
  const getCell = (lat: unknown, lng: unknown, zone: string) => {
    const cell = areaCell(lat, lng);
    if (!cell) return null;
    let entry = cells.get(cell.id);
    if (!entry) { entry = { ...cell, zone, bookings: 0, online: 0, pending: 0 }; cells.set(cell.id, entry); }
    if (!entry.zone && zone) entry.zone = zone;
    return entry;
  };
  const all = [...timestampRows.docs, ...numericRows.docs]
    .sort((a, b) => (epochMs(b.get('createdAtMs')) ?? 0) - (epochMs(a.get('createdAtMs')) ?? 0));
  for (const row of all.slice(0, 2000)) {
    const data = row.data(); const location = object(object(data.pickup).location);
    const cell = getCell(location.lat, location.lng, str(data.zoneId));
    if (cell) cell.bookings++;
  }
  for (const row of pending.docs.slice(0, 500)) {
    if (row.get('assignedDriverUid')) continue;
    const location = object(object(row.get('pickup')).location);
    const cell = getCell(location.lat, location.lng, str(row.get('zoneId')));
    if (cell) cell.pending++;
  }
  // Read fresh presence only for approved, online drivers. No individual coordinates leave the server.
  const online = profiles.docs.slice(0, 500).filter((row) =>
    row.get('verificationStatus') === 'approved' && row.get('accountStatus') !== 'suspended');
  for (let i = 0; i < online.length; i += 25) {
    const batch = online.slice(i, i + 25);
    const presence = await Promise.all(batch.map((row) => rtdb().ref(RTDB_PATHS.presence(row.id)).get()));
    for (const snap of presence) {
      const value = object(snap.val()); const location = object(value.location);
      const age = now - Number(value.updatedAtMs);
      if (value.state !== 'online' || !Number.isFinite(age) || age < -5000 || age > 60_000) continue;
      const cell = getCell(location.lat, location.lng, str(value.zoneId));
      if (cell) cell.online++;
    }
  }
  return { sampledAtMs: now, startMs: start, limited: all.length > 2000 || profiles.size > 500 || pending.size > 500,
    cells: [...cells.values()].map((cell) => ({ ...cell, gap: Math.max(0, cell.pending - cell.online) }))
      .sort((a, b) => b.gap - a.gap) };
}

export async function getPaymentRecoveryForCaller(caller: Caller) {
  requireAdminCaller(caller);
  const [dues, failures, alerts, fee] = await Promise.all([
    db().collectionGroup('dues').where('status', '==', 'unpaid').limit(501).get(),
    db().collection('paymentFailures').orderBy('createdAtMs', 'desc').limit(101).get(),
    db().collection('paymentReconciliationAlerts').orderBy('updatedAtMs', 'desc').limit(101).get(),
    db().doc('appConfig/onboardingFee').get(),
  ]);
  const currentFee = onboardingFeeAmounts(fee.data() ?? {}).totalPaise;
  return {
    sampledAtMs: Date.now(), currentFeePaise: currentFee, limited: dues.size > 500 || failures.size > 100 || alerts.size > 100,
    dues: dues.docs.slice(0, 500).map((row) => {
      const data = row.data();
      return { driverUid: str(data.driverUid, row.ref.parent.parent?.id ?? ''), dueId: row.id,
        kind: str(data.kind), totalPaise: Number(data.totalPaise ?? 0), providerOrderId: str(data.providerOrderId),
        providerOrderStatus: str(data.providerOrderStatus, 'not started'), updatedAtMs: epochMs(data.updatedAtMs),
        currentFeePaise: data.kind === 'onboarding_fee' ? currentFee : null };
    }),
    failures: failures.docs.slice(0, 100).map((row) => ({ id: row.id, driverUid: str(row.get('driverUid')),
      dueId: str(row.get('dueId')), status: str(row.get('status')), amountPaise: Number(row.get('amountPaise') ?? 0),
      createdAtMs: epochMs(row.get('createdAtMs')) })),
    alerts: alerts.docs.slice(0, 100).map((row) => ({ id: row.id, reason: str(row.get('reason')),
      status: str(row.get('status')), driverUid: str(row.get('driverUid')), dueId: str(row.get('dueId')),
      originalAmountPaise: typeof row.get('originalAmountPaise') === 'number' ? row.get('originalAmountPaise') : null,
      gatewayAmountPaise: typeof row.get('gatewayAmountPaise') === 'number' ? row.get('gatewayAmountPaise') : null,
      updatedAtMs: epochMs(row.get('updatedAtMs')) })),
  };
}

/** Reads the provider only. Never creates an order or charges a driver. */
export async function refreshPaymentRecoveryForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const parsed = z.object({ driverUid: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    dueId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) }).safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid due reference.');
  const { driverUid, dueId } = parsed.data;
  const ref = db().doc('driverProfiles/' + driverUid + '/dues/' + dueId);
  const due = await ref.get();
  if (!due.exists) throw new HttpsError('not-found', 'Due not found.');
  const orderId = str(due.get('providerOrderId'));
  if (due.get('status') === 'paid') return { status: 'PAID' };
  if (!orderId) throw new HttpsError('failed-precondition', 'No Cashfree order exists for this due.');
  const credentials = cashfreeCredentials();
  if (!credentials) throw new HttpsError('failed-precondition', 'Cashfree verification is not configured.');
  let order: Awaited<ReturnType<typeof fetchCashfreeOrder>>;
  try { order = await fetchCashfreeOrder(credentials, orderId); }
  catch { throw new HttpsError('unavailable', 'Cashfree could not verify this order.'); }
  if (!order || order.orderId !== orderId || order.amountPaise !== Number(due.get('totalPaise'))) {
    throw new HttpsError('failed-precondition', 'Order or amount mismatch. Review manually.');
  }
  if (['PAID', 'EXPIRED', 'TERMINATED'].includes(order.orderStatus)) {
    await reconcileDriverDues(driverUid, dueId);
  } else {
    await db().runTransaction(async (tx) => {
      const latest = await tx.get(ref);
      if (!latest.exists || latest.get('status') !== 'unpaid' || latest.get('providerOrderId') !== orderId ||
        Number(latest.get('totalPaise')) !== order!.amountPaise) {
        throw new HttpsError('failed-precondition', 'This due changed. Refresh and try again.');
      }
      tx.update(ref, { providerOrderStatus: order!.orderStatus, updatedAtMs: serverTimestamp() });
    });
  }
  await writeAuditLog({ actorUid: caller.uid, actorRole: 'admin', action: 'payment_status_verified',
    targetType: 'driver_due', targetId: driverUid + '/' + dueId, after: { orderId, status: order.orderStatus } });
  return { status: order.orderStatus };
}

export async function getEarningGoalForCaller(caller: Caller) {
  requireDriverCaller(caller);
  const snap = await db().doc('driverEarningGoals/' + caller.uid).get();
  return { dailyTargetPaise: Number(snap.get('dailyTargetPaise') ?? 0) };
}

export async function setEarningGoalForCaller(caller: Caller, raw: unknown) {
  requireDriverCaller(caller);
  const parsed = z.object({ dailyTargetPaise: z.number().int().min(0).max(10_000_000) }).safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Enter a target between ₹0 and ₹100,000.');
  await db().doc('driverEarningGoals/' + caller.uid).set({
    dailyTargetPaise: parsed.data.dailyTargetPaise, updatedAtMs: serverTimestamp(),
  });
  return parsed.data;
}

// Callable exports support the emulator and non-Hosting projects as well as the gateway.
export const trackBookingFunnel = onCall(CALLABLE_OPTIONS, (request) =>
  trackBookingFunnelForCaller(requireCustomerCaller(requireAuth(request)), request.data));
export const getBookingConversion = onCall(CALLABLE_OPTIONS, (request) =>
  getBookingConversionForCaller(requireStaff(request), request.data));
export const getDemandMap = onCall(CALLABLE_OPTIONS, (request) =>
  getDemandMapForCaller(requireStaff(request), request.data));
export const getPaymentRecovery = onCall(CALLABLE_OPTIONS, (request) =>
  getPaymentRecoveryForCaller(requireAdmin(request)));
export const refreshPaymentRecovery = onCall({ ...CALLABLE_OPTIONS, secrets: [CASHFREE_APP_ID, CASHFREE_SECRET_KEY] }, (request) =>
  refreshPaymentRecoveryForCaller(requireAdmin(request), request.data));
export const getEarningGoal = onCall(CALLABLE_OPTIONS, (request) => getEarningGoalForCaller(requireDriver(request)));
export const setEarningGoal = onCall(CALLABLE_OPTIONS, (request) => setEarningGoalForCaller(requireDriver(request), request.data));
