import { Timestamp, type Transaction, type DocumentReference } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { authAdmin, db, epochMs, serverTimestamp, writeAuditLog } from '../lib/admin';
import { CALLABLE_OPTIONS } from '../lib/config';
import { requireAdmin, requireAdminCaller, requireCustomer, requireCustomerCaller, type Caller } from '../lib/guards';

const id = z.string().trim().regex(/^[A-Za-z0-9_-]{1,128}$/);
const gstin = z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/);
const accountInput = z.object({
  id: id.optional(), name: z.string().trim().min(2).max(120), gstin,
  active: z.boolean(), maxBookingPaise: z.number().int().min(100).max(100_000_000),
  monthlyLimitPaise: z.number().int().min(100).max(1_000_000_000),
});
const membershipInput = z.object({ accountId: id, phone: z.string().regex(/^\+91[6-9]\d{9}$/), add: z.boolean() });
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new HttpsError('invalid-argument', result.error.issues[0]?.message ?? 'Invalid request.');
  return result.data;
}
export function businessMonth(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(new Date(ms));
  return String(parts.find((p) => p.type === 'year')?.value) + String(parts.find((p) => p.type === 'month')?.value);
}
function accountView(accountId: string, data: Record<string, unknown>) {
  return { id: accountId, name: String(data.name ?? ''), gstin: String(data.gstin ?? ''), active: data.active === true,
    maxBookingPaise: Number(data.maxBookingPaise ?? 0), monthlyLimitPaise: Number(data.monthlyLimitPaise ?? 0) };
}
export async function manageBusinessAccountForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const input = parse(accountInput, raw);
  const ref = input.id ? db().doc('businessAccounts/' + input.id) : db().collection('businessAccounts').doc();
  const before = await ref.get();
  if (input.id && !before.exists) throw new HttpsError('not-found', 'Business account not found.');
  const { id: _, ...fields } = input;
  await ref.set({ ...fields, updatedAtMs: serverTimestamp(), ...(!before.exists ? { createdAtMs: serverTimestamp() } : {}) }, { merge: true });
  await writeAuditLog({ actorUid: caller.uid, actorRole: 'admin', action: 'business_account_updated', targetType: 'business', targetId: ref.id });
  return { id: ref.id };
}
export async function manageBusinessMemberForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const input = parse(membershipInput, raw);
  let uid: string;
  try { uid = (await authAdmin().getUserByPhoneNumber(input.phone)).uid; }
  catch { throw new HttpsError('not-found', 'No DrivX account exists for this phone number.'); }
  const accountRef = db().doc('businessAccounts/' + input.accountId);
  const membershipRef = db().doc('businessMemberships/' + uid);
  await db().runTransaction(async (tx) => {
    const [account, customer, current] = await Promise.all([
      tx.get(accountRef), tx.get(db().doc('customerProfiles/' + uid)), tx.get(membershipRef),
    ]);
    if (!account.exists || !customer.exists) throw new HttpsError('not-found', 'Business or customer profile not found.');
    if (input.add && current.exists && current.get('accountId') !== input.accountId) {
      throw new HttpsError('failed-precondition', 'This customer already belongs to another business.');
    }
    if (!input.add && current.get('accountId') !== input.accountId) throw new HttpsError('failed-precondition', 'Customer is not a member of this business.');
    if (input.add) tx.set(membershipRef, { accountId: input.accountId, uid, updatedAtMs: serverTimestamp() });
    else tx.delete(membershipRef);
    const memberRef = accountRef.collection('members').doc(uid);
    if (input.add) tx.set(memberRef, { uid, phone: input.phone, updatedAtMs: serverTimestamp() });
    else tx.delete(memberRef);
  });
  await writeAuditLog({ actorUid: caller.uid, actorRole: 'admin', action: input.add ? 'business_member_added' : 'business_member_removed', targetType: 'business', targetId: input.accountId });
  return { ok: true };
}
export async function listBusinessAccountsForCaller(caller: Caller) {
  requireAdminCaller(caller);
  const snapshot = await db().collection('businessAccounts').limit(100).get();
  return { accounts: await Promise.all(snapshot.docs.map(async (d) => ({
    ...accountView(d.id, d.data()),
    members: (await d.ref.collection('members').limit(100).get()).docs.map((m) => ({ uid: m.id, phone: String(m.get('phone') ?? '') })),
  }))) };
}
export async function getMyBusinessAccountForCaller(caller: Caller) {
  requireCustomerCaller(caller);
  const member = await db().doc('businessMemberships/' + caller.uid).get();
  const accountId = member.get('accountId');
  if (typeof accountId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) return { account: null };
  const account = await db().doc('businessAccounts/' + accountId).get();
  return { account: account.exists && account.get('active') === true ? accountView(account.id, account.data() ?? {}) : null };
}

type Reservation = { accountId: string; month: string; estimatePaise: number; state: 'reserved' | 'settled' };
type UsagePlan = { ref: DocumentReference; used: number; reservation: Reservation; taxDetails: { businessName: string; gstin: string } };
/** Read before any transaction writes. Limits apply to estimated fares in the booking month. */
export async function readBusinessReservation(tx: Transaction, uid: string, accountId: string, estimate: number, now: number): Promise<UsagePlan> {
  const member = await tx.get(db().doc('businessMemberships/' + uid));
  if (!member.exists || member.get('accountId') !== accountId) throw new HttpsError('permission-denied', 'You are not a member of that business.');
  const month = businessMonth(now);
  const ref = db().doc('businessUsage/' + accountId + '_' + month);
  const [account, usage] = await Promise.all([tx.get(db().doc('businessAccounts/' + accountId)), tx.get(ref)]);
  const data = account.data() ?? {};
  const used = Number(usage.get('usedPaise') ?? 0);
  if (!account.exists || data.active !== true) throw new HttpsError('failed-precondition', 'This business account is inactive.');
  if (estimate > Number(data.maxBookingPaise) || used + estimate > Number(data.monthlyLimitPaise)) {
    throw new HttpsError('failed-precondition', 'The estimated fare exceeds the business spending limit. Choose personal booking or contact your administrator.');
  }
  return { ref, used, reservation: { accountId, month, estimatePaise: estimate, state: 'reserved' },
    taxDetails: { businessName: String(data.name), gstin: String(data.gstin) } };
}
export function reserveBusiness(tx: Transaction, plan: UsagePlan) {
  tx.set(plan.ref, { usedPaise: plan.used + plan.reservation.estimatePaise, updatedAtMs: serverTimestamp() }, { merge: true });
}
/** Adjust the reserved estimate to the final fare, or release it on cancellation. */
export async function readBusinessSettlement(tx: Transaction, booking: Record<string, unknown>, finalPaise: number) {
  const reservation = booking.businessReservation as Reservation | undefined;
  if (!reservation || reservation.state !== 'reserved' || !/^[A-Za-z0-9_-]{1,128}$/.test(reservation.accountId) || !/^\d{6}$/.test(reservation.month)) return null;
  const ref = db().doc('businessUsage/' + reservation.accountId + '_' + reservation.month);
  const usage = await tx.get(ref);
  const used = Number(usage.get('usedPaise') ?? 0);
  return { reservation: { ...reservation, state: 'settled' as const }, apply: () => {
    tx.set(ref, { usedPaise: Math.max(0, used - reservation.estimatePaise + finalPaise), updatedAtMs: serverTimestamp() }, { merge: true });
  } };
}

export async function getBusinessStatementForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const input = parse(z.object({ accountId: id, month: z.string().regex(/^20\d{2}(0[1-9]|1[0-2])$/) }), raw);
  const account = await db().doc('businessAccounts/' + input.accountId).get();
  if (!account.exists) throw new HttpsError('not-found', 'Business account not found.');
  const year = Number(input.month.slice(0, 4));
  const month = Number(input.month.slice(4, 6));
  const start = Date.UTC(year, month - 1, 1) - 330 * 60_000;
  const end = Date.UTC(year, month, 1) - 330 * 60_000;
  const base = db().collection('bookings').where('businessAccountId', '==', input.accountId).where('status', '==', 'completed');
  // Older records may use Firestore timestamps while newer trip completions use milliseconds.
  const [numeric, timestamps] = await Promise.all([
    base.where('completedAtMs', '>=', start).where('completedAtMs', '<', end).limit(1001).get(),
    base.where('completedAtMs', '>=', Timestamp.fromMillis(start)).where('completedAtMs', '<', Timestamp.fromMillis(end)).limit(1001).get(),
  ]);
  const rows = [...numeric.docs, ...timestamps.docs].sort((a, b) => (epochMs(b.get('completedAtMs')) ?? 0) - (epochMs(a.get('completedAtMs')) ?? 0));
  const items = rows.slice(0, 1000).map((d) => ({
    bookingId: d.id, reference: String(d.get('reference') ?? d.id), completedAtMs: epochMs(d.get('completedAtMs')),
    subtotalPaise: Number(d.get('finalFare.subtotalPaise') ?? 0), taxPaise: Number(d.get('finalFare.taxPaise') ?? 0),
    totalPaise: Number(d.get('finalFare.totalPaise') ?? 0),
  }));
  return { account: accountView(account.id, account.data() ?? {}), month: input.month, limited: rows.length > 1000, items };
}

export const manageBusinessAccount = onCall(CALLABLE_OPTIONS, (r) => manageBusinessAccountForCaller(requireAdmin(r), r.data));
export const manageBusinessMember = onCall(CALLABLE_OPTIONS, (r) => manageBusinessMemberForCaller(requireAdmin(r), r.data));
export const listBusinessAccounts = onCall(CALLABLE_OPTIONS, (r) => listBusinessAccountsForCaller(requireAdmin(r)));
export const getMyBusinessAccount = onCall(CALLABLE_OPTIONS, (r) => getMyBusinessAccountForCaller(requireCustomer(r)));
export const getBusinessStatement = onCall(CALLABLE_OPTIONS, (r) => getBusinessStatementForCaller(requireAdmin(r), r.data));
