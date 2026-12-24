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
const { prepareOnboardingFeeForReset, clearUnpaidOnboardingFeeForReset } = require(path.join(root, 'functions/lib/lib/onboardingFeeReset.js'));
const { searchAdminDriversForCaller } = require(path.join(root, 'functions/lib/functions/adminDriverSearch.js'));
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

  const cleared = await seed('reset-unpaid');
  assert.equal(await clearUnpaidOnboardingFeeForReset('reset-unpaid', 'admin-test', 'Test reset reason'), 'unpaid_cleared');
  assert.equal((await cleared.get()).exists, false);
  await ensureOnboardingDue('reset-unpaid');
  assert.equal((await cleared.get()).get('totalPaise'), 106200);
  assert.equal(await clearUnpaidOnboardingFeeForReset('missing-fee', 'admin-test', 'Test reset reason'), 'no_fee');
  assert.equal((await db().doc(driverDuePath('missing-fee', 'onboarding_fee')).get()).exists, false);

  const activeReset = await seed('reset-active', { providerOrderId: 'reset-active-order', providerOrderStatus: 'ACTIVE' });
  orders.set('reset-active-order', { status: 'ACTIVE' });
  assert.equal(await clearUnpaidOnboardingFeeForReset('reset-active', 'admin-test', 'Test reset reason'), 'unpaid_cleared');
  assert.equal((await activeReset.get()).exists, false);
  assert.equal((await db().doc('driverPaymentOrderHistory/reset-active-order').get()).get('finalStatus'), 'TERMINATED');

  const paidReset = await seed('reset-paid', { providerOrderId: 'reset-paid-order', providerOrderStatus: 'ACTIVE' });
  orders.set('reset-paid-order', { status: 'PAID' });
  assert.equal(await clearUnpaidOnboardingFeeForReset('reset-paid', 'admin-test', 'Test reset reason'), 'paid_preserved');
  assert.equal((await paidReset.get()).get('status'), 'paid');
  const pendingReset = await seed('reset-pending', { providerOrderId: 'reset-pending-order', providerOrderStatus: 'ACTIVE' });
  orders.set('reset-pending-order', { status: 'ACTIVE', next: 'TERMINATION_REQUESTED' });
  await assert.rejects(() => clearUnpaidOnboardingFeeForReset('reset-pending', 'admin-test', 'Test reset reason'));
  assert.equal((await pendingReset.get()).get('providerOrderId'), 'reset-pending-order');

  await db().doc('driverProfiles/search-target').set({ fullName: 'Search Test Driver', phoneE164: '+919876543210', driverId: 'DX-SEARCH' });
  const admin = { uid: 'admin-test', claims: { admin: true } };
  const byPhone = await searchAdminDriversForCaller(admin, { query: '98765 43210' });
  assert.equal(byPhone.items[0].uid, 'search-target');
  const byName = await searchAdminDriversForCaller(admin, { query: 'search test driver' });
  assert.equal(byName.items[0].uid, 'search-target');
  const byId = await searchAdminDriversForCaller(admin, { query: 'dx-search' });
  assert.equal(byId.items[0].uid, 'search-target');
  await assert.rejects(() => searchAdminDriversForCaller({ uid: 'driver', claims: { admin: false } }, { query: 'Search' }));
  const batch = db().batch();
  for (let i = 0; i < 205; i++) {
    batch.set(db().doc(`driverProfiles/paged-${String(i).padStart(3, '0')}`), {
      fullName: i >= 150 ? 'Pagination Test' : 'Other Driver',
    });
  }
  await batch.commit();
  const firstPage = await searchAdminDriversForCaller(admin, { query: 'pagination test' });
  assert.equal(firstPage.items.length, 50);
  assert.ok(firstPage.nextCursor);
  const lastPage = await searchAdminDriversForCaller(admin, { query: 'pagination test', cursor: firstPage.nextCursor });
  assert.equal(lastPage.items.length, 5);
  assert.equal(lastPage.nextCursor, null);
  assert.equal(new Set([...firstPage.items, ...lastPage.items].map((row) => row.uid)).size, 55);
  console.log('Onboarding fee reset checks passed.');
} finally {
  globalThis.fetch = originalFetch;
}
