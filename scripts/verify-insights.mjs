/**
 * Run after building functions with the local Firestore and RTDB emulators:
 * firebase emulators:exec --project demo-drivx-insights --only firestore,database "node scripts/verify-insights.mjs"
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const local = (value) => /^(127\.0\.0\.1|localhost):\d+$/.test(value ?? '');
if (!local(process.env.FIRESTORE_EMULATOR_HOST) || !local(process.env.FIREBASE_DATABASE_EMULATOR_HOST) ||
  process.env.GCLOUD_PROJECT !== 'demo-drivx-insights') {
  throw new Error('Use only the isolated demo-drivx-insights Firestore and RTDB emulators.');
}
process.env.CASHFREE_APP_ID = 'test';
process.env.CASHFREE_SECRET_KEY = 'test';
process.env.CASHFREE_ENV = 'sandbox';
const require = createRequire(import.meta.url);
const app = require('firebase-admin/app').initializeApp({
  projectId: 'demo-drivx-insights',
  databaseURL: 'https://demo-drivx-insights-default-rtdb.firebaseio.com',
});
const { db, rtdb } = require('../functions/lib/lib/admin.js');
const { Timestamp } = require('firebase-admin/firestore');
const { areaCell, insightWindow } = require('../functions/lib/lib/insightMetrics.js');
const insights = require('../functions/lib/functions/insights.js');
const caller = (uid, role, extra = {}) => ({ uid, claims: { role, roles: [role], admin: false, ops: false, ...extra } });
const customer = caller('customer-test', 'customer');
const driver = caller('driver-test', 'driver');
const admin = caller('admin-test', 'customer', { admin: true });
const ops = caller('ops-test', 'customer', { ops: true });
const now = Date.now();

assert.equal(insightWindow('today', Date.parse('2026-12-17T19:00:00Z')), Date.parse('2026-12-17T18:30:00Z'));
assert.equal(areaCell(28.61, 77.21).id, '572:1544');
assert.equal(areaCell(NaN, 77), null);
await assert.rejects(() => insights.getDemandMapForCaller(customer, { period: 'today' }));
await assert.rejects(() => insights.getPaymentRecoveryForCaller(ops));
await assert.rejects(() => insights.setEarningGoalForCaller(driver, { dailyTargetPaise: -1 }));
await insights.setEarningGoalForCaller(driver, { dailyTargetPaise: 125000 });
assert.equal((await insights.getEarningGoalForCaller(driver)).dailyTargetPaise, 125000);
assert.equal((await insights.getEarningGoalForCaller(caller('another-driver', 'driver'))).dailyTargetPaise, 0);

const sessionId = randomUUID();
const event = { sessionId, platform: 'web', serviceTypeId: 'one_way' };
await insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'opened' });
await insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'fare_shown' });
await insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'fare_shown' });
await insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'submitted' });
await insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'submit_failed', failureCode: 'unavailable' });
await assert.rejects(() => insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'confirmed', bookingId: 'bk-wrong' }));
await db().doc('bookings/bk-' + sessionId).set({ customerUid: customer.uid, createdAtMs: Timestamp.fromMillis(now),
  pickup: { location: { lat: 28.61, lng: 77.21 } }, zoneId: 'delhi', status: 'requested' });
await insights.trackBookingFunnelForCaller(customer, { ...event, stage: 'confirmed', bookingId: 'bk-' + sessionId });
const conversion = await insights.getBookingConversionForCaller(ops, { period: 'today' });
assert.deepEqual(conversion.counts, { opened: 1, fare_shown: 1, submitted: 1, confirmed: 1, submit_failed: 1 });
assert.deepEqual(conversion.failures, [{ code: 'unavailable', count: 1 }]);

await db().doc('driverProfiles/online-test').set({ availabilityState: 'online', verificationStatus: 'approved' });
await db().doc('driverProfiles/stale-test').set({ availabilityState: 'online', verificationStatus: 'approved' });
await rtdb().ref('presence/online-test').set({ state: 'online', zoneId: 'delhi', location: { lat: 28.61, lng: 77.21 }, updatedAtMs: now });
await rtdb().ref('presence/stale-test').set({ state: 'online', location: { lat: 28.61, lng: 77.21 }, updatedAtMs: now - 120000 });
const demand = await insights.getDemandMapForCaller(ops, { period: 'today' });
assert.equal(demand.cells[0].bookings, 1);
assert.equal(demand.cells[0].pending, 1);
assert.equal(demand.cells[0].online, 1);
assert.equal(demand.cells[0].gap, 0);

await db().doc('appConfig/onboardingFee').set({ basePaise: 80000, gstRate: 0.18 });
const due = db().doc('driverProfiles/online-test/dues/onboarding_fee');
await due.set({ driverUid: 'online-test', kind: 'onboarding_fee', status: 'unpaid', totalPaise: 52500, providerOrderId: 'test-order' });
await db().doc('paymentFailures/test-failure').set({ driverUid: 'online-test', dueId: 'onboarding_fee', status: 'FAILED', amountPaise: 52500, createdAtMs: now });
const recovery = await insights.getPaymentRecoveryForCaller(admin);
assert.equal(recovery.currentFeePaise, 94400);
assert.equal(recovery.dues[0].totalPaise, 52500);
assert.equal(recovery.failures.length, 1);
const originalFetch = globalThis.fetch;
let status = 'ACTIVE';
let amount = 525;
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).hostname, 'sandbox.cashfree.com');
  assert.equal(options.method, 'GET');
  if (String(url).endsWith('/payments')) return Response.json([{ cf_payment_id: 'p1', payment_status: 'SUCCESS' }]);
  return Response.json({ order_id: 'test-order', order_status: status, order_amount: amount });
};
try {
  const ref = { driverUid: 'online-test', dueId: 'onboarding_fee' };
  assert.equal((await insights.refreshPaymentRecoveryForCaller(admin, ref)).status, 'ACTIVE');
  assert.equal((await due.get()).get('status'), 'unpaid');
  amount = 999;
  await assert.rejects(() => insights.refreshPaymentRecoveryForCaller(admin, ref));
  amount = 525; status = 'PAID';
  assert.equal((await insights.refreshPaymentRecoveryForCaller(admin, ref)).status, 'PAID');
  assert.equal((await due.get()).get('status'), 'paid');
} finally { globalThis.fetch = originalFetch; }
console.log('Insight permissions, funnel, demand, goals and payment reconciliation passed.');
rtdb().goOffline();
await db().terminate();
await require('firebase-admin/app').deleteApp(app);
