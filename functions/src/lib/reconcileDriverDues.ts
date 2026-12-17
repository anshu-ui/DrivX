import { db, serverTimestamp } from './admin';
import { cashfreeCredentials, dueMethodFor, fetchCashfreeOrder, fetchCashfreeOrderPayments } from './cashfree';
import { failedPrecondition } from './errors';

/** Verify outstanding gateway orders before removing or restarting an account. */
export async function reconcileDriverDues(uid: string, onlyDueId?: string): Promise<void> {
  const unsettledOrders = await db().collection(`driverProfiles/${uid}/dues`).where('status', '==', 'unpaid').get();
  for (const row of unsettledOrders.docs) {
    if (onlyDueId && row.id !== onlyDueId) continue;
    const orderId = row.get('providerOrderId');
    if (typeof orderId !== 'string' || !orderId) continue;
    const credentials = cashfreeCredentials();
    if (!credentials) throw failedPrecondition('Payment reconciliation is not configured.');
    let order: Awaited<ReturnType<typeof fetchCashfreeOrder>>;
    try { order = await fetchCashfreeOrder(credentials, orderId); }
    catch { throw failedPrecondition('Payment status could not be verified.'); }
    if (!order || order.amountPaise !== Number(row.get('totalPaise'))) {
      throw failedPrecondition('Payment amount or order could not be verified.');
    }
    if (!['PAID', 'EXPIRED', 'TERMINATED'].includes(order.orderStatus)) {
      throw failedPrecondition('A driver payment is still pending reconciliation.');
    }
    let payment: Awaited<ReturnType<typeof fetchCashfreeOrderPayments>>[number] | undefined;
    if (order.orderStatus === 'PAID') {
      try {
        payment = (await fetchCashfreeOrderPayments(credentials, orderId)).find((item) => item.status.toUpperCase() === 'SUCCESS');
      } catch {
        // The verified order and amount remain authoritative if instrument details are unavailable.
      }
    }
    await db().runTransaction(async (tx) => {
      const latest = await tx.get(row.ref);
      if (!latest.exists || latest.get('status') === 'paid') return;
      if (latest.get('providerOrderId') !== orderId || Number(latest.get('totalPaise')) !== order!.amountPaise) {
        throw failedPrecondition('Payment order changed during reconciliation.');
      }
      tx.update(row.ref, order!.orderStatus === 'PAID' ? {
        status: 'paid', providerOrderStatus: 'PAID', providerPaymentId: payment?.paymentId ?? null,
        method: dueMethodFor(payment?.instrument ?? ''), reference: `cashfree:${payment?.paymentId ?? orderId}`,
        settledBy: 'cashfree', recordedByUid: null, recordedAtMs: serverTimestamp(), updatedAtMs: serverTimestamp(),
      } : { providerOrderStatus: order!.orderStatus, updatedAtMs: serverTimestamp() });
    });
  }
}
