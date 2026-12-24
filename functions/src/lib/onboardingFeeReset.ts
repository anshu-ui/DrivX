import { COLLECTIONS, ONBOARDING_FEE, driverDuePath } from '@drivx/domain';
import { db, deleteField, serverTimestamp } from './admin';
import { cashfreeCredentials, fetchCashfreeOrder, terminateCashfreeOrder } from './cashfree';
import { ensureOnboardingDue, onboardingFeeAmounts } from './dues';
import { failedPrecondition } from './errors';
import { reconcileDriverDues } from './reconcileDriverDues';

const CREATION_GRACE_MS = 5 * 60_000;

/**
 * Release a gateway order only after Cashfree confirms it cannot be paid.
 * Keep a private history entry so a delayed webhook can be investigated.
 */
export async function releaseOnboardingOrder(uid: string, orderId: string, finalStatus: string) {
  if (!['EXPIRED', 'TERMINATED', 'NOT_CREATED'].includes(finalStatus)) {
    throw failedPrecondition('The onboarding payment is still pending. Try again after it is resolved.');
  }
  const dueRef = db().doc(driverDuePath(uid, ONBOARDING_FEE.dueId));
  const configRef = db().doc(`${COLLECTIONS.appConfig}/onboardingFee`);
  return db().runTransaction(async (tx) => {
    const [due, config] = await Promise.all([tx.get(dueRef), tx.get(configRef)]);
    if (!due.exists || due.get('status') !== 'unpaid' || due.get('providerOrderId') !== orderId) {
      throw failedPrecondition('The onboarding payment changed. Refresh and try again.');
    }
    const row = due.data() ?? {};
    if (finalStatus === 'NOT_CREATED' &&
      (row.providerOrderStatus !== 'CREATING' || Date.now() - Number(row.orderPlacedAtMs ?? 0) < CREATION_GRACE_MS)) {
      throw failedPrecondition('The onboarding payment is still being prepared. Try again shortly.');
    }
    tx.set(db().doc(`driverPaymentOrderHistory/${orderId}`), {
      driverUid: uid, dueId: ONBOARDING_FEE.dueId, orderId, finalStatus,
      amountPaise: row.totalPaise, releasedAtMs: serverTimestamp(),
    });
    tx.update(dueRef, {
      ...onboardingFeeAmounts(config.data() ?? {}),
      provider: deleteField(), providerOrderId: deleteField(), providerCfOrderId: deleteField(),
      providerOrderStatus: deleteField(), providerAmountPaise: deleteField(),
      paymentSessionId: deleteField(), orderPlacedAtMs: deleteField(), updatedAtMs: serverTimestamp(),
    });
  });
}

/** Reset can cancel an unpaid checkout, but never changes a confirmed payment. */
export async function prepareOnboardingFeeForReset(uid: string) {
  const dueRef = db().doc(driverDuePath(uid, ONBOARDING_FEE.dueId));
  const due = await dueRef.get();
  const row = due.data() ?? {};
  const orderId = typeof row.providerOrderId === 'string' ? row.providerOrderId : '';
  if (!due.exists) return;
  if (row.status !== 'unpaid' || !orderId) {
    await ensureOnboardingDue(uid);
    return;
  }
  const credentials = cashfreeCredentials();
  if (!credentials) throw failedPrecondition('Payment reconciliation is not configured.');
  let order;
  try {
    order = await fetchCashfreeOrder(credentials, orderId);
  } catch {
    throw failedPrecondition('Cashfree payment status could not be verified. Try again.');
  }
  if (!order) {
    await releaseOnboardingOrder(uid, orderId, 'NOT_CREATED');
    return;
  }
  if (order.orderId !== orderId || order.amountPaise !== Number(row.totalPaise)) {
    throw failedPrecondition('The onboarding payment amount could not be verified.');
  }
  if (order.orderStatus === 'ACTIVE') {
    try {
      await terminateCashfreeOrder(credentials, orderId);
      order = await fetchCashfreeOrder(credentials, orderId);
    } catch {
      throw failedPrecondition('The old checkout could not be closed. Try again.');
    }
    if (!order || order.orderId !== orderId || order.amountPaise !== Number(row.totalPaise)) {
      throw failedPrecondition('The old checkout status could not be verified.');
    }
  }
  if (order.orderStatus === 'PAID') {
    await reconcileDriverDues(uid, ONBOARDING_FEE.dueId);
    return;
  }
  await releaseOnboardingOrder(uid, orderId, order.orderStatus);
}

/** Remove an unpaid onboarding charge after closing any checkout. Paid receipts stay intact. */
export async function clearUnpaidOnboardingFeeForReset(uid: string, actorUid: string, reason: string) {
  await prepareOnboardingFeeForReset(uid);
  const ref = db().doc(driverDuePath(uid, ONBOARDING_FEE.dueId));
  return db().runTransaction(async (tx) => {
    const due = await tx.get(ref);
    if (!due.exists) return 'no_fee' as const;
    if (due.get('status') === 'paid') return 'paid_preserved' as const;
    if (due.get('status') !== 'unpaid' || due.get('providerOrderId') || due.get('providerPaymentId') ||
        due.get('recordedAtMs') || due.get('reference') || due.get('method')) {
      throw failedPrecondition('The onboarding payment changed or is still pending. Refresh and try again.');
    }
    tx.create(db().collection('adminAuditLogs').doc(), {
      actorUid, actorRole: 'admin', action: 'driver_onboarding_unpaid_fee_reset', targetType: 'driver', targetId: uid,
      before: { status: 'unpaid', totalPaise: due.get('totalPaise') ?? null }, after: { status: 'removed' },
      reason, at: serverTimestamp(),
    });
    tx.delete(ref);
    return 'unpaid_cleared' as const;
  });
}
