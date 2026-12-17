import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const local = (value) => /^(127\.0\.0\.1|localhost):\d+$/.test(value ?? '');
if (process.env.GCLOUD_PROJECT !== 'demo-drivx-operations' || !local(process.env.FIRESTORE_EMULATOR_HOST)) {
  throw new Error('Use the demo-drivx-operations Firestore emulator only.');
}
const require = createRequire(import.meta.url);
const { initializeApp, deleteApp } = require('firebase-admin/app');
const app = initializeApp({ projectId: 'demo-drivx-operations' });
const { db } = require('../functions/lib/lib/admin.js');
const rules = require('../functions/lib/lib/operationsSignals.js');
const signals = require('../functions/lib/functions/operationsSignals.js');
const staff = { uid: 'staff-test', claims: { admin: true, ops: false } };
const customer = { uid: 'customer-test', claims: { admin: false, ops: false } };
try {
  assert.equal(rules.feedbackCategory('driver was unsafe', 1), 'safety');
  assert.equal(rules.feedbackCategory('fare charge wrong', 2), 'fare_payment');
  assert.equal(rules.feedbackCategory('driver was late', 2), 'pickup_delay');
  assert.equal(rules.feedbackCategory('driver was rude', 2), 'driver_conduct');
  assert.equal(rules.pickupDelayMinutes(1_000_000, 1_000_000, 20, 1_000_000), 20);
  assert.equal(rules.pickupDelayMinutes(null, null, null, 1_000_000), null);
  assert.equal(rules.pickupDelayMinutes(1_000_000, 0, 90, 1_000_000), 0);
  const hints = rules.fareReviewHints({ actualDistanceMeters: 30000, estimatedDistanceMeters: 10000,
    actualDurationSeconds: 600, finalFare: { totalPaise: 60000 }, estimate: { totalPaise: 30000 } },
    { accuracyMeters: 150 });
  assert.equal(hints.length, 4);
  await assert.rejects(() => signals.listOperationsSignalsForCaller(customer));
  await signals.inspectFeedback('rating-test', { bookingId: 'booking-test', bookingReference: 'DRX-TEST', score: 1, comment: 'unsafe' });
  await db().doc('ratings/rating-test').set({ score: 1, comment: 'unsafe' });
  const rows = (await signals.listOperationsSignalsForCaller(staff)).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].category, 'safety');
  assert.equal(rows[0].priority, 'urgent');
  assert.equal((await signals.getSignalFeedbackForCaller(staff, { id: rows[0].id })).comment, 'unsafe');
  await assert.rejects(() => signals.getSignalFeedbackForCaller(customer, { id: rows[0].id }));
  await assert.rejects(() => signals.reviewOperationsSignalForCaller(customer, { id: rows[0].id, note: 'Reviewed by staff' }));
  await signals.reviewOperationsSignalForCaller(staff, { id: rows[0].id, note: 'Reviewed by staff' });
  await signals.inspectFeedback('rating-test', { bookingId: 'booking-test', score: 1, comment: 'unsafe' });
  assert.equal((await signals.listOperationsSignalsForCaller(staff)).rows[0].status, 'reviewed');
  const now = Date.now();
  assert.equal(await signals.inspectPickupDelay('no-delay', { status: 'driver_en_route', scheduledForMs: now + 600000 }, now), false);
  assert.equal(await signals.inspectPickupDelay('delay-test', { status: 'driver_en_route', scheduledForMs: now - 1200000 }, now), true);
  assert.equal(await signals.inspectPickupDelay('delay-test', { status: 'driver_en_route', scheduledForMs: now - 1200000 }, now), true);
  assert.equal((await signals.listOperationsSignalsForCaller(staff)).rows.length, 2);
  console.log('Operations signals: classification, thresholds, permissions, deduplication and review passed.');
} finally { await deleteApp(app); }
