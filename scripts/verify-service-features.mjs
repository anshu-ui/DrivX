/**
 * Run against an isolated demo project with Firestore, RTDB and Storage emulators.
 * Build functions first. No production credentials or services are used.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const local = (value) => /^(127\.0\.0\.1|localhost):\d+$/.test(value ?? '');
if (process.env.GCLOUD_PROJECT !== 'demo-drivx-service' ||
  !local(process.env.FIRESTORE_EMULATOR_HOST) || !local(process.env.FIREBASE_DATABASE_EMULATOR_HOST) ||
  !local(process.env.FIREBASE_STORAGE_EMULATOR_HOST)) {
  throw new Error('Use only the isolated demo-drivx-service Firestore, RTDB and Storage emulators.');
}
const require = createRequire(import.meta.url);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const app = initializeApp({ projectId: 'demo-drivx-service',
  databaseURL: 'https://demo-drivx-service-default-rtdb.firebaseio.com',
  storageBucket: 'demo-drivx-service.appspot.com' });
const { db, rtdb } = require('../functions/lib/lib/admin.js');
const business = require('../functions/lib/functions/businessAccounts.js');
const backup = require('../functions/lib/functions/backupDispatch.js');
const condition = require('../functions/lib/functions/tripCondition.js');
const stops = require('../functions/lib/functions/tripStops.js');
const insights = require('../functions/lib/functions/serviceInsights.js');
const metrics = require('../functions/lib/lib/serviceMetrics.js');
const caller = (uid, role, extra = {}) => ({ uid, claims: { role, roles: [role], admin: false, ops: false, ...extra } });
const admin = caller('staff-test', 'customer', { admin: true });
const customer = caller('customer-test', 'customer');
const driver = caller('driver-test', 'driver', { driverVerified: true });
const other = caller('other-test', 'customer');
const now = Date.now();
try {
  await assert.rejects(() => business.listBusinessAccountsForCaller(customer));
  const { id: accountId } = await business.manageBusinessAccountForCaller(admin, {
    name: 'Example Business', gstin: '06AANCD3283E1ZN', active: true,
    maxBookingPaise: 100000, monthlyLimitPaise: 200000,
  });
  await db().doc('businessMemberships/' + customer.uid).set({ accountId });
  assert.equal((await business.getMyBusinessAccountForCaller(customer)).account.id, accountId);
  await assert.rejects(() => db().runTransaction((tx) => business.readBusinessReservation(tx, other.uid, accountId, 1000, now)));
  await assert.rejects(() => db().runTransaction((tx) => business.readBusinessReservation(tx, customer.uid, accountId, 100001, now)));
  await db().runTransaction(async (tx) => business.reserveBusiness(tx, await business.readBusinessReservation(tx, customer.uid, accountId, 90000, now)));
  await assert.rejects(() => db().runTransaction((tx) => business.readBusinessReservation(tx, customer.uid, accountId, 100001, now)));
  const month = business.businessMonth(now);
  await db().doc('bookings/business-booking').set({ businessAccountId: accountId, status: 'completed',
    createdAtMs: now, completedAtMs: now, finalFare: { subtotalPaise: 80000, taxPaise: 4000, totalPaise: 84000 } });
  const statement = await business.getBusinessStatementForCaller(admin, { accountId, month });
  assert.equal(statement.items.length, 1);
  assert.equal(statement.items[0].taxPaise, 4000);
  await assert.rejects(() => business.getBusinessStatementForCaller(customer, { accountId, month }));
  await db().runTransaction(async (tx) => {
    const settlement = await business.readBusinessSettlement(tx, { businessReservation: {
      accountId, month, estimatePaise: 90000, state: 'reserved',
    } }, 84000);
    settlement.apply();
  });
  assert.equal((await db().doc('businessUsage/' + accountId + '_' + month).get()).get('usedPaise'), 84000);

  const bookingId = 'condition-booking';
  await db().doc('bookings/' + bookingId).set({ customerUid: customer.uid, assignedDriverUid: driver.uid,
    status: 'driver_arrived', conditionReportOptIn: true, startOdometerKm: 1200 });
  const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]).toString('base64');
  await assert.rejects(() => condition.submitTripConditionForCaller(other, { bookingId, phase: 'pickup', imageBase64: photo }));
  await condition.submitTripConditionForCaller(driver, { bookingId, phase: 'pickup', imageBase64: photo, note: 'Checked' });
  await assert.rejects(() => condition.submitTripConditionForCaller(driver, { bookingId, phase: 'pickup', imageBase64: photo }));
  await assert.rejects(() => condition.getTripConditionForCaller(other, { bookingId }));
  assert.equal((await condition.getTripConditionForCaller(customer, { bookingId })).entries[0].odometerKm, 1200);
  assert.match((await condition.getTripConditionPhotoForCaller(admin, { bookingId, phase: 'pickup' })).dataUrl, /^data:image\/jpeg;base64,/);
  await db().doc('bookings/' + bookingId).update({ status: 'in_progress' });
  await condition.submitTripConditionForCaller(driver, { bookingId, phase: 'dropoff', imageBase64: photo });
  assert.equal((await condition.getTripConditionForCaller(customer, { bookingId })).entries.length, 2);
  await condition.deleteTripCondition(bookingId);
  assert.equal((await condition.getTripConditionForCaller(customer, { bookingId })).entries.length, 0);

  const stopsId = 'stops-booking';
  await db().doc('bookings/' + stopsId).set({ assignedDriverUid: driver.uid, status: 'in_progress',
    stops: [{ label: 'First' }, { label: 'Second' }] });
  await assert.rejects(() => stops.markTripStopReachedForCaller(customer, { bookingId: stopsId, index: 0 }));
  await assert.rejects(() => stops.markTripStopReachedForCaller(caller('wrong-driver', 'driver', { driverVerified: true }), { bookingId: stopsId, index: 0 }));
  await assert.rejects(() => stops.markTripStopReachedForCaller(driver, { bookingId: stopsId, index: 1 }));
  assert.equal((await stops.markTripStopReachedForCaller(driver, { bookingId: stopsId, index: 0 })).count, 1);
  assert.equal((await stops.markTripStopReachedForCaller(driver, { bookingId: stopsId, index: 0 })).count, 1);
  assert.equal((await stops.markTripStopReachedForCaller(driver, { bookingId: stopsId, index: 1 })).count, 2);
  assert.equal((await db().doc('bookings/' + stopsId).get()).get('stopReachedAtMs').length, 2);

  await assert.rejects(() => backup.getBackupDispatchForCaller(customer));
  await backup.saveBackupPolicyForCaller(admin, { enabled: false, graceMinutes: 20 });
  assert.equal((await backup.getBackupDispatchForCaller(admin)).policy.enabled, false);
  const backupId = 'backup-booking';
  await db().doc('bookings/' + backupId).set({ customerUid: customer.uid, assignedDriverUid: driver.uid,
    status: 'assigned', reference: 'DRX-TEST', stateVersion: 1 });
  await db().doc('driverProfiles/' + driver.uid).set({ availabilityState: 'on_assignment' });
  await assert.rejects(() => backup.releaseTripForBackupForCaller(caller('wrong-driver', 'driver', { driverVerified: true }), { bookingId: backupId, reason: 'Test release' }));
  await backup.releaseTripForBackupForCaller(driver, { bookingId: backupId, reason: 'Test release' });
  const released = await db().doc('bookings/' + backupId).get();
  assert.equal(released.get('status'), 'searching_driver');
  assert.equal(released.get('assignedDriverUid'), null);
  assert.equal(released.get('backupDispatchLocked'), false);

  const sample = [{ status: 'completed', assignedDriverUid: driver.uid, driver: { fullName: 'Test' },
    scheduledForMs: now, arrivalConfirmedAtMs: now, customerRating: 5,
    createdAtMs: now - 7 * 86400000, pickup: { location: { lat: 28.61, lng: 77.21 } } }];
  assert.equal(metrics.qualityMetrics(sample).drivers[0].onTime, 1);
  assert.equal(metrics.demandForecast([{ ...sample[0], scheduledForMs: null }], now).cells.length, 1);
  await assert.rejects(() => insights.getServiceQualityForCaller(customer));
  const quality = await insights.getServiceQualityForCaller(admin);
  assert.ok(quality.sampleSize > 0);
  await insights.saveFareReviewForCaller(admin, { bookingId: 'business-booking', status: 'open', note: 'Review sample fare' });
  assert.equal((await insights.inspectFareForCaller(admin, { reference: 'business-booking' })).review.status, 'open');
  await assert.rejects(() => insights.saveFareReviewForCaller(customer, { bookingId: 'business-booking', status: 'open', note: 'Review sample fare' }));
  console.log('Business limits, statement, condition privacy, ordered stops, backup dispatch and fare reviews passed.');
} finally {
  rtdb().goOffline();
  await db().terminate();
  await deleteApp(app);
}
