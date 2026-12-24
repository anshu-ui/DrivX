import { randomUUID } from 'node:crypto';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { z } from 'zod';
import { assignmentIdFor, assignmentPath } from '@drivx/domain';
import { db, epochMs, rtdb, serverTimestamp, writeAuditLog } from '../lib/admin';
import { CALLABLE_OPTIONS, REGION } from '../lib/config';
import { offerTrip } from '../lib/dispatch';
import { deliverInbox } from '../lib/notify';
import { requireAdmin, requireAdminCaller, requireVerifiedDriver, requireVerifiedDriverCaller, type Caller } from '../lib/guards';

const configRef = () => db().doc('appConfig/backupDispatch');
const inputSchema = z.object({ bookingId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/), reason: z.string().trim().min(4).max(200) });
function parseRelease(raw: unknown) {
  const result = inputSchema.safeParse(raw);
  if (!result.success) throw new HttpsError('invalid-argument', 'A booking ID and reason are required.');
  return result.data;
}
function policy(raw: Record<string, unknown>) {
  return { enabled: raw.enabled !== false, graceMinutes: Number.isInteger(raw.graceMinutes) && Number(raw.graceMinutes) >= 10 && Number(raw.graceMinutes) <= 60 ? Number(raw.graceMinutes) : 15 };
}
/** Finish the locked release before another driver can accept or see live tracking. */
async function finishRelease(bookingId: string) {
  const ref = db().doc('bookings/' + bookingId);
  const token = randomUUID();
  const b = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() ?? {};
    if (data.backupDispatchLocked !== true || Number(data.backupLeaseUntilMs ?? 0) > Date.now()) return null;
    tx.update(ref, { backupLeaseToken: token, backupLeaseUntilMs: Date.now() + 10 * 60_000 });
    return data;
  });
  if (!b) return;
  const release = b.backupRelease as { driverUid?: string; version?: number } | undefined;
  if (!release || typeof release.version !== 'number') throw new Error('Missing backup release record');
  await Promise.all([rtdb().ref('authz/' + bookingId).remove(), rtdb().ref('activeBookings/' + bookingId).remove()]);
  const reference = String(b.reference ?? bookingId);
  const customerUid = String(b.customerUid ?? '');
  const notices = await Promise.all([
    ...(customerUid ? [deliverInbox({ uid: customerUid, surface: 'customer', id: 'backup_customer_' + bookingId + '_' + release.version,
      type: 'driver_assigned', title: 'Finding a replacement driver', body: 'We are finding another driver for ' + reference + '. Your booking is still open.',
      route: '/trips/' + bookingId, bookingId })] : []),
    ...(release.driverUid ? [deliverInbox({ uid: release.driverUid, surface: 'driver', id: 'backup_driver_' + bookingId + '_' + release.version,
      type: 'driver_assigned', title: 'Trip reassigned for backup', body: reference + ' has been returned to dispatch. Your duty is now offline.',
      route: '/', bookingId })] : []),
  ]);
  if (notices.some((ok) => !ok)) throw new Error('Backup notification could not be queued');
  await db().runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.get('backupDispatchLocked') === true && current.get('backupLeaseToken') === token && current.get('backupRelease.version') === release.version) {
      tx.update(ref, { backupDispatchLocked: false, backupLeaseToken: null, backupLeaseUntilMs: null, backupNeedsOffer: true, updatedAtMs: serverTimestamp() });
    }
  });
}
async function offerBackup(bookingId: string) {
  const result = await offerTrip(bookingId);
  if (result.offered) await db().doc('bookings/' + bookingId).update({ backupNeedsOffer: false });
  return Boolean(result.offered);
}

async function release(caller: Caller | null, bookingId: string, reason: string, automatic: boolean, graceMinutes = 15) {
  const ref = db().doc('bookings/' + bookingId);
  const now = Date.now();
  await db().runTransaction(async (tx) => {
    const booking = await tx.get(ref);
    const b = booking.data() ?? {};
    if (!booking.exists) throw new HttpsError('not-found', 'Booking not found.');
    if (b.status !== 'assigned' && b.status !== 'driver_en_route') throw new HttpsError('failed-precondition', 'Only an assigned trip before arrival can be released.');
    if (!caller?.claims.admin && caller?.uid !== b.assignedDriverUid && !automatic) throw new HttpsError('permission-denied', 'This trip is not assigned to you.');
    if (automatic) {
      const scheduled = epochMs(b.scheduledForMs);
      const updated = epochMs(b.updatedAtMs);
      const cutoff = now - graceMinutes * 60_000;
      if (b.status !== 'assigned' || scheduled === null || scheduled > cutoff || updated === null || updated > cutoff) {
        throw new HttpsError('failed-precondition', 'Trip no longer qualifies for automatic backup.');
      }
    }
    const driverUid = typeof b.assignedDriverUid === 'string' ? b.assignedDriverUid : null;
    if (!driverUid) throw new HttpsError('failed-precondition', 'No driver is assigned.');
    const profileRef = db().doc('driverProfiles/' + driverUid);
    const assignmentRef = db().doc(assignmentPath(bookingId, assignmentIdFor(bookingId, driverUid)));
    const [profile, assignment] = await Promise.all([tx.get(profileRef), tx.get(assignmentRef)]);
    const version = Number(b.stateVersion ?? 0) + 1;
    tx.update(ref, { status: 'searching_driver', assignedDriverUid: null, driver: null, customerContact: null,
      driverEnRouteEta: null, driverEnRouteAtMs: null, backupDispatchLocked: true, backupNeedsOffer: true,
      backupRelease: { version, driverUid, reason, by: automatic ? 'system' : caller?.uid, atMs: now },
      stateVersion: version, updatedAtMs: serverTimestamp() });
    if (profile.exists) tx.update(profileRef, { availabilityState: 'offline', availabilitySinceMs: null, updatedAtMs: serverTimestamp() });
    if (assignment.exists) tx.update(assignmentRef, { status: 'revoked', revokeReason: 'driver_released_for_backup', updatedAtMs: serverTimestamp(), respondedAtMs: now });
    tx.create(ref.collection('events').doc('ev-backup-' + version), { id: 'ev-backup-' + version, bookingId,
      type: 'driver_declined', atMs: serverTimestamp(), actor: { uid: caller?.uid ?? null, role: automatic ? 'system' : caller?.claims.admin ? 'admin' : 'driver' },
      fromStatus: b.status, toStatus: 'searching_driver', payload: { reason, via: 'backup_dispatch' } });
  });
  await finishRelease(bookingId);
  const offered = await offerBackup(bookingId);
  await writeAuditLog({ actorUid: caller?.uid ?? 'system', actorRole: automatic ? 'system' : caller?.claims.admin ? 'admin' : 'driver',
    action: 'backup_dispatch_started', targetType: 'booking', targetId: bookingId, reason });
  return { bookingId, offered };
}
export async function releaseTripForBackupForCaller(caller: Caller, raw: unknown) {
  requireVerifiedDriverCaller(caller);
  const input = parseRelease(raw);
  // A dual-role driver can only release their own trip through this action.
  const booking = await db().doc('bookings/' + input.bookingId).get();
  if (booking.get('assignedDriverUid') !== caller.uid) throw new HttpsError('permission-denied', 'This trip is not assigned to you.');
  return release({ ...caller, claims: { ...caller.claims, admin: false } }, input.bookingId, input.reason, false);
}
export async function adminReleaseTripForBackupForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const input = parseRelease(raw);
  return release(caller, input.bookingId, input.reason, false);
}
export async function getBackupDispatchForCaller(caller: Caller) {
  requireAdminCaller(caller);
  const [config, assigned] = await Promise.all([configRef().get(), db().collection('bookings').where('status', '==', 'assigned').limit(300).get()]);
  const p = policy(config.data() ?? {});
  const cutoff = Date.now() - p.graceMinutes * 60_000;
  const candidates = assigned.docs.filter((d) => {
    const scheduled = epochMs(d.get('scheduledForMs'));
    const updated = epochMs(d.get('updatedAtMs'));
    return scheduled !== null && scheduled <= cutoff && updated !== null && updated <= cutoff;
  }).map((d) => ({ id: d.id, reference: String(d.get('reference') ?? d.id), scheduledForMs: epochMs(d.get('scheduledForMs')), driverUid: String(d.get('assignedDriverUid') ?? '') }));
  return { policy: p, candidates, limited: assigned.size === 300 };
}
export async function saveBackupPolicyForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const result = z.object({ enabled: z.boolean(), graceMinutes: z.number().int().min(10).max(60) }).safeParse(raw);
  if (!result.success) throw new HttpsError('invalid-argument', 'Choose a grace period between 10 and 60 minutes.');
  await configRef().set({ ...result.data, updatedAtMs: serverTimestamp() }, { merge: true });
  await writeAuditLog({ actorUid: caller.uid, actorRole: 'admin', action: 'backup_policy_updated', targetType: 'config', targetId: 'backupDispatch', after: result.data });
  return result.data;
}

export const sweepBackupDispatch = onSchedule({ region: REGION, schedule: 'every 5 minutes', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 }, async () => {
  const locked = await db().collection('bookings').where('backupDispatchLocked', '==', true).limit(50).get();
  for (const d of locked.docs) {
    try { await finishRelease(d.id); } catch (e) { console.error('Backup release retry failed', d.id, String(e)); }
  }
  const pending = await db().collection('bookings').where('backupNeedsOffer', '==', true).limit(50).get();
  for (const d of pending.docs) {
    if (d.get('backupDispatchLocked') === true) continue;
    try {
      if (!['requested', 'searching_driver'].includes(String(d.get('status')))) await d.ref.update({ backupNeedsOffer: false });
      else await offerBackup(d.id);
    } catch (e) { console.error('Backup offer retry failed', d.id, String(e)); }
  }
  const p = policy((await configRef().get()).data() ?? {});
  if (!p.enabled) return;
  const cutoff = Date.now() - p.graceMinutes * 60_000;
  const due = await db().collection('bookings').where('status', '==', 'assigned').where('scheduledForMs', '<=', cutoff).limit(50).get();
  for (const d of due.docs) {
    const updated = epochMs(d.get('updatedAtMs'));
    if (updated === null || updated > cutoff) continue;
    try { await release(null, d.id, 'Scheduled pickup overdue with no on-way update', true, p.graceMinutes); }
    catch (e) { console.warn('Automatic backup skipped or failed', d.id, String(e)); }
  }
});
export const releaseTripForBackup = onCall(CALLABLE_OPTIONS, (r) => releaseTripForBackupForCaller(requireVerifiedDriver(r), r.data));
export const adminReleaseTripForBackup = onCall(CALLABLE_OPTIONS, (r) => adminReleaseTripForBackupForCaller(requireAdmin(r), r.data));
export const getBackupDispatch = onCall(CALLABLE_OPTIONS, (r) => getBackupDispatchForCaller(requireAdmin(r)));
export const saveBackupPolicy = onCall(CALLABLE_OPTIONS, (r) => saveBackupPolicyForCaller(requireAdmin(r), r.data));
