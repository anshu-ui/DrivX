import { createHash, randomUUID } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { z } from 'zod';
import {
  computeFare, commissionSnapshotFor, driverSupportsServiceType, FareError, gstTypeForRoute, placeInputSchema, type FareBreakdown, type Place, type ServiceTypeId,
} from '@drivx/domain';
import { db, epochMs, rtdb, serverTimestamp } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION } from '../lib/config';
import {
  requireAuth, requireCustomerCaller, requireDriverCaller, type Caller,
} from '../lib/guards';
import { asRule, localStartHour, localStartMinute } from '../lib/pricing';
import { measureRoute } from '../lib/routes';
import { offerTrip } from '../lib/dispatch';
import { deliverInbox } from '../lib/notify';

const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const previewInput = z.discriminatedUnion('kind', [
  z.object({ bookingId: id, kind: z.literal('schedule'), scheduledForMs: z.number().int().positive() }),
  z.object({ bookingId: id, kind: z.literal('destination'), destination: placeInputSchema }),
  z.object({ bookingId: id, kind: z.literal('extension'), extraMinutes: z.literal(60) }),
]);
const suggestionsInput = z.object({ bookingId: id, scheduledForMs: z.number().int().positive() });
const responseInput = z.object({
  bookingId: id, changeId: z.string().uuid(), decision: z.enum(['confirm', 'decline']),
});
const templateInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), bookingId: id, name: z.string().trim().min(2).max(32) }),
  z.object({ action: z.literal('delete'), bookingId: id }),
]);
const CHANGE_LIFETIME_MS = 5 * 60_000;
const snapshotHash = (canonical: string) => 'sha256:' + createHash('sha256').update(canonical).digest('hex');
function calculateFare(input: Parameters<typeof computeFare>[0]): FareBreakdown {
  try { return computeFare({ ...input, hash: snapshotHash }); }
  catch (error) {
    if (error instanceof FareError) fail('This route cannot be priced with the saved rules. Contact support. ' + error.message);
    throw error;
  }
}
// Six calendar months, through the end of that day in India.
function latestScheduleMs(now: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(now));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const targetMonth = value('month') - 1 + 6;
  const year = value('year') + Math.floor(targetMonth / 12);
  const month = targetMonth % 12;
  const day = Math.min(value('day'), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return Date.UTC(year, month, day + 1) - 5.5 * 3_600_000 - 1;
}
function fail(message: string): never { throw new HttpsError('failed-precondition', message); }
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {};
const text = (v: unknown): string => typeof v === 'string' ? v : '';
const signature = (v: unknown): string => createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex');
// Firestore rejects undefined fields in parsed optional place properties.
const cleanPlace = (place: unknown): Place => JSON.parse(JSON.stringify(place)) as Place;
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new HttpsError('invalid-argument', result.error.issues[0]?.message ?? 'Invalid change request.');
  return result.data;
}
function bookingAccess(b: Record<string, unknown>, caller: Caller) {
  if (b.customerUid !== caller.uid) throw new HttpsError('permission-denied', 'This booking is not yours.');
  if (b.supportHold === true) fail('Support is reviewing this booking. Please contact support.');
}
function basicFare(b: Record<string, unknown>) {
  const quote = record(b.estimate) as unknown as FareBreakdown;
  const snapshot = record(b.pricingRuleSnapshot);
  if (!quote.pricingRuleId || snapshot.id !== quote.pricingRuleId) fail('This older booking needs support to make changes.');
  return { quote, rule: asRule(quote.pricingRuleId, snapshot) };
}
function hasFinancialCommitment(b: Record<string, unknown>) {
  const reward = record(b.rewardSnapshot);
  return Boolean(b.businessAccountId || reward.couponCode || Number(reward.discountPaise ?? 0) > 0 ||
    Number(reward.walletRedeemedPaise ?? 0) > 0 || Number(reward.milesRedeemedPoints ?? 0) > 0 ||
    ['pending', 'authorized', 'captured', 'refunded', 'partially_refunded', 'cash_collected'].includes(text(b.paymentStatus)));
}
function assertSchedule(b: Record<string, unknown>, next: number, now: number) {
  if (!['requested', 'searching_driver'].includes(text(b.status)) || b.assignedDriverUid) {
    fail('A driver is already assigned or the trip has moved. Contact support to reschedule.');
  }
  if (hasFinancialCommitment(b)) fail('Bookings with payments, rewards or business limits need support to reschedule.');
  if (next < now + 30 * 60_000 || next > latestScheduleMs(now)) fail('Choose a pickup at least 30 minutes ahead and within 6 months.');
}
function assertRunning(b: Record<string, unknown>) {
  if (!['trip_started', 'in_progress'].includes(text(b.status)) || !b.assignedDriverUid) {
    fail('Changes are available while an assigned trip is in progress.');
  }
}
function changeView(change: Record<string, unknown>) {
  return {
    id: change.id, kind: change.kind, stage: change.stage, expiresAtMs: change.expiresAtMs,
    scheduledForMs: change.scheduledForMs ?? null, destination: change.destination ?? null,
    plannedEndAtMs: change.plannedEndAtMs ?? null, projectedFare: change.projectedFare,
    previousTotalPaise: change.previousTotalPaise,
  };
}

/** Preview uses the booking's saved rates. No change is applied until confirmed. */
export async function previewTripChangeForCaller(caller: Caller, raw: unknown) {
  requireCustomerCaller(caller);
  const input = parse(previewInput, raw);
  const ref = db().doc('bookings/' + input.bookingId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Booking not found.');
  const b = snap.data() ?? {};
  bookingAccess(b, caller);
  const now = Date.now();
  const { quote, rule } = basicFare(b);
  const pickup = parse(placeInputSchema, b.pickup);
  const destination = parse(placeInputSchema, b.destination);
  const baseDestination = signature(b.destination);
  let change: Record<string, unknown>;
  if (input.kind === 'schedule') {
    assertSchedule(b, input.scheduledForMs, now);
    const stops = Array.isArray(b.stops) ? b.stops.map((s) => parse(placeInputSchema, s).location) : [];
    const route = await measureRoute(pickup.location, destination.location, input.scheduledForMs, stops);
    if (route.source !== 'google_routes' || route.durationSeconds === null) fail('Road routing is unavailable. Try again before changing the pickup.');
    const projectedFare = calculateFare({
      rule, zoneId: rule.zoneId, distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds ?? 0,
      waitingMinutes: 0, localStartHour: localStartHour(input.scheduledForMs, rule.zoneId),
      localStartMinute: localStartMinute(input.scheduledForMs, rule.zoneId), surgeMultiplier: 1,
      packageTierId: quote.packageTierId, quoteId: 'change-' + randomUUID(), kind: 'estimate', nowMs: now,
    });
    change = { kind: input.kind, scheduledForMs: input.scheduledForMs, route, projectedFare };
  } else {
    assertRunning(b);
    const started = epochMs(b.tripStartedAtMs);
    const startKm = b.startOdometerKm;
    const currentKm = b.currentOdometerKm;
    if (started === null || typeof startKm !== 'number' || typeof currentKm !== 'number' || currentKm < startKm) {
      fail('The driver must first record a valid trip meter reading.');
    }
    let remainingMeters = 0;
    let remainingSeconds = 0;
    let nextDestination: Place | null = null;
    let route: Awaited<ReturnType<typeof measureRoute>> | null = null;
    let plannedEndAtMs: number | null = null;
    if (input.kind === 'destination') {
      if (b.tripDirection !== 'one_way' || (Array.isArray(b.stops) && b.stops.length) ||
        b.serviceTypeId === 'chauffeur_daily') fail('Destination changes currently require a one-way trip without stops.');
      nextDestination = cleanPlace(input.destination);
      if (nextDestination.state.trim().toLowerCase() !== destination.state.trim().toLowerCase()) {
        fail('A change across states needs support to review the tax treatment.');
      }
      if (nextDestination.location.lat === destination.location.lat && nextDestination.location.lng === destination.location.lng) {
        fail('Choose a different destination.');
      }
      const live = (await rtdb().ref('activeBookings/' + input.bookingId + '/location').get()).val() as Record<string, unknown> | null;
      if (!live || typeof live.lat !== 'number' || typeof live.lng !== 'number' ||
        typeof live.receivedAtMs !== 'number' || now - live.receivedAtMs > 120_000 ||
        live.receivedAtMs > now + 30_000) fail('A fresh driver location is needed to estimate the new route.');
      route = await measureRoute({ lat: live.lat, lng: live.lng }, nextDestination.location, null);
      if (route.source !== 'google_routes' || route.durationSeconds === null) fail('Road routing is unavailable. Try again later.');
      remainingMeters = route.distanceMeters;
      remainingSeconds = route.durationSeconds;
    } else {
      if (rule.pricingModel !== 'hourly_package') fail('Extra time is available for hourly packages.');
      const tier = rule.packages.find((p) => p.id === quote.packageTierId);
      if (!tier) fail('The saved package is unavailable. Contact support.');
      const baseEnd = started + tier.hours * 3_600_000;
      plannedEndAtMs = Math.max(now, baseEnd, Number(b.plannedEndAtMs ?? 0)) + input.extraMinutes * 60_000;
      remainingSeconds = Math.ceil((plannedEndAtMs - now) / 1000);
    }
    const depart = epochMs(b.scheduledForMs) ?? started;
    const projectedFare = calculateFare({
      rule, zoneId: rule.zoneId, distanceMeters: (currentKm - startKm) * 1000 + remainingMeters,
      quotedDistanceMeters: typeof b.estimatedDistanceMeters === 'number' ? b.estimatedDistanceMeters : null,
      durationSeconds: Math.max(0, Math.floor((now - started) / 1000)) + remainingSeconds,
      waitingMinutes: Number(b.pickupWaitingMinutes ?? 0), localStartHour: localStartHour(depart, rule.zoneId),
      localStartMinute: localStartMinute(depart, rule.zoneId), surgeMultiplier: 1,
      packageTierId: quote.packageTierId, quoteId: quote.quoteId, kind: 'estimate', nowMs: now,
    });
    change = { kind: input.kind, destination: nextDestination, plannedEndAtMs, route, projectedFare };
  }
  change = {
    ...change, id: randomUUID(), stage: 'preview', expiresAtMs: now + CHANGE_LIFETIME_MS,
    previousTotalPaise: (b.runningFare as FareBreakdown | undefined)?.totalPaise ?? quote.totalPaise,
    baseDestination, baseSchedule: epochMs(b.scheduledForMs),
    driverUid: b.assignedDriverUid ?? null, createdAtMs: now,
  };
  await db().runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const latest = current.data() ?? {};
    if (!current.exists) throw new HttpsError('not-found', 'Booking not found.');
    bookingAccess(latest, caller);
    if (signature(latest.destination) !== baseDestination || epochMs(latest.scheduledForMs) !== epochMs(b.scheduledForMs) ||
      (latest.assignedDriverUid ?? null) !== (b.assignedDriverUid ?? null)) fail('The booking changed. Get a fresh estimate.');
    if (input.kind === 'schedule') assertSchedule(latest, input.scheduledForMs, Date.now());
    else assertRunning(latest);
    if (record(latest.pendingTripChange).stage === 'awaiting_driver' &&
      Number(record(latest.pendingTripChange).expiresAtMs ?? 0) > Date.now()) fail('A change is already awaiting the driver.');
    tx.update(ref, { pendingTripChange: change });
  });
  return changeView(change);
}

async function retryDispatch(bookingId: string) {
  const ref = db().doc('bookings/' + bookingId);
  const result = await offerTrip(bookingId);
  if (result.offered) await ref.update({ rescheduleDispatchPending: false });
}

/** Customer confirms a preview. Live changes also require the assigned driver's approval. */
export async function respondTripChangeForCaller(caller: Caller, raw: unknown) {
  const input = parse(responseInput, raw);
  const ref = db().doc('bookings/' + input.bookingId);
  const now = Date.now();
  const outcome = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Booking not found.');
    const b = snap.data() ?? {};
    const change = record(b.pendingTripChange);
    if (change.id !== input.changeId) fail('This change is no longer available.');
    const transactionNow = Date.now();
    const stage = text(change.stage);
    const customer = b.customerUid === caller.uid;
    const driver = b.assignedDriverUid === caller.uid && change.driverUid === caller.uid;
    if (stage === 'preview' && customer) requireCustomerCaller(caller);
    else if (stage === 'awaiting_driver' && driver) requireDriverCaller(caller);
    else if (stage === 'awaiting_driver' && customer && input.decision === 'decline') requireCustomerCaller(caller);
    else throw new HttpsError('permission-denied', 'You cannot respond to this change.');
    if (Number(change.expiresAtMs ?? 0) <= transactionNow) fail('This estimate expired. Request a fresh estimate.');
    if (signature(b.destination) !== change.baseDestination || epochMs(b.scheduledForMs) !== change.baseSchedule ||
      (b.assignedDriverUid ?? null) !== change.driverUid) fail('The booking changed. Request a fresh estimate.');
    if (input.decision === 'decline') {
      tx.update(ref, { pendingTripChange: null });
      return { state: 'declined', b, change };
    }
    if (stage === 'preview' && change.kind !== 'schedule') {
      assertRunning(b);
      tx.update(ref, { pendingTripChange: { ...change, stage: 'awaiting_driver' } });
      return { state: 'awaiting_driver', b, change };
    }
    const history = ref.collection('events').doc('ev-trip-change-' + input.changeId);
    if (change.kind === 'schedule') {
      const next = Number(change.scheduledForMs);
      assertSchedule(b, next, transactionNow);
      const offers = await tx.get(ref.collection('assignments').where('status', '==', 'offered').limit(101));
      if (offers.size > 100) fail('Too many open offers. Contact support to reschedule.');
      for (const offer of offers.docs) tx.update(offer.ref, {
        status: 'revoked', revokeReason: 'booking_rescheduled', respondedAtMs: now, updatedAtMs: serverTimestamp(),
      });
      const route = record(change.route);
      const commission = record(b.commission);
      const pickup = parse(placeInputSchema, b.pickup);
      const destination = parse(placeInputSchema, b.destination);
      const updatedCommission = typeof commission.rate === 'number' && typeof commission.gstRate === 'number'
        ? commissionSnapshotFor(change.projectedFare as FareBreakdown, commission.rate, commission.gstRate,
          typeof commission.tdsRate === 'number' ? commission.tdsRate : 0, gstTypeForRoute(pickup.state, destination.state))
        : null;
      tx.update(ref, {
        ...(updatedCommission ? { commission: updatedCommission } : {}),
        ...(b.rewardSnapshot ? { rewardSnapshot: { ...record(b.rewardSnapshot),
          customerPayablePaise: (change.projectedFare as FareBreakdown).totalPaise } } : {}),
        scheduledForMs: next, estimate: change.projectedFare, estimatedDistanceMeters: route.distanceMeters,
        estimatedDurationSeconds: route.durationSeconds ?? null, routePolyline: route.encodedPolyline ?? null,
        pendingTripChange: null, rescheduleDispatchPending: true,
        stateVersion: Number(b.stateVersion ?? 0) + 1, updatedAtMs: serverTimestamp(),
      });
    } else {
      assertRunning(b);
      const patch: Record<string, unknown> = { pendingTripChange: null, driverTripEta: null,
        stateVersion: Number(b.stateVersion ?? 0) + 1, updatedAtMs: serverTimestamp() };
      if (change.kind === 'destination') {
        const dest = parse(placeInputSchema, change.destination);
        patch.destination = cleanPlace(dest);
        patch.destinationGeofence = { ...record(b.destinationGeofence), center: dest.location };
        patch.routePolyline = record(change.route).encodedPolyline ?? null;
      } else if (change.kind === 'extension') patch.plannedEndAtMs = change.plannedEndAtMs;
      else fail('Unknown change type.');
      tx.update(ref, patch);
    }
    tx.create(history, { id: history.id, bookingId: input.bookingId, type: 'trip_change_confirmed',
      atMs: serverTimestamp(), actor: { uid: caller.uid, role: stage === 'preview' ? 'customer' : 'driver' },
      fromStatus: b.status, toStatus: b.status, payload: { kind: change.kind, changeId: input.changeId } });
    return { state: 'applied', b, change };
  });
  const b = outcome.b;
  const reference = text(b.reference) || input.bookingId;
  if (outcome.state === 'awaiting_driver' && typeof b.assignedDriverUid === 'string') {
    await deliverInbox({ uid: b.assignedDriverUid, surface: 'driver', id: 'trip_change_request_' + input.changeId,
      type: 'driver_assigned', title: 'Customer requested a trip change', body: reference + ' has a change request. Review it in your trip screen.',
      route: '/trip', bookingId: input.bookingId });
  }
  if (outcome.state === 'applied' || outcome.state === 'declined') {
    const applied = outcome.state === 'applied';
    if (outcome.change.kind === 'schedule' && applied) {
      await retryDispatch(input.bookingId).catch((e: unknown) => console.warn('Reschedule dispatch retry pending', String(e)));
    }
    if (outcome.change.kind === 'destination' && applied) {
      await rtdb().ref('activeBookings/' + input.bookingId).update({
        etaMinutes: null, etaDistanceMeters: null, etaCalculatedAtMs: null, routePolyline: null,
      }).catch((e: unknown) => console.warn('Could not clear previous trip route', String(e)));
    }
    if (typeof b.customerUid === 'string') await deliverInbox({ uid: b.customerUid, surface: 'customer',
      id: 'trip_change_result_' + input.changeId, type: 'booking_confirmed',
      title: applied ? 'Trip change confirmed' : 'Trip change declined',
      body: reference + (applied ? ' has been updated.' : ' remains unchanged.'),
      route: '/trips/' + input.bookingId, bookingId: input.bookingId });
  }
  return { state: outcome.state };
}

export const scheduledTripChangeDispatchRetry = onSchedule(
  { region: REGION, schedule: 'every 5 minutes', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 }, async () => {
    const expired = await db().collection('bookings').where('pendingTripChange.expiresAtMs', '<=', Date.now()).limit(100).get();
    for (const row of expired.docs) {
      await db().runTransaction(async (tx) => {
        const current = await tx.get(row.ref);
        const change = record(current.get('pendingTripChange'));
        if (typeof change.expiresAtMs === 'number' && change.expiresAtMs <= Date.now()) {
          tx.update(row.ref, { pendingTripChange: null });
        }
      });
    }
    const pending = await db().collection('bookings').where('rescheduleDispatchPending', '==', true).limit(50).get();
    for (const row of pending.docs) {
      if (!['requested', 'searching_driver'].includes(text(row.get('status')))) {
        await row.ref.update({ rescheduleDispatchPending: false });
      } else await retryDispatch(row.id).catch((e: unknown) => console.warn('Reschedule dispatch retry failed', String(e)));
    }
  },
);

/** Templates reference the caller's completed trips and never copy contacts or payment data. */
export async function manageTripTemplateForCaller(caller: Caller, raw: unknown) {
  requireCustomerCaller(caller);
  const input = parse(templateInput, raw);
  const ref = db().doc('customerTripTemplates/' + caller.uid);
  return db().runTransaction(async (tx) => {
    const [saved, booking] = await Promise.all([
      tx.get(ref), input.action === 'save' ? tx.get(db().doc('bookings/' + input.bookingId)) : Promise.resolve(null),
    ]);
    const rows: Array<{ bookingId: string; name: string }> = Array.isArray(saved.get('rows')) ? saved.get('rows') : [];
    if (input.action === 'delete') {
      tx.set(ref, { rows: rows.filter((r) => r.bookingId !== input.bookingId), updatedAtMs: serverTimestamp() });
    } else {
      if (!booking?.exists || booking.get('customerUid') !== caller.uid || booking.get('status') !== 'completed') {
        throw new HttpsError('permission-denied', 'Choose one of your completed trips.');
      }
      const next = [{ bookingId: input.bookingId, name: input.name }, ...rows.filter((r) => r.bookingId !== input.bookingId)];
      if (next.length > 8) fail('Remove a saved template before adding another.');
      tx.set(ref, { rows: next, updatedAtMs: serverTimestamp() });
    }
    return { ok: true };
  });
}
export async function getTripTemplatesForCaller(caller: Caller) {
  requireCustomerCaller(caller);
  const snap = await db().doc('customerTripTemplates/' + caller.uid).get();
  const rows: Array<{ bookingId: string; name: string }> = Array.isArray(snap.get('rows')) ? snap.get('rows') : [];
  const bookings = await Promise.all(rows.slice(0, 8).map((r) => db().doc('bookings/' + r.bookingId).get()));
  return { rows: rows.filter((r, i) => bookings[i]?.exists && bookings[i]?.get('customerUid') === caller.uid &&
    bookings[i]?.get('status') === 'completed') };
}

/** Assigned duties only. Estimated end times are planning hints and include a visible buffer. */
export async function getDriverDutyCalendarForCaller(caller: Caller) {
  requireDriverCaller(caller);
  const now = Date.now();
  const horizon = now + 7 * 86_400_000;
  const statuses = ['assigned', 'driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'];
  const col = db().collection('bookings');
  // Query numeric and legacy Timestamp schedules separately because Firestore
  // comparisons are type-sensitive. Include current duties with no schedule.
  const [future, legacy, current] = await Promise.all([
    col.where('assignedDriverUid', '==', caller.uid).where('status', 'in', statuses)
      .where('scheduledForMs', '>=', now).where('scheduledForMs', '<', horizon)
      .orderBy('scheduledForMs').limit(101).get(),
    col.where('assignedDriverUid', '==', caller.uid).where('status', 'in', statuses)
      .where('scheduledForMs', '>=', Timestamp.fromMillis(now)).where('scheduledForMs', '<', Timestamp.fromMillis(horizon))
      .orderBy('scheduledForMs').limit(101).get(),
    col.where('assignedDriverUid', '==', caller.uid).where('status', 'in', statuses).limit(101).get(),
  ]);
  const byId = new Map([...future.docs, ...legacy.docs, ...current.docs].map((d) => [d.id, d]));
  const rows = [...byId.values()].map((d) => {
    const b = d.data();
    const scheduled = epochMs(b.scheduledForMs);
    const started = epochMs(b.tripStartedAtMs);
    const start = scheduled ?? started ?? epochMs(b.createdAtMs);
    const quote = record(b.estimate);
    const rule = record(b.pricingRuleSnapshot);
    const tier = (Array.isArray(rule.packages) ? rule.packages : []).map(record).find((p) => p.id === quote.packageTierId);
    const packageHours = typeof tier?.hours === 'number' && tier.hours > 0 ? tier.hours : null;
    const duration = packageHours !== null ? packageHours * 3_600_000 :
      typeof b.estimatedDurationSeconds === 'number' && b.estimatedDurationSeconds > 0
        ? Math.ceil(b.estimatedDurationSeconds * 1000) : null;
    return { bookingId: d.id, reference: text(b.reference), status: text(b.status), startAtMs: start,
      estimatedEndAtMs: start !== null && duration !== null ? (started ?? start) + duration : null,
      plannedEndAtMs: epochMs(b.plannedEndAtMs), pickup: text(record(b.pickup).label) };
  }).filter((r) => r.startAtMs !== null && r.startAtMs < horizon &&
    (r.startAtMs >= now || ['driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'].includes(r.status) ||
      (r.status === 'assigned' && r.startAtMs >= now - 86_400_000)))
    .sort((a, b) => (a.startAtMs ?? 0) - (b.startAtMs ?? 0));
  return { rows: rows.slice(0, 100), limited: future.size > 100 || legacy.size > 100 || current.size > 100 || rows.length > 100,
    checkedAtMs: now, bufferMinutes: 30 };
}

/** Nearby times are planning hints based on online drivers and recorded commitments.
 * They do not reserve a driver or predict future online availability.
 */
export async function suggestTripPickupTimesForCaller(caller: Caller, raw: unknown) {
  requireCustomerCaller(caller);
  const input = parse(suggestionsInput, raw);
  const snap = await db().doc('bookings/' + input.bookingId).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Booking not found.');
  const b = snap.data() ?? {};
  bookingAccess(b, caller);
  const now = Date.now();
  assertSchedule(b, input.scheduledForMs, now);
  const quote = record(b.estimate);
  const rule = record(b.pricingRuleSnapshot);
  const tier = (Array.isArray(rule.packages) ? rule.packages : []).map(record).find((p) => p.id === quote.packageTierId);
  const durationMs = typeof tier?.hours === 'number' && tier.hours > 0 ? tier.hours * 3_600_000 :
    typeof b.estimatedDurationSeconds === 'number' && b.estimatedDurationSeconds > 0 ? b.estimatedDurationSeconds * 1000 : null;
  const times = [0, 30, 60].map((minutes) => input.scheduledForMs + minutes * 60_000)
    .filter((time) => time <= latestScheduleMs(now));
  if (!durationMs || !text(b.zoneId) || !text(b.serviceTypeId)) {
    return { times: times.map((scheduledForMs) => ({ scheduledForMs, indicativeDrivers: null })), checkedAtMs: now };
  }
  const [profiles, bookings, legacyBookings] = await Promise.all([
    db().collection('driverProfiles').where('verificationStatus', '==', 'approved')
      .where('availabilityState', '==', 'online').limit(101).get(),
    db().collection('bookings').where('zoneId', '==', b.zoneId)
      .where('status', 'in', ['assigned', 'driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'])
      .where('scheduledForMs', '>=', Math.max(now - 7 * 86_400_000, input.scheduledForMs - 7 * 86_400_000))
      .where('scheduledForMs', '<', times[times.length - 1]! + durationMs + 30 * 60_000)
      .orderBy('scheduledForMs').limit(301).get(),
    db().collection('bookings').where('zoneId', '==', b.zoneId)
      .where('status', 'in', ['assigned', 'driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'])
      .where('scheduledForMs', '>=', Timestamp.fromMillis(Math.max(now - 7 * 86_400_000, input.scheduledForMs - 7 * 86_400_000)))
      .where('scheduledForMs', '<', Timestamp.fromMillis(times[times.length - 1]! + durationMs + 30 * 60_000))
      .orderBy('scheduledForMs').limit(301).get(),
  ]);
  const eligible = profiles.docs.filter((doc) => {
    const p = doc.data();
    return p.zoneId === b.zoneId && p.accountStatus !== 'suspended' && Array.isArray(p.serviceTypeIds) &&
      driverSupportsServiceType(p.serviceTypeIds as ServiceTypeId[], b.serviceTypeId as ServiceTypeId);
  }).map((doc) => doc.id);
  const commitments = [...bookings.docs, ...legacyBookings.docs].map((doc) => {
    const row = doc.data();
    const start = epochMs(row.scheduledForMs) ?? epochMs(row.tripStartedAtMs);
    const q = record(row.estimate);
    const r = record(row.pricingRuleSnapshot);
    const packageTier = (Array.isArray(r.packages) ? r.packages : []).map(record).find((p) => p.id === q.packageTierId);
    const duration = typeof packageTier?.hours === 'number' && packageTier.hours > 0 ? packageTier.hours * 3_600_000 :
      typeof row.estimatedDurationSeconds === 'number' && row.estimatedDurationSeconds > 0 ? row.estimatedDurationSeconds * 1000 : null;
    return { uid: text(row.assignedDriverUid), start, end: epochMs(row.plannedEndAtMs) ?? (start !== null && duration !== null ? start + duration : null) };
  });
  return { checkedAtMs: now, times: times.map((scheduledForMs) => ({
    scheduledForMs,
    indicativeDrivers: profiles.size > 100 || bookings.size > 300 || legacyBookings.size > 300 || commitments.some((c) => c.end === null)
      ? null : eligible.filter((uid) => !commitments.some((c) => c.uid === uid && c.start !== null && c.end !== null &&
        scheduledForMs < c.end + 30 * 60_000 && scheduledForMs + durationMs + 30 * 60_000 > c.start)).length,
  })) };
}

export const previewTripChange = onCall(CALLABLE_OPTIONS, (r) => {
  if (!r.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  return previewTripChangeForCaller(requireAuth(r), r.data);
});
export const respondTripChange = onCall(CALLABLE_OPTIONS, (r) => respondTripChangeForCaller(requireAuth(r), r.data));
export const manageTripTemplate = onCall(CALLABLE_OPTIONS, (r) => manageTripTemplateForCaller(requireAuth(r), r.data));
export const getTripTemplates = onCall(CALLABLE_OPTIONS, (r) => getTripTemplatesForCaller(requireAuth(r)));
export const getDriverDutyCalendar = onCall(CALLABLE_OPTIONS, (r) => getDriverDutyCalendarForCaller(requireAuth(r)));

export const suggestTripPickupTimes = onCall(CALLABLE_OPTIONS, (r) => suggestTripPickupTimesForCaller(requireAuth(r), r.data));
