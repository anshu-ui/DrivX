/** Isolated Firestore and RTDB emulator integration checks. Build functions first. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const local = (value) => /^(127\.0\.0\.1|localhost):\d+$/.test(value ?? '');
if (process.env.GCLOUD_PROJECT !== 'demo-drivx-trip-changes' ||
  !local(process.env.FIRESTORE_EMULATOR_HOST) || !local(process.env.FIREBASE_DATABASE_EMULATOR_HOST)) {
  throw new Error('Run only with the demo-drivx-trip-changes Firestore and RTDB emulators.');
}
const require = createRequire(import.meta.url);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const app = initializeApp({ projectId: 'demo-drivx-trip-changes',
  databaseURL: 'https://demo-drivx-trip-changes-default-rtdb.firebaseio.com' });
const { db, rtdb } = require('../functions/lib/lib/admin.js');
const changes = require('../functions/lib/functions/tripChanges.js');
const domain = require('../functions/node_modules/@drivx/domain');
const caller = (uid, role) => ({ uid, claims: { role, roles: [role], admin: false, ops: false, driverVerified: role === 'driver' } });
const customer = caller('customer-test', 'customer');
const driver = caller('driver-test', 'driver');
const other = caller('other-test', 'customer');
const now = Date.now();
const place = (label, lat) => ({ label, addressLine1: label, city: 'Gurugram', state: 'Haryana',
  location: { lat, lng: 77.1 }, source: 'saved_place' });
const rule = {
  id: 'test-rule', serviceTypeId: 'chauffeur_own_car', zoneId: 'zone-test', currency: 'INR',
  pricingModel: 'distance_slab', baseFarePaise: 0, perKmPaise: 0, perMinutePaise: 0,
  includedWaitMinutes: 10, waitChargePerMinutePaise: 200, platformFeeRate: 0, gstRate: 0.05,
  nightSurcharge: { enabled: false, fromHour: 22, toHour: 6, mode: 'flat', flatPaise: 0, rate: 0 },
  surge: { enabled: false, maxMultiplier: 1 }, minimumFarePaise: 0, packages: [],
  slabs: [{ upToKilometers: 15, farePaise: 28900, sortOrder: 1 }], slabOverflowPerKmPaise: 1200,
  distanceRounding: 'one_decimal', estimateValidityMinutes: 15, active: true,
  effectiveFromMs: null, effectiveUntilMs: null, updatedByUid: null, updatedAtMs: null,
};
const estimate = domain.computeFare({ rule, zoneId: rule.zoneId, distanceMeters: 12000, durationSeconds: 1800,
  waitingMinutes: 0, localStartHour: 12, surgeMultiplier: 1, kind: 'estimate', nowMs: now });
const base = { customerUid: customer.uid, status: 'requested', assignedDriverUid: null, reference: 'DRX-TEST',
  zoneId: rule.zoneId, serviceTypeId: rule.serviceTypeId, tripDirection: 'one_way', stops: [],
  pickup: place('Pickup address', 28.6), destination: place('Destination address', 28.7),
  scheduledForMs: null, estimatedDistanceMeters: 12000, estimatedDurationSeconds: 1800,
  pricingRuleSnapshot: rule, estimate, paymentStatus: 'estimated', rewardSnapshot: { discountPaise: 0 } };
const oldKey = process.env.GOOGLE_ROUTES_API_KEY;
process.env.GOOGLE_ROUTES_API_KEY = 'emulator-test';
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, ...args) => String(url).includes('routes.googleapis.com')
  ? new Response(JSON.stringify({ routes: [{ distanceMeters: 12000, duration: '1800s', polyline: { encodedPolyline: 'test' } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } })
  : fetchOriginal(url, ...args);
try {
  const id = 'schedule-test';
  const ref = db().doc('bookings/' + id);
  await ref.set(base);
  await ref.collection('assignments').doc('old-offer').set({ status: 'offered', driverUid: 'old-driver' });
  await assert.rejects(() => changes.previewTripChangeForCaller(other, { bookingId: id, kind: 'schedule', scheduledForMs: now + 3600000 }));
  await assert.rejects(() => changes.previewTripChangeForCaller(customer, { bookingId: id, kind: 'schedule', scheduledForMs: now + 60000 }));
  const preview = await changes.previewTripChangeForCaller(customer, { bookingId: id, kind: 'schedule', scheduledForMs: now + 3600000 });
  assert.ok(preview.projectedFare.pricingSnapshotHash);
  const times = await changes.suggestTripPickupTimesForCaller(customer, { bookingId: id, scheduledForMs: now + 3600000 });
  assert.equal(times.times.length, 3);
  await assert.rejects(() => changes.respondTripChangeForCaller(other, { bookingId: id, changeId: preview.id, decision: 'confirm' }));
  assert.equal((await changes.respondTripChangeForCaller(customer, { bookingId: id, changeId: preview.id, decision: 'confirm' })).state, 'applied');
  assert.equal((await ref.get()).get('scheduledForMs'), now + 3600000);
  assert.equal((await ref.collection('assignments').doc('old-offer').get()).get('revokeReason'), 'booking_rescheduled');
  assert.equal((await ref.get()).get('rewardSnapshot.customerPayablePaise'), preview.projectedFare.totalPaise);
  await assert.rejects(() => changes.respondTripChangeForCaller(customer, { bookingId: id, changeId: preview.id, decision: 'confirm' }));

  const liveId = 'live-trip-test';
  const live = db().doc('bookings/' + liveId);
  await live.set({ ...base, status: 'in_progress', assignedDriverUid: driver.uid, tripStartedAtMs: now - 600000,
    startOdometerKm: 1000, currentOdometerKm: 1003 });
  await rtdb().ref('activeBookings/' + liveId + '/location').set({ lat: 28.65, lng: 77.1, receivedAtMs: Date.now() });
  const destination = place('New destination', 28.8);
  await assert.rejects(() => changes.previewTripChangeForCaller(customer, {
    bookingId: liveId, kind: 'destination', destination: { ...destination, state: 'Delhi' },
  }));
  const change = await changes.previewTripChangeForCaller(customer, { bookingId: liveId, kind: 'destination', destination });
  assert.equal((await changes.respondTripChangeForCaller(customer, { bookingId: liveId, changeId: change.id, decision: 'confirm' })).state, 'awaiting_driver');
  assert.equal((await live.get()).get('destination.label'), 'Destination address');
  await assert.rejects(() => changes.respondTripChangeForCaller(other, { bookingId: liveId, changeId: change.id, decision: 'confirm' }));
  assert.equal((await changes.respondTripChangeForCaller(driver, { bookingId: liveId, changeId: change.id, decision: 'confirm' })).state, 'applied');
  assert.equal((await live.get()).get('destination.label'), destination.label);
  assert.equal((await live.get()).get('destinationGeofence.center.lat'), destination.location.lat);

  const hourlyRule = { ...rule, id: 'hourly-rule', serviceTypeId: 'chauffeur_hourly', pricingModel: 'hourly_package',
    packages: [{ id: 'h4', label: '4 hours', hours: 4, includedKilometers: 40, packagePricePaise: 44900,
      extraKmPaise: 1000, extraHourPaise: 12000, sortOrder: 1 }] };
  const hourlyEstimate = domain.computeFare({ rule: hourlyRule, zoneId: rule.zoneId, distanceMeters: 12000,
    durationSeconds: 1800, waitingMinutes: 0, localStartHour: 12, surgeMultiplier: 1, packageTierId: 'h4',
    kind: 'estimate', nowMs: now });
  const hourly = db().doc('bookings/hourly-test');
  await hourly.set({ ...base, status: 'trip_started', assignedDriverUid: driver.uid, tripStartedAtMs: now - 600000,
    startOdometerKm: 1000, currentOdometerKm: 1003, serviceTypeId: 'chauffeur_hourly',
    pricingRuleSnapshot: hourlyRule, estimate: hourlyEstimate });
  const extension = await changes.previewTripChangeForCaller(customer, { bookingId: 'hourly-test', kind: 'extension', extraMinutes: 60 });
  await changes.respondTripChangeForCaller(customer, { bookingId: 'hourly-test', changeId: extension.id, decision: 'confirm' });
  await assert.rejects(() => changes.respondTripChangeForCaller(customer, { bookingId: 'hourly-test', changeId: extension.id, decision: 'confirm' }));
  await changes.respondTripChangeForCaller(driver, { bookingId: 'hourly-test', changeId: extension.id, decision: 'confirm' });
  assert.ok((await hourly.get()).get('plannedEndAtMs') > now + 4 * 3600000);
  const expired = await changes.previewTripChangeForCaller(customer, { bookingId: 'hourly-test', kind: 'extension', extraMinutes: 60 });
  await hourly.update({ 'pendingTripChange.expiresAtMs': now - 1 });
  await assert.rejects(() => changes.respondTripChangeForCaller(customer, { bookingId: 'hourly-test', changeId: expired.id, decision: 'confirm' }));

  await db().doc('bookings/completed-test').set({ ...base, status: 'completed' });
  await changes.manageTripTemplateForCaller(customer, { action: 'save', bookingId: 'completed-test', name: 'Office' });
  assert.equal((await changes.getTripTemplatesForCaller(customer)).rows[0].name, 'Office');
  assert.equal((await changes.getTripTemplatesForCaller(other)).rows.length, 0);
  await assert.rejects(() => changes.manageTripTemplateForCaller(other, { action: 'save', bookingId: 'completed-test', name: 'Office' }));
  await changes.manageTripTemplateForCaller(customer, { action: 'delete', bookingId: 'completed-test' });
  assert.equal((await changes.getTripTemplatesForCaller(customer)).rows.length, 0);
  await assert.rejects(() => changes.getDriverDutyCalendarForCaller(customer));
  assert.ok((await changes.getDriverDutyCalendarForCaller(driver)).rows.some((row) => row.bookingId === liveId));
  console.log('Trip changes, approval, scheduling, templates and duty calendar passed.');
} finally {
  globalThis.fetch = fetchOriginal;
  if (oldKey === undefined) delete process.env.GOOGLE_ROUTES_API_KEY;
  else process.env.GOOGLE_ROUTES_API_KEY = oldKey;
  rtdb().goOffline();
  await db().terminate();
  await deleteApp(app);
}
