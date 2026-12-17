/**
 * Verify onboarding repricing against a local Firestore emulator.
 * Build functions first, then run with:
 * firebase emulators:exec --project demo-drivx-fee-test --only firestore "npm run verify:onboarding-fee"
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
  throw new Error('A localhost Firestore emulator is required.');
}
if (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== 'demo-drivx-fee-test') {
  throw new Error('Use the isolated demo-drivx-fee-test project.');
}
process.env.GCLOUD_PROJECT = 'demo-drivx-fee-test';
process.env.CASHFREE_APP_ID = 'test';
process.env.CASHFREE_SECRET_KEY = 'test';
process.env.CASHFREE_ENV = 'sandbox';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
require('firebase-admin/app').initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const { db } = require(path.join(root, 'functions/lib/lib/admin.js'));
const { ensureOnboardingDue } = require(path.join(root, 'functions/lib/lib/dues.js'));
const { prepareOnboardingFeeForReset } = require(path.join(root, 'functions/lib/lib/onboardingFeeReset.js'));
const { createPaymentOrder } = require(path.join(root, 'functions/lib/functions/payments.js'));
const { driverDuePath } = require('@drivx/domain');

const orders = new Map();
let terminationRequests = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(url);
  if (parsed.hostname !== 'sandbox.cashfree.com') throw new Error('Unexpected network request');
  const parts = parsed.pathname.split('/');
  if (options.method === 'POST' && parsed.pathname === '/pg/orders') {
    const body = JSON.parse(options.body);
    orders.set(body.order_id, { status: 'ACTIVE', amount: body.order_amount });
    return Response.json({ order_id: body.order_id, order_status: 'ACTIVE', order_amount: body.order_amount, payment_session_id: 'test-session' });
  }
  const id = parts[3];
  const order = orders.get(id);
  if (!order) return new Response('{}', { status: 404 });
  if (options.method === 'PATCH') {
    terminationRequests++;
    assert.equal(JSON.parse(options.body).order_status, 'TERMINATE');
    order.status = order.next ?? 'TERMINATED';
  }
  if (parts[4] === 'payments') {
    return Response.json([{ payment_id: 'test-payment', payment_status: 'SUCCESS', payment_method: 'UPI', payment_amount: 525 }]);
  }
  return Response.json({ order_id: id, order_status: order.status, order_amount: order.amount ?? 525, payment_session_id: 'test-session' });
};

try {
  await db().doc('appConfig/onboardingFee').set({ basePaise: 80000, gstRate: 0.18 });
  const seed = async (uid, extra = {}) => {
    const ref = db().doc(driverDuePath(uid, 'onboarding_fee'));
    await ref.set({ driverUid: uid, status: 'unpaid', kind: 'onboarding_fee', basePaise: 50000, gstRate: 0.05, gstPaise: 2500, totalPaise: 52500, ...extra });
    return ref;
  };
  let ref = await seed('no-order');
  await prepareOnboardingFeeForReset('no-order');
  assert.equal((await ref.get()).get('totalPaise'), 94400);

  ref = await seed('active', { providerOrderId: 'active-order', providerOrderStatus: 'ACTIVE' });
  orders.set('active-order', { status: 'ACTIVE' });
  await prepareOnboardingFeeForReset('active');
  const updated = (await ref.get()).data();
  assert.equal(updated.totalPaise, 94400);
  assert.equal(updated.providerOrderId, undefined);
  assert.equal(terminationRequests, 1);
  assert.equal((await db().doc('driverPaymentOrderHistory/active-order').get()).get('finalStatus'), 'TERMINATED');

  ref = await seed('pending', { providerOrderId: 'pending-order', providerOrderStatus: 'ACTIVE' });
  orders.set('pending-order', { status: 'ACTIVE', next: 'TERMINATION_REQUESTED' });
  await assert.rejects(() => prepareOnboardingFeeForReset('pending'));
  assert.equal((await ref.get()).get('totalPaise'), 52500);

  ref = await seed('paid', { providerOrderId: 'paid-order', providerOrderStatus: 'ACTIVE' });
  orders.set('paid-order', { status: 'PAID' });
  await prepareOnboardingFeeForReset('paid');
  assert.equal((await ref.get()).get('status'), 'paid');
  assert.equal((await ref.get()).get('totalPaise'), 52500);

  ref = await seed('paid-no-order', { status: 'paid' });
  await ensureOnboardingDue('paid-no-order');
  assert.equal((await ref.get()).get('totalPaise'), 52500);

  ref = await seed('fresh', { providerOrderId: 'fresh-order', providerOrderStatus: 'CREATING', orderPlacedAtMs: Date.now() });
  await assert.rejects(() => prepareOnboardingFeeForReset('fresh'));
  assert.equal((await ref.get()).get('totalPaise'), 52500);

  ref = await seed('stale', { providerOrderId: 'stale-order', providerOrderStatus: 'CREATING', orderPlacedAtMs: Date.now() - 600000 });
  await prepareOnboardingFeeForReset('stale');
  assert.equal((await ref.get()).get('totalPaise'), 94400);

  ref = await seed('mismatch', { providerOrderId: 'mismatch-order', providerOrderStatus: 'ACTIVE' });
  orders.set('mismatch-order', { status: 'ACTIVE', amount: 999 });
  await assert.rejects(() => prepareOnboardingFeeForReset('mismatch'));
  assert.equal((await ref.get()).get('totalPaise'), 52500);

  const checkoutRef = await seed('checkout');
  await db().doc('driverProfiles/checkout').set({ phoneE164: '+919999999999', fullName: 'Test Driver' });
  const request = { data: { dueId: 'onboarding_fee' }, auth: { uid: 'checkout', token: { role: 'driver', roles: ['driver'] } } };
  const first = await createPaymentOrder.run(request);
  assert.equal(first.amountPaise, 94400);
  assert.equal((await checkoutRef.get()).get('providerOrderId'), first.orderId);
  const retry = await createPaymentOrder.run(request);
  assert.equal(retry.orderId, first.orderId);
  await db().doc('appConfig/onboardingFee').set({ basePaise: 90000, gstRate: 0.18 });
  await prepareOnboardingFeeForReset('checkout');
  const next = await createPaymentOrder.run(request);
  assert.notEqual(next.orderId, first.orderId);
  assert.equal(next.amountPaise, 106200);
  console.log('Onboarding fee reset checks passed.');
} finally {
  globalThis.fetch = originalFetch;
}
