import { createHash } from 'node:crypto';
import { onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { DRIVER_SPEED_SAFETY_POLICY, tripEventPath } from '@drivx/domain';
import { CALLABLE_OPTIONS } from '../lib/config';
import { db, rtdb, serverTimestamp, writeAuditLog } from '../lib/admin';
import { createSpeedPenaltyDue } from '../lib/dues';
import { failedPrecondition, notFound, parseInput, permissionDenied } from '../lib/errors';
import { requireAdmin, type Caller } from '../lib/guards';
import { deliverInbox } from '../lib/notify';

const DRIVX_MAX_SPEED_MPS = DRIVER_SPEED_SAFETY_POLICY.maxSpeedKmh / 3.6;
const ACTIVE_TRIP_STATUSES = new Set(['trip_started', 'in_progress', 'destination_reached']);
const SPEED_RESET_MPS = (DRIVER_SPEED_SAFETY_POLICY.maxSpeedKmh - 2) / 3.6;
type Data = Record<string, unknown>;

function asData(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
}

async function publishSpeedIncident(input: {
  incidentId: string;
  bookingId: string;
  caller: Caller;
  booking: Record<string, unknown>;
  sequence: number;
  maximumSpeedKmh: number;
  firstOverLimitAtMs: number;
  lastOverLimitAtMs: number;
  samples: number;
}): Promise<boolean> {
  const bookingReference = typeof input.booking.reference === 'string' ? input.booking.reference : input.bookingId;
  const incidentRef = db().doc(`driverSpeedIncidents/${input.incidentId}`);
  try {
    await incidentRef.create({
      bookingId: input.bookingId,
      driverUid: input.caller.uid,
      customerUid: typeof input.booking.customerUid === 'string' ? input.booking.customerUid : null,
      bookingReference,
      sequence: input.sequence,
      status: 'review_required',
      policyLimitKmh: DRIVER_SPEED_SAFETY_POLICY.maxSpeedKmh,
      firstOverLimitAtMs: input.firstOverLimitAtMs,
      lastOverLimitAtMs: input.lastOverLimitAtMs,
      consecutiveSamples: input.samples,
      confirmedSamples: input.samples,
      maximumSpeedKmh: input.maximumSpeedKmh,
      notificationStatus: 'pending',
      reviewRequiredAtMs: Date.now(),
      createdAtMs: Date.now(),
      updatedAtMs: serverTimestamp(),
    });
  } catch (error) {
    if ((error as { code?: number }).code !== 6 && !/already exists/i.test(String((error as Error).message ?? error))) throw error;
  }

  const shouldNotify = await db().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(incidentRef);
    if (!snapshot.exists || snapshot.get('notificationStatus') === 'sent') return false;
    const updatedAtMs = Number(snapshot.get('notificationUpdatedAtMs') ?? 0);
    if (snapshot.get('notificationStatus') === 'sending' && Date.now() - updatedAtMs < 60_000) return false;
    transaction.update(incidentRef, { notificationStatus: 'sending', notificationUpdatedAtMs: Date.now() });
    return true;
  });
  if (!shouldNotify) return (await incidentRef.get()).get('notificationStatus') === 'sent';

  try {
    const delivered = await Promise.all([
      deliverInbox({
        uid: input.caller.uid, surface: 'driver', id: `speed_safety_${input.incidentId}`,
        type: 'safety_alert', title: 'Speed safety alert',
        body: `A verified GPS reading crossed DrivX’s 100 km/h cap on trip ${bookingReference}. Slow down now. Admin will review the incident; any ₹100 charge requires Admin approval and is added to your end-of-day settlement.`,
        pushTitle: 'Speed safety alert', pushBody: 'Please reduce speed below DrivX’s 100 km/h cap now.',
        route: '/trip', bookingId: input.bookingId,
      }),
      ...(typeof input.booking.customerUid === 'string' ? [deliverInbox({
        uid: input.booking.customerUid, surface: 'customer', id: `speed_safety_customer_${input.incidentId}`,
        type: 'safety_alert', title: 'Trip safety alert',
        body: `A verified GPS reading shows the driver crossed DrivX’s 100 km/h safety cap on trip ${bookingReference}. Please ask the driver to slow down. You can contact DrivX Support from this trip if you need help.`,
        pushTitle: 'Trip safety alert', pushBody: 'Please ask your driver to reduce speed for your safety.',
        route: `/trips/${input.bookingId}`, bookingId: input.bookingId,
      })] : []),
    ]);
    if (delivered.some((ok) => !ok)) throw new Error('Speed safety alerts could not be written to every trip participant inbox.');
    await incidentRef.update({ notificationStatus: 'sent', notificationUpdatedAtMs: Date.now(), updatedAtMs: serverTimestamp() });
    const eventId = `ev-speed-safety-review-${input.sequence}`;
    await db().doc(tripEventPath(input.bookingId, eventId)).create({
      id: eventId, bookingId: input.bookingId, type: 'safety_alert', atMs: serverTimestamp(),
      actor: { uid: 'system', role: 'system' }, location: null, geofenceKind: null,
      fromStatus: String(input.booking.status), toStatus: String(input.booking.status),
      payload: { incidentId: input.incidentId, policyLimitKmh: DRIVER_SPEED_SAFETY_POLICY.maxSpeedKmh, maximumSpeedKmh: input.maximumSpeedKmh, samples: input.samples },
    }).catch((error) => {
      if ((error as { code?: number }).code !== 6 && !/already exists/i.test(String((error as Error).message ?? error))) throw error;
    });
    return true;
  } catch (error) {
    await incidentRef.update({ notificationStatus: 'pending', notificationError: String((error as Error).message ?? error).slice(0, 160), notificationUpdatedAtMs: Date.now(), updatedAtMs: serverTimestamp() });
    throw error;
  }
}

/** Observe GPS speed only during an active customer trip. No road-limit API is used. */
export async function observeDriverSpeed(input: {
  caller: Caller;
  bookingId: string;
  booking: Record<string, unknown>;
  speedMps: number | null;
  accuracyMeters: number;
  fixTimeMs: number;
}): Promise<void> {
  if (!ACTIVE_TRIP_STATUSES.has(String(input.booking.status))) return;
  if (input.booking.assignedDriverUid !== input.caller.uid) return;
  if (input.speedMps === null || input.accuracyMeters > 30) return;
  const speedMps = input.speedMps;
  const safetyRef = rtdb().ref(`activeBookings/${input.bookingId}/speedSafety`);
  const result = await safetyRef.transaction((raw) => {
    const state = asData(raw);
    const pending = Number(state.pendingIncidentSequence ?? 0);
    if (pending > 0) return state;
    const lastSeenFixMs = Number(state.lastSeenFixMs ?? 0);
    if (input.fixTimeMs <= lastSeenFixMs) return;
    const lastOverLimitFixMs = Number(state.lastOverLimitFixMs ?? 0);
    const priorSamples = Number(state.consecutiveSamples ?? 0);
    const priorFirst = Number(state.firstOverLimitAtMs ?? 0);
    if (speedMps < SPEED_RESET_MPS) {
      return { ...state, lastSeenFixMs: input.fixTimeMs, consecutiveSamples: 0, firstOverLimitAtMs: null, episodeReported: false };
    }
    if (speedMps <= DRIVX_MAX_SPEED_MPS) return { ...state, lastSeenFixMs: input.fixTimeMs };

    const consecutive = lastOverLimitFixMs > 0 && input.fixTimeMs - lastOverLimitFixMs <= 8_000 ? priorSamples + 1 : 1;
    const firstOverLimitAtMs = consecutive === 1 ? input.fixTimeMs : priorFirst;
    const raised = state.episodeReported !== true && consecutive >= 3 && input.fixTimeMs - firstOverLimitAtMs >= 8_000;
    const sequence = Number(state.incidentSequence ?? 0) + (raised ? 1 : 0);
    return {
      ...state,
      lastSeenFixMs: input.fixTimeMs,
      lastOverLimitFixMs: input.fixTimeMs,
      consecutiveSamples: consecutive,
      firstOverLimitAtMs,
      episodeReported: raised || state.episodeReported === true,
      incidentSequence: sequence,
      pendingIncidentSequence: raised ? sequence : (state.pendingIncidentSequence ?? null),
      maximumSpeedMps: Math.max(Number(state.maximumSpeedMps ?? 0), speedMps),
    };
  });

  const state = asData(result.snapshot.val());
  const sequence = Number(state.pendingIncidentSequence ?? 0);
  if (!result.committed || sequence <= 0) return;
  const incidentId = `spd_${createHash('sha256').update(input.bookingId).digest('hex').slice(0, 20)}_${String(sequence).padStart(3, '0')}`;
  const maximumSpeedKmh = Math.round(Number(state.maximumSpeedMps ?? speedMps) * 3.6);
  const notified = await publishSpeedIncident({
    incidentId, bookingId: input.bookingId, caller: input.caller, booking: input.booking,
    sequence, maximumSpeedKmh, firstOverLimitAtMs: Number(state.firstOverLimitAtMs ?? input.fixTimeMs),
    lastOverLimitAtMs: Number(state.lastOverLimitFixMs ?? input.fixTimeMs), samples: Number(state.consecutiveSamples ?? 3),
  });
  if (notified) await safetyRef.child('pendingIncidentSequence').transaction((pending) => Number(pending ?? 0) === sequence ? null : pending);
}

/** Admin-only review queue for verified overspeed incidents. */
export const listSpeedSafetyIncidents = onCall(CALLABLE_OPTIONS, async (request) => {
  requireAdmin(request);
  const rows = await db().collection('driverSpeedIncidents')
    .where('status', '==', 'review_required')
    .orderBy('reviewRequiredAtMs', 'desc')
    .limit(100)
    .get();
  return Promise.all(rows.docs.map(async (row) => {
    const data = row.data();
    const driverUid = typeof data.driverUid === 'string' ? data.driverUid : '';
    const driver = driverUid ? await db().doc(`driverProfiles/${driverUid}`).get() : null;
    return {
      id: row.id,
      ...data,
      driverName: typeof driver?.get('fullName') === 'string' ? driver.get('fullName') : 'Driver name unavailable',
      driverPhone: typeof driver?.get('phoneE164') === 'string' ? driver.get('phoneE164') : null,
    };
  }));
});

const approveInput = z.object({ incidentId: z.string().min(8).max(128) });

/** The only path that can turn a safety flag into the flat ₹100 driver due. */
export const approveSpeedSafetyPenalty = onCall(CALLABLE_OPTIONS, async (request) => {
  const actor = requireAdmin(request);
  const input = parseInput(approveInput, request.data);
  const ref = db().doc(`driverSpeedIncidents/${input.incidentId}`);
  const incident = await ref.get();
  if (!incident.exists) throw notFound('This speed incident is no longer available.');
  const data = incident.data() ?? {};
  if (data.status === 'penalty_approved' && typeof data.penaltyDueId === 'string') {
    return { incidentId: input.incidentId, status: 'penalty_approved', dueId: data.penaltyDueId };
  }
  if (data.status !== 'review_required') throw failedPrecondition('Only a verified incident awaiting Admin review can be approved.');
  const driverUid = typeof data.driverUid === 'string' ? data.driverUid : '';
  const bookingId = typeof data.bookingId === 'string' ? data.bookingId : '';
  if (!driverUid || !bookingId) throw failedPrecondition('This incident is missing its trip or driver reference.');
  const booking = await db().doc(`bookings/${bookingId}`).get();
  if (!booking.exists || booking.get('assignedDriverUid') !== driverUid) {
    throw permissionDenied('The incident no longer matches the driver assigned to this trip.');
  }
  const dueId = `speed_penalty_${input.incidentId}`;
  await createSpeedPenaltyDue({
    driverUid, bookingId, incidentId: input.incidentId,
      reference: String(data.bookingReference ?? bookingId), approvedByUid: actor.uid,
  });
  const changed = await db().runTransaction(async (transaction) => {
    const latest = await transaction.get(ref);
    if (latest.get('status') === 'penalty_approved') return false;
    if (latest.get('status') !== 'review_required') throw failedPrecondition('This incident changed during review. Refresh the queue.');
    transaction.update(ref, {
      status: 'penalty_approved', penaltyDueId: dueId,
      approvedByUid: actor.uid, approvedAtMs: serverTimestamp(), updatedAtMs: serverTimestamp(),
    });
    return true;
  });
  if (!changed) return { incidentId: input.incidentId, status: 'penalty_approved', dueId };
  const auditLogId = await writeAuditLog({
    actorUid: actor.uid, actorRole: 'admin', action: 'driver_speed_penalty_approved',
    targetType: 'driver', targetId: driverUid,
    before: { incidentId: input.incidentId, status: 'review_required' },
    after: { status: 'penalty_approved', dueId, amountPaise: DRIVER_SPEED_SAFETY_POLICY.penaltyPaise, bookingId },
    reason: `Verified GPS overspeed incident; peak ${Number(data.maximumSpeedKmh ?? 0)} km/h`,
  });
  await deliverInbox({
    uid: driverUid, surface: 'driver', id: `speed_penalty_approved_${input.incidentId}`,
    type: 'safety_alert', title: 'Safety review complete',
    body: `Admin approved a ₹100 speed safety penalty for trip ${String(data.bookingReference ?? bookingId)}. It is included in your end-of-day commission and penalty settlement.`,
    pushTitle: '₹100 safety penalty approved', pushBody: 'See the trip and amount in Account → Dues.',
    route: '/documents', bookingId,
  });
  return { incidentId: input.incidentId, status: 'penalty_approved', dueId, auditLogId };
});
