import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { z } from 'zod';
import { authAdmin, db, epochMs, rtdb, serverTimestamp, writeAuditLog } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION } from '../lib/config';
import { requireAdmin, requireAdminCaller, requireStaff, requireStaffCaller, type Caller } from '../lib/guards';
import { demandForecast, qualityMetrics } from '../lib/serviceMetrics';

type Data = Record<string, unknown>;
const obj = (v: unknown): Data => v && typeof v === 'object' && !Array.isArray(v) ? v as Data : {};
const str = (v: unknown): string => typeof v === 'string' ? v : '';
const refSchema = z.string().trim().min(4).max(128).regex(/^[A-Za-z0-9_-]+$/);

async function recentBookings(since: number, cap: number) {
  const col = db().collection('bookings');
  const [times, numbers] = await Promise.all([
    col.where('createdAtMs', '>=', Timestamp.fromMillis(since)).orderBy('createdAtMs', 'desc').limit(cap + 1).get(),
    col.where('createdAtMs', '>=', since).orderBy('createdAtMs', 'desc').limit(cap + 1).get(),
  ]);
  const docs = [...times.docs, ...numbers.docs].sort((a, b) => (epochMs(b.get('createdAtMs')) ?? 0) - (epochMs(a.get('createdAtMs')) ?? 0));
  return { rows: docs.slice(0, cap).map((doc) => ({ ...doc.data(), id: doc.id })), limited: docs.length > cap };
}

export async function getServiceQualityForCaller(caller: Caller) {
  requireStaffCaller(caller);
  const now = Date.now();
  const sample = await recentBookings(now - 30 * 86_400_000, 3000);
  return { sampledAtMs: now, limited: sample.limited, sampleSize: sample.rows.length, ...qualityMetrics(sample.rows) };
}

export async function getDemandForecastForCaller(caller: Caller) {
  requireStaffCaller(caller);
  const now = Date.now();
  const since = now - 57 * 86_400_000;
  const col = db().collection('bookings');
  // Scheduled trips can have been created before the forecast window.
  const [created, scheduledTimes, scheduledNumbers] = await Promise.all([
    recentBookings(since, 5000),
    col.where('scheduledForMs', '>=', Timestamp.fromMillis(since)).where('scheduledForMs', '<', Timestamp.fromMillis(now))
      .orderBy('scheduledForMs', 'desc').limit(5001).get(),
    col.where('scheduledForMs', '>=', since).where('scheduledForMs', '<', now)
      .orderBy('scheduledForMs', 'desc').limit(5001).get(),
  ]);
  const byId = new Map<string, Data>();
  for (const row of created.rows) byId.set(row.id, row);
  for (const doc of [...scheduledTimes.docs, ...scheduledNumbers.docs]) byId.set(doc.id, { ...doc.data(), id: doc.id });
  const rows = [...byId.values()].sort((a, b) =>
    (epochMs(b.scheduledForMs) ?? epochMs(b.createdAtMs) ?? 0) - (epochMs(a.scheduledForMs) ?? epochMs(a.createdAtMs) ?? 0));
  return { sampledAtMs: now, limited: created.limited || scheduledTimes.size > 5000 || scheduledNumbers.size > 5000 || rows.length > 5000,
    ...demandForecast(rows.slice(0, 5000), now) };
}

function fareView(raw: unknown) {
  const fare = obj(raw);
  return { subtotalPaise: Number(fare.subtotalPaise ?? 0), taxPaise: Number(fare.taxPaise ?? 0),
    totalPaise: Number(fare.totalPaise ?? 0), pricingVersion: fare.pricingVersion ?? null,
    items: (Array.isArray(fare.items) ? fare.items : []).map((item: unknown) => {
      const v = obj(item); return { key: str(v.key), label: str(v.label), amountPaise: Number(v.amountPaise ?? 0), detail: str(v.detail) };
    }) };
}

export async function inspectFareForCaller(caller: Caller, raw: unknown) {
  requireStaffCaller(caller);
  const parsed = refSchema.safeParse(obj(raw).reference);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Enter a booking ID or reference.');
  const direct = await db().doc('bookings/' + parsed.data).get();
  const match = direct.exists ? direct : (await db().collection('bookings').where('reference', '==', parsed.data.toUpperCase()).limit(1).get()).docs[0];
  if (!match?.exists) throw new HttpsError('not-found', 'Booking not found.');
  const data = match.data() ?? {};
  const [events, review] = await Promise.all([
    match.ref.collection('events').orderBy('atMs', 'desc').limit(101).get(),
    db().doc('fareReviews/' + match.id).get(),
  ]);
  const saved = review.data();
  return { bookingId: match.id, reference: str(data.reference) || match.id, status: str(data.status),
    createdAtMs: epochMs(data.createdAtMs), arrivalAtMs: epochMs(data.arrivalConfirmedAtMs),
    scheduledForMs: epochMs(data.scheduledForMs), waitingStartedAtMs: epochMs(data.waitingStartedAtMs),
    arrivalWasManual: typeof data.arrivalConfirmedManually === 'boolean' ? data.arrivalConfirmedManually : null,
    pickupWaitingMinutes: typeof data.pickupWaitingMinutes === 'number' ? data.pickupWaitingMinutes : null,
    waitRatePaise: typeof obj(data.pricingRuleSnapshot).waitChargePerMinutePaise === 'number'
      ? obj(data.pricingRuleSnapshot).waitChargePerMinutePaise : null,
    freeWaitMinutes: typeof obj(data.pricingRuleSnapshot).includedWaitMinutes === 'number'
      ? obj(data.pricingRuleSnapshot).includedWaitMinutes : null,
    startedAtMs: epochMs(data.tripStartedAtMs), completedAtMs: epochMs(data.completedAtMs),
    estimate: fareView(data.estimate), final: data.finalFare ? fareView(data.finalFare) : null,
    timelineLimited: events.size > 100,
    events: events.docs.slice(0, 100).reverse().map((row) => {
      const payload = obj(row.get('payload'));
      return { type: str(row.get('type')), atMs: epochMs(row.get('atMs')),
        distanceMeters: row.get('type') === 'driver_arrived' && typeof payload.distanceMeters === 'number' ? payload.distanceMeters : null,
        accuracyMeters: row.get('type') === 'driver_arrived' && typeof payload.accuracyMeters === 'number' ? payload.accuracyMeters : null,
        changeKind: ['schedule', 'destination', 'extension'].includes(str(payload.kind)) ? str(payload.kind) : null };
    }),
    review: saved ? { status: str(saved.status), note: str(saved.note), updatedAtMs: epochMs(saved.updatedAtMs) } : null };
}

export async function listFareReviewsForCaller(caller: Caller) {
  requireStaffCaller(caller);
  const [reviews, tickets] = await Promise.all([
    db().collection('fareReviews').orderBy('updatedAtMs', 'desc').limit(100).get(),
    db().collection('supportTickets').where('category', '==', 'fare_dispute').limit(100).get(),
  ]);
  return {
    reviews: reviews.docs.map((d) => ({ bookingId: d.id, reference: str(d.get('reference')), status: str(d.get('status')), updatedAtMs: epochMs(d.get('updatedAtMs')) })),
    tickets: tickets.docs.map((d) => ({ id: d.id, bookingId: str(d.get('bookingId')), reference: str(d.get('bookingReference')), status: str(d.get('status')) })),
  };
}

/** Review notes never alter a fare, payment or invoice. */
export async function saveFareReviewForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const parsed = z.object({ bookingId: refSchema, status: z.enum(['open', 'resolved']), note: z.string().trim().min(8).max(1000) }).safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'A booking, status and review note are required.');
  const { bookingId, status, note } = parsed.data;
  const booking = await db().doc('bookings/' + bookingId).get();
  if (!booking.exists) throw new HttpsError('not-found', 'Booking not found.');
  const ref = db().doc('fareReviews/' + bookingId);
  await db().runTransaction(async (tx) => {
    const previous = await tx.get(ref);
    tx.set(ref, { bookingId, reference: str(booking.get('reference')) || bookingId, status, note,
      updatedBy: caller.uid, updatedAtMs: serverTimestamp(), ...(!previous.exists ? { createdAtMs: serverTimestamp() } : {}) }, { merge: true });
    tx.create(ref.collection('history').doc(), { status, note, actorUid: caller.uid, atMs: serverTimestamp() });
  });
  await writeAuditLog({ actorUid: caller.uid, actorRole: 'admin', action: 'fare_review_updated', targetType: 'booking', targetId: bookingId, after: { status } });
  return { ok: true };
}

type Check = { name: string; state: 'ok' | 'warning' | 'failed' | 'unknown'; detail: string; count?: number };

export async function runHealthProbe() {
  const now = Date.now();
  const checks: Check[] = [];
  const probe = async (name: string, fn: () => Promise<unknown>) => {
    try { await fn(); checks.push({ name, state: 'ok', detail: 'Connection verified' }); }
    catch { checks.push({ name, state: 'failed', detail: 'Connection check failed' }); }
  };
  await Promise.all([
    probe('Firestore', () => db().doc('systemHealth/current').get()),
    probe('Realtime Database', () => rtdb().ref('healthProbe').get()),
    probe('Firebase Auth', () => authAdmin().listUsers(1)),
  ]);
  checks.push({ name: 'Maps', state: process.env.GOOGLE_ROUTES_API_KEY?.trim() ? 'unknown' : 'warning',
    detail: process.env.GOOGLE_ROUTES_API_KEY?.trim() ? 'Routing key configured; provider delivery is not actively probed' : 'Routing key missing; distance fallback may be used' });
  const sources = [
    { name: 'WhatsApp', collection: 'whatsappTripUpdateEvents', time: 'updatedAtMs' },
    { name: 'Push', collection: 'notificationPushOutbox', time: 'createdAtMs' },
    { name: 'Payments', collection: 'paymentFailures', time: 'createdAtMs' },
    { name: 'Invoices', collection: 'tripInvoices', time: 'updatedAtMs' },
  ];
  await Promise.all(sources.map(async (source) => {
    try {
      const snapshot = await db().collection(source.collection).orderBy(source.time, 'desc').limit(100).get();
      const recent = snapshot.docs.filter((d) => (epochMs(d.get(source.time)) ?? 0) >= now - 3_600_000);
      const failures = recent.filter((d) => {
        const row = d.data(); const status = str(row.status);
        return source.name === 'Payments' || ['failed', 'retrying', 'partially_sent', 'awaiting_approved_template', 'invalid'].includes(status) ||
          (source.name === 'Invoices' && (['failed', 'incomplete'].includes(str(row.pdfStatus)) ||
            ['failed', 'incomplete'].includes(str(row.emailStatus)) ||
            ['customer', 'driver'].some((side) => str(obj(row[side]).whatsappStatus) === 'failed')));
      }).length;
      checks.push({ name: source.name, state: failures ? 'warning' : recent.length ? 'ok' : 'unknown', count: failures,
        detail: failures ? failures + ' recent failure or retry records' : recent.length ? 'No failures in recent sampled records' : 'No recent delivery records to verify' });
    } catch { checks.push({ name: source.name, state: 'failed', detail: 'Could not read delivery records' }); }
  }));
  checks.sort((a, b) => a.name.localeCompare(b.name));
  const issues = checks.filter((c) => c.state === 'failed' || c.state === 'warning').map((c) => c.name).sort().join(',');
  const current = db().doc('systemHealth/current');
  await db().runTransaction(async (tx) => {
    const previous = await tx.get(current);
    tx.set(current, { checkedAtMs: now, checks, issues });
    if (str(previous.get('issues')) !== issues) {
      tx.create(db().collection('systemHealthEvents').doc(), { checkedAtMs: now, issues, previousIssues: str(previous.get('issues')) });
    }
  });
  return { checkedAtMs: now, checks, issues };
}

export async function getSystemHealthForCaller(caller: Caller) {
  requireStaffCaller(caller);
  const [current, events] = await Promise.all([
    db().doc('systemHealth/current').get(), db().collection('systemHealthEvents').orderBy('checkedAtMs', 'desc').limit(20).get(),
  ]);
  return { current: current.data() ?? null, events: events.docs.map((d) => ({ id: d.id, ...d.data() })) };
}
export async function runSystemHealthForCaller(caller: Caller) {
  requireAdminCaller(caller);
  return runHealthProbe();
}
export const scheduledSystemHealth = onSchedule({ region: REGION, schedule: 'every 15 minutes', memory: '256MiB' }, async () => { await runHealthProbe(); });
export const getServiceQuality = onCall(CALLABLE_OPTIONS, (r) => getServiceQualityForCaller(requireStaff(r)));
export const getDemandForecast = onCall(CALLABLE_OPTIONS, (r) => getDemandForecastForCaller(requireStaff(r)));
export const inspectFare = onCall(CALLABLE_OPTIONS, (r) => inspectFareForCaller(requireStaff(r), r.data));
export const listFareReviews = onCall(CALLABLE_OPTIONS, (r) => listFareReviewsForCaller(requireStaff(r)));
export const saveFareReview = onCall(CALLABLE_OPTIONS, (r) => saveFareReviewForCaller(requireAdmin(r), r.data));
export const getSystemHealth = onCall(CALLABLE_OPTIONS, (r) => getSystemHealthForCaller(requireStaff(r)));
export const runSystemHealth = onCall(CALLABLE_OPTIONS, (r) => runSystemHealthForCaller(requireAdmin(r)));
