import { onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { db, rtdb, serverTimestamp } from '../lib/admin';
import { CALLABLE_OPTIONS } from '../lib/config';
import { failedPrecondition, notFound, parseInput, permissionDenied } from '../lib/errors';
import { requireVerifiedDriver, requireVerifiedDriverCaller, type Caller } from '../lib/guards';

const inputSchema = z.object({ bookingId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), index: z.number().int().min(0).max(1) });

/** Record a driver-reported stop in itinerary order. Repeated requests are safe. */
export async function markTripStopReachedForCaller(caller: Caller, raw: unknown) {
  requireVerifiedDriverCaller(caller);
  const { bookingId, index } = parseInput(inputSchema, raw);
  const ref = db().doc('bookings/' + bookingId);
  const result = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw notFound('Booking not found.');
    const b = snap.data() ?? {};
    if (b.assignedDriverUid !== caller.uid) throw permissionDenied('This trip is not assigned to you.');
    if (!['trip_started', 'in_progress'].includes(String(b.status))) throw failedPrecondition('Stops can be marked during an active trip.');
    const stops = Array.isArray(b.stops) ? b.stops : [];
    const reached: number[] = Array.isArray(b.stopReachedAtMs) ? b.stopReachedAtMs.filter((v: unknown): v is number => typeof v === 'number') : [];
    if (index >= stops.length || index > reached.length) throw failedPrecondition('Mark stops in itinerary order.');
    if (index < reached.length) return { count: reached.length, changed: false };
    const at = Date.now();
    tx.update(ref, { stopReachedAtMs: [...reached, at], driverTripEta: null, updatedAtMs: serverTimestamp() });
    tx.create(ref.collection('events').doc('ev-stop-reached-' + index), {
      id: 'ev-stop-reached-' + index, bookingId, type: 'stop_reached', atMs: serverTimestamp(),
      actor: { uid: caller.uid, role: 'driver' }, fromStatus: b.status, toStatus: b.status, payload: { index },
    });
    return { count: reached.length + 1, changed: true };
  });
  if (result.changed) {
    // Location updates will calculate the next route. A stale stream must not
    // continue to display the previous route in the meantime.
    await rtdb().ref('activeBookings/' + bookingId).update({
      etaMinutes: null, etaDistanceMeters: null, etaCalculatedAtMs: null, routePolyline: null,
    }).catch((error: unknown) => console.warn('Could not clear prior stop route', bookingId, String(error)));
  }
  return { count: result.count };
}
export const markTripStopReached = onCall(CALLABLE_OPTIONS, (r) => markTripStopReachedForCaller(requireVerifiedDriver(r), r.data));
