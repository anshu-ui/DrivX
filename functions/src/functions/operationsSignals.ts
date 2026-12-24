import { createHash } from 'node:crypto';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { z } from 'zod';
import { db, epochMs, serverTimestamp, writeAuditLog } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION } from '../lib/config';
import { requireAdmin, requireAdminCaller, requireStaff, requireStaffCaller, type Caller } from '../lib/guards';
import { deliverInbox } from '../lib/notify';
import { fareReviewHints, feedbackCategory, pickupDelayMinutes } from '../lib/operationsSignals';

type Data = Record<string, unknown>;
const obj = (v: unknown): Data => v && typeof v === 'object' ? v as Data : {};
const str = (v: unknown): string => typeof v === 'string' ? v : '';
const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
const signalId = (kind: string, sourceId: string) => kind + '_' + createHash('sha256').update(sourceId).digest('hex').slice(0, 32);
const signalRef = (kind: string, sourceId: string) => db().doc('operationsSignals/' + signalId(kind, sourceId));

async function recordSignal(kind: string, sourceId: string, data: Data) {
  const ref = signalRef(kind, sourceId);
  await db().runTransaction(async (tx) => {
    const old = await tx.get(ref);
    tx.set(ref, { ...data, kind, sourceId, lastSeenAtMs: serverTimestamp(),
      ...(!old.exists ? { status: 'open', createdAtMs: serverTimestamp() } : {}) }, { merge: true });
  });
}

export async function inspectPickupDelay(bookingId: string, booking: Data, now = Date.now()) {
  if (booking.status !== 'driver_en_route') return false;
  const eta = obj(booking.driverEnRouteEta);
  const minutes = pickupDelayMinutes(epochMs(booking.scheduledForMs), epochMs(eta.calculatedAtMs), num(eta.minutes), now);
  if (minutes === null || minutes < 10) return false;
  await recordSignal('pickup_delay', bookingId, { bookingId, reference: str(booking.reference) || bookingId,
    category: 'pickup_delay', priority: minutes >= 20 ? 'high' : 'normal',
    reasons: ['Pickup is estimated or overdue by ' + minutes + ' minutes'], delayMinutes: minutes });
  const uid = str(booking.customerUid);
  if (uid) {
    const sent = await deliverInbox({ uid, id: 'pickup_delay_' + bookingId, surface: 'customer', type: 'announcement',
      title: 'Pickup may be delayed', body: 'Your driver may reach pickup later than scheduled for ' +
        (str(booking.reference) || bookingId) + '. Open your trip for updates or contact support.',
      route: '/trips/' + bookingId, bookingId });
    if (!sent) throw new Error('Pickup delay notification could not be queued');
  }
  return true;
}

export async function inspectCompletedFare(bookingId: string, booking: Data) {
  if (booking.status !== 'completed') return;
  const arrival = await db().collection('bookings/' + bookingId + '/events').where('type', '==', 'driver_arrived').limit(1).get();
  const hints = fareReviewHints(booking, obj(arrival.docs[0]?.get('payload')));
  if (hints.length) await recordSignal('fare_review', bookingId, { bookingId,
    reference: str(booking.reference) || bookingId, category: 'fare_gps', priority: 'normal', reasons: hints });
}

export async function inspectFeedback(ratingId: string, rating: Data) {
  const category = feedbackCategory(rating.comment, rating.score);
  if (category === 'general_feedback' && Number(rating.score) > 3) return;
  await recordSignal('feedback', ratingId, { bookingId: str(rating.bookingId),
    reference: str(rating.bookingReference) || str(rating.bookingId), category,
    priority: category === 'safety' ? 'urgent' : category === 'fare_payment' ? 'high' : 'normal',
    reasons: ['Customer rating ' + (num(rating.score) ?? 'unknown') + '/5'] });
}

export const sweepPickupDelays = onSchedule({ region: REGION, schedule: 'every 5 minutes', memory: '256MiB' }, async () => {
  const active = await db().collection('bookings').where('status', '==', 'driver_en_route').limit(300).get();
  for (const row of active.docs) {
    try { await inspectPickupDelay(row.id, row.data()); }
    catch (error) { console.error('Pickup delay check failed', row.id, String(error)); }
  }
});

export const recordBookingReviewSignals = onDocumentUpdated({ region: REGION, document: 'bookings/{bookingId}',
  memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1, retry: true }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!after || before?.status === after.status) return;
  const id = event.params.bookingId;
  if (after.status === 'completed') await inspectCompletedFare(id, after);
  if (['driver_arrived', 'trip_started', 'in_progress', 'completed', 'cancelled', 'searching_driver'].includes(str(after.status))) {
    const ref = signalRef('pickup_delay', id);
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.get('status') === 'open') tx.update(ref, { status: 'cleared', clearedAtMs: serverTimestamp() });
    });
  }
});

export const categorizeRatingFeedback = onDocumentCreated({ region: REGION, document: 'ratings/{ratingId}',
  memory: '256MiB', retry: true }, async (event) => {
  if (event.data) await inspectFeedback(event.params.ratingId, event.data.data());
});

export async function listOperationsSignalsForCaller(caller: Caller) {
  requireStaffCaller(caller);
  const rows = await db().collection('operationsSignals').orderBy('createdAtMs', 'desc').limit(200).get();
  return { limited: rows.size === 200, rows: rows.docs.map((row) => {
    const d = row.data();
    return { id: row.id, kind: str(d.kind), bookingId: str(d.bookingId), reference: str(d.reference),
      category: str(d.category), priority: str(d.priority), status: str(d.status),
      reasons: Array.isArray(d.reasons) ? d.reasons.filter((v): v is string => typeof v === 'string') : [],
      createdAtMs: epochMs(d.createdAtMs), lastSeenAtMs: epochMs(d.lastSeenAtMs) };
  }) };
}

export async function reviewOperationsSignalForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const parsed = z.object({ id: z.string().regex(/^(pickup_delay|fare_review|feedback)_[a-f0-9]{32}$/),
    note: z.string().trim().min(8).max(1000) }).safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'A signal and review note are required.');
  const ref = db().doc('operationsSignals/' + parsed.data.id);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Signal not found.');
    tx.update(ref, { status: 'reviewed', reviewNote: parsed.data.note, reviewedBy: caller.uid, reviewedAtMs: serverTimestamp() });
  });
  await writeAuditLog({ actorUid: caller.uid, actorRole: 'admin', action: 'operations_signal_reviewed',
    targetType: 'operations_signal', targetId: parsed.data.id });
  return { ok: true };
}

export async function getSignalFeedbackForCaller(caller: Caller, raw: unknown) {
  requireStaffCaller(caller);
  const parsed = z.object({ id: z.string().regex(/^feedback_[a-f0-9]{32}$/) }).safeParse(raw);
  if (!parsed.success) throw new HttpsError('invalid-argument', 'A feedback signal is required.');
  const signal = await db().doc('operationsSignals/' + parsed.data.id).get();
  if (!signal.exists || signal.get('kind') !== 'feedback') throw new HttpsError('not-found', 'Feedback not found.');
  const sourceId = str(signal.get('sourceId'));
  if (!sourceId || sourceId.includes('/')) throw new HttpsError('not-found', 'Feedback not found.');
  const rating = await db().doc('ratings/' + sourceId).get();
  if (!rating.exists) throw new HttpsError('not-found', 'The original feedback is no longer available.');
  return { score: num(rating.get('score')), comment: str(rating.get('comment')).slice(0, 4000) };
}

export const listOperationsSignals = onCall(CALLABLE_OPTIONS, (r) => listOperationsSignalsForCaller(requireStaff(r)));
export const reviewOperationsSignal = onCall(CALLABLE_OPTIONS, (r) => reviewOperationsSignalForCaller(requireAdmin(r), r.data));
export const getSignalFeedback = onCall(CALLABLE_OPTIONS, (r) => getSignalFeedbackForCaller(requireStaff(r), r.data));
