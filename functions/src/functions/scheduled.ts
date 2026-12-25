import { onSchedule } from 'firebase-functions/v2/scheduler';
import { db, rtdb, writeAuditLog } from '../lib/admin';
import { REGION } from '../lib/config';
import { COLLECTIONS, DISPATCH_LOCATION_MAX_AGE_MS, RTDB_PATHS, RTDB_RETENTION } from '@drivx/domain';
import { offerTrip, workFactsFor } from '../lib/dispatch';
import { deliverInbox } from '../lib/notify';
import { indiaSettlementDay, createDailySettlement } from '../lib/dues';
import { SUBCOLLECTIONS } from '@drivx/domain';

/**
 * Stale-location sweeper.
 *
 * Live tracking nodes are meant to be short-lived: they are deleted when a trip
 * completes. A crashed driver app, a killed background process or a failed
 * function leaves an orphan behind, and an orphan is precisely the kind of node
 * that leaks a person's movements after the trip is over. This runs every
 * fifteen minutes and removes anything past its own expiry.
 *
 * OTP expiry is handled by Firestore TTL (see firebase/firestore.indexes.json)
 * rather than by a second implementation here.
 */
export const sweepStaleLocationData = onSchedule(
  { region: REGION, schedule: 'every 15 minutes', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 },
  async () => {
    const now = Date.now();
    const dbRef = rtdb();

    const expiredBookings = await dbRef
      .ref('activeBookings')
      .orderByChild('expiresAtMs')
      .endAt(now)
      .limitToFirst(500)
      .once('value');

    const expiredValues = (expiredBookings.val() ?? {}) as Record<string, { driverUid?: unknown }>;
    const bookingKeys: string[] = Object.keys(expiredValues);
    await Promise.all(bookingKeys.map(async (key) => {
      const driverUid = typeof expiredValues[key]?.driverUid === 'string' ? String(expiredValues[key]!.driverUid) : null;
      const activeRef = dbRef.ref(`activeBookings/${key}`);
      const result = await activeRef.transaction((current) => {
        if (!current || Number(current.expiresAtMs ?? 0) > now) return undefined;
        return null;
      });
      if (!result.committed) return;

      const bookingSnap = await db().doc(`bookings/${key}`).get();
      const bookingStatus = String(bookingSnap.data()?.status ?? '');
      const isTerminal = !bookingSnap.exists || ['completed', 'cancelled', 'no_show', 'expired'].includes(bookingStatus);
      await Promise.all([
        ...(isTerminal ? [dbRef.ref(`authz/${key}/trackingEnabled`).set(false)] : []),
        ...(driverUid ? [dbRef.ref(`driverLocations/${driverUid}`).remove()] : []),
      ]);
    }));

    // A driver location older than the staleness window is not a live position.
    const staleLocations = await dbRef
      .ref('driverLocations')
      .orderByChild('receivedAtMs')
      .endAt(now - RTDB_RETENTION.staleAfterMs * 3)
      .limitToFirst(500)
      .once('value');

    const locationKeys: string[] = Object.keys(staleLocations.val() ?? {});
    for (const key of locationKeys) {
      await dbRef.ref(`driverLocations/${key}`).remove();
    }

    // Offline drivers have no business still holding a presence row.
    const stalePresence = await dbRef
      .ref('presence')
      .orderByChild('updatedAtMs')
      .endAt(now - RTDB_RETENTION.presenceTtlMs)
      .limitToFirst(500)
      .once('value');

    const presenceKeys: string[] = Object.keys(stalePresence.val() ?? {});
    for (const key of presenceKeys) {
      await dbRef.ref(`presence/${key}`).remove();
    }

    console.log(
      JSON.stringify({
        level: 'info',
        fn: 'sweepStaleLocationData',
        activeBookingsRemoved: bookingKeys.length,
        locationsRemoved: locationKeys.length,
        presenceRemoved: presenceKeys.length,
      }),
    );
  },
);

/** Remove dispatch coordinates quickly after an app stops refreshing its pin. */
export const sweepStaleDispatchPins = onSchedule(
  { region: REGION, schedule: 'every 1 minutes', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 },
  async () => {
    const now = Date.now();
    const root = await rtdb().ref('dispatchGrid').once('value');
    const zones = (root.val() ?? {}) as Record<string, Record<string, { updatedAtMs?: unknown }>>;
    const removals: Promise<void>[] = [];
    for (const [zoneId, drivers] of Object.entries(zones)) {
      for (const [driverUid, pin] of Object.entries(drivers ?? {})) {
        const updatedAtMs = Number(pin?.updatedAtMs ?? 0);
        if (!Number.isFinite(updatedAtMs) || updatedAtMs < now - DISPATCH_LOCATION_MAX_AGE_MS) {
          removals.push(rtdb().ref(`dispatchGrid/${zoneId}/${driverUid}`).remove());
        }
      }
    }
    await Promise.all(removals);
    if (removals.length > 0) {
      console.log(JSON.stringify({ level: 'info', fn: 'sweepStaleDispatchPins', removed: removals.length }));
    }
  },
);

/** Expire unanswered offers and hand each booking to the next eligible driver. */
export const sweepExpiredDriverOffers = onSchedule(
  { region: REGION, schedule: 'every 1 minutes', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 },
  async () => {
    const now = Date.now();
    const expired = await db()
      .collectionGroup('assignments')
      .where('status', '==', 'offered')
      .where('expiresAtMs', '<=', now)
      .limit(100)
      .get();
    let advanced = 0;
    for (const offer of expired.docs) {
      const bookingId = offer.ref.parent.parent?.id;
      if (!bookingId) continue;
      const didExpire = await db().runTransaction(async (transaction) => {
        const current = await transaction.get(offer.ref);
        if (!current.exists || current.data()?.status !== 'offered') return false;
        const expiry = Number(current.data()?.expiresAtMs ?? 0);
        if (expiry > Date.now()) return false;
        transaction.update(offer.ref, { status: 'expired', respondedAtMs: now, updatedAtMs: now });
        return true;
      });
      if (!didExpire) continue;
      await offerTrip(bookingId);
      advanced += 1;
    }
    if (advanced > 0) {
      console.log(JSON.stringify({ level: 'info', fn: 'sweepExpiredDriverOffers', advanced }));
    }
  },
);

/** Give a driver one timely reminder to review the pickup before a scheduled job. */
export const remindDriverBeforePickup = onSchedule(
  { region: REGION, schedule: 'every 5 minutes', memory: '256MiB' },
  async () => {
    const now = Date.now();
    const start = now + 25 * 60_000;
    const end = now + 30 * 60_000;
    const upcoming = await db()
      .collection('bookings')
      .where('status', '==', 'assigned')
      .where('scheduledForMs', '>=', start)
      .where('scheduledForMs', '<', end)
      .limit(200)
      .get();

    for (const row of upcoming.docs) {
      const booking = row.data();
      const driverUid = typeof booking.assignedDriverUid === 'string' ? booking.assignedDriverUid : null;
      if (!driverUid) continue;
      const reference = typeof booking.reference === 'string' ? booking.reference : row.id;
      await deliverInbox({
        uid: driverUid,
        surface: 'driver',
        id: `pickup_reminder_${row.id}`,
        type: 'scheduled_booking_reminder',
        title: 'Pickup in about 30 minutes',
        body: `Trip ${reference} is coming up. Check the pickup address, route and customer notes, then start toward pickup on time.`,
        route: '/trip',
        bookingId: row.id,
      });
    }
  },
);

/** Combine today's trip remittances and approved penalties at the 10 PM IST deadline. */
export const finalizeDriverDailySettlements = onSchedule(
  { region: REGION, schedule: '0 22 * * *', timeZone: 'Asia/Kolkata', memory: '256MiB', cpu: 'gcf_gen1', maxInstances: 1 },
  async () => {
    const settlementDay = indiaSettlementDay();
    const driverDays = new Map<string, Set<string>>();
    let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    for (;;) {
      let query = db().collectionGroup(SUBCOLLECTIONS.driverDues)
        .where('status', '==', 'unpaid')
        .orderBy('__name__')
        .limit(500);
      if (cursor) query = query.startAfter(cursor);
      const page = await query.get();
      for (const row of page.docs) {
        const day = typeof row.get('settlementDay') === 'string' ? String(row.get('settlementDay')) : null;
        if (day && day > settlementDay) continue;
        if (typeof row.get('dailySettlementDueId') === 'string') continue;
        const kind = String(row.get('kind') ?? '');
        if (kind !== 'commission' && kind !== 'speed_penalty' && kind !== 'late_arrival_penalty' && kind !== 'daily_settlement') continue;
        const driverUid = row.ref.parent.parent?.id;
        if (driverUid) {
          const days = driverDays.get(driverUid) ?? new Set<string>();
          days.add(settlementDay);
          driverDays.set(driverUid, days);
        }
      }
      if (page.size < 500) break;
      cursor = page.docs.at(-1);
    }
    const tasks = [...driverDays].flatMap(([driverUid, days]) => [...days].map((day) => ({ driverUid, day })));
    for (let index = 0; index < tasks.length; index += 10) {
      await Promise.all(tasks.slice(index, index + 10).map(async ({ driverUid, day }) => {
        await createDailySettlement(driverUid, day);
        if (day !== settlementDay) return;

        const profileRef = db().collection(COLLECTIONS.driverProfiles).doc(driverUid);
        const [profile, work] = await Promise.all([profileRef.get(), workFactsFor(driverUid)]);
        if (!profile.exists || profile.get('availabilityState') !== 'online' || work.outstandingPaise <= 0) return;

        const now = Date.now();
        const zoneId = typeof profile.get('zoneId') === 'string' ? String(profile.get('zoneId')) : null;
        await Promise.all([
          profileRef.update({ availabilityState: 'offline', availabilitySinceMs: null, updatedAtMs: now }),
          ...(zoneId ? [rtdb().ref(RTDB_PATHS.dispatchGrid(zoneId, driverUid)).remove()] : []),
          // Keep the driver's live presence while they are finishing an active
          // trip. The profile is already offline for dispatch; trip tracking
          // still needs its current location until the booking ends.
          ...(!work.carryingBooking ? [rtdb().ref(RTDB_PATHS.presence(driverUid)).set({
            driverUid,
            state: 'offline',
            zoneId,
            location: null,
            updatedAtMs: now,
            clientId: null,
          })] : []),
        ]);
        await writeAuditLog({
          actorUid: 'system:daily-settlement',
          actorRole: 'system',
          action: 'driver_automatically_paused_for_unpaid_settlement',
          targetType: 'driver',
          targetId: driverUid,
          before: { availabilityState: 'online' },
          after: { availabilityState: 'offline', settlementDay, outstandingPaise: work.outstandingPaise },
        });
      }));
    }
    console.log(JSON.stringify({ level: 'info', fn: 'finalizeDriverDailySettlements', settlementDay, settlements: tasks.length }));
  },
);
