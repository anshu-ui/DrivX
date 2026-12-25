import {
  COLLECTIONS,
  COMMISSION_CONFIG_DOC,
  COMMISSION_TERMS,
  DRIVER_SPEED_SAFETY_POLICY,
  ONBOARDING_FEE,
  SUBCOLLECTIONS,
  commissionDueId,
  commissionSnapshotFor,
  commissionTitleFor,
  commissionRateFrom,
  driverDuePath,
  formatINR,
  gstTypeForRoute,
  readCommissionSnapshot,
  type CommissionSnapshot,
  type DriverDueKind,
  type FareLineItem,
  type GstType,
  type MoneyPaise,
} from '@drivx/domain';
import { createHash } from 'node:crypto';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { db, epochMs, serverTimestamp } from './admin';
import { failedPrecondition } from './errors';

/**
 * Money a driver owes the platform.
 *
 * The owner's rules are two charges and one consequence: a new driver clears a
 * one-time fee before the account can take work, the platform keeps
 * its configured share of every trip fare — 13% unless the office has set
 * another — plus fixed 18% GST on that commission, and a driver with an uncleared row does
 * not receive new bookings. This file is the ledger those three claims are
 * checked against.
 *
 * Two properties matter more than anything else here:
 *
 * - A charge is *created* as unpaid and can only be moved to paid by
 *   `recordDriverDuePayment`, which requires an administrator and writes an
 *   audit entry. Nothing in the driver's own app can flip it, and no code path
 *   pretends a payment happened.
 * - The document id is derived, never generated: `onboarding_fee`, or
 *   `commission_{bookingId}`. So a driver is billed for onboarding exactly once
 *   however many uploads fire around them, and a trip is billed exactly once
 *   however many times its document is rewritten.
 */

/** One charge as the caller described it, before it becomes a document. */
export type NewDriverDue = {
  driverUid: string;
  dueId: string;
  kind: DriverDueKind;
  title: string;
  basePaise: number;
  /** The commission this row was billed at; null on a charge that has no rate. */
  rate: number | null;
  /** The fare the rate was applied to; null on a charge that has no rate. */
  commissionablePaise: number | null;
  gstRate: number;
  gstPaise: number;
  fareTaxPaise: number;
  fareTaxRate: number;
  gstType?: GstType;
  tdsBasePaise: number;
  tdsRate: number;
  tdsPaise: number;
  totalPaise: number;
  /** The trip a commission row came from; null for the one-time fee. */
  bookingId: string | null;
  /** India-local service day for commission and approved safety penalties. */
  settlementDay?: string | null;
  metadata?: Record<string, unknown>;
};

export function indiaSettlementDay(ms: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ms));
}

export function previousIndiaSettlementDay(ms: number = Date.now()): string {
  const today = indiaSettlementDay(ms);
  return indiaSettlementDay(Date.parse(`${today}T00:00:00+05:30`) - 86_400_000);
}

/** DrivX's end-of-day payment deadline is 10 PM India time. */
export function indiaSettlementCutoffReached(ms: number = Date.now()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23',
  }).format(new Date(ms)));
  return hour >= 22;
}

/** Whether an unpaid ledger row must stop a driver from accepting new work. */
export function dueBlocksNewDriverWork(due: Record<string, unknown>, nowMs: number = Date.now()): boolean {
  if (due.status !== 'unpaid' || typeof due.dailySettlementDueId === 'string') return false;
  const kind = String(due.kind ?? '');
  if (kind !== 'commission' && kind !== 'speed_penalty' && kind !== 'late_arrival_penalty' && kind !== 'daily_settlement') return true;
  const day = typeof due.settlementDay === 'string' ? due.settlementDay : null;
  // A previous service day's unpaid balance missed its 10 PM deadline, so it
  // blocks new work immediately on the next day. Today's charges accrue until
  // tonight's cutoff; future-dated rows are not due yet. Undated legacy rows
  // keep the historical cutoff behavior because their service day is unknown.
  const today = indiaSettlementDay(nowMs);
  if (day && day > today) return false;
  if (day && day < today) return true;
  return indiaSettlementCutoffReached(nowMs);
}

export function blockingDriverDues(dues: Array<Record<string, unknown>>, nowMs: number = Date.now()): Array<Record<string, unknown>> {
  return dues.filter((due) => dueBlocksNewDriverWork(due, nowMs));
}

/** Whether an unpaid ledger row belongs in this EOD aggregate, including legacy rows. */
export function dueAccruesToSettlement(due: Record<string, unknown>, settlementDay: string): boolean {
  if (due.status !== 'unpaid' || typeof due.dailySettlementDueId === 'string') return false;
  const kind = String(due.kind ?? '');
  const day = typeof due.settlementDay === 'string' ? due.settlementDay : null;
  if (day && day > settlementDay) return false;
  if (kind === 'commission' || kind === 'speed_penalty' || kind === 'late_arrival_penalty') return true;
  // An older aggregate is carried into today's bill. The current day's main
  // settlement and adjustments are already payable separately and must not nest.
  return kind === 'daily_settlement' && (!day || day < settlementDay);
}

/**
 * Creates the row unless it is already there.
 *
 * `create` rather than `set`, so two triggers racing on the same booking cannot
 * rewrite an already-paid row back to unpaid.
 */
async function createDue(due: NewDriverDue): Promise<boolean> {
  try {
    await db().doc(driverDuePath(due.driverUid, due.dueId)).create({
      id: due.dueId,
      driverUid: due.driverUid,
      kind: due.kind,
      title: due.title,
      bookingId: due.bookingId,
      ...(due.settlementDay ? { settlementDay: due.settlementDay } : {}),
      ...(due.metadata ?? {}),
      currency: 'INR',
      basePaise: due.basePaise,
      rate: due.rate,
      commissionablePaise: due.commissionablePaise,
      gstRate: due.gstRate,
      gstPaise: due.gstPaise,
      fareTaxPaise: due.fareTaxPaise,
      fareTaxRate: due.fareTaxRate,
      ...(due.gstType ? { gstType: due.gstType } : {}),
      tdsBasePaise: due.tdsBasePaise,
      tdsRate: due.tdsRate,
      tdsPaise: due.tdsPaise,
      totalPaise: due.totalPaise,
      status: 'unpaid',
      method: null,
      reference: null,
      recordedByUid: null,
      recordedAtMs: null,
      createdAtMs: serverTimestamp(),
      updatedAtMs: serverTimestamp(),
    });
  } catch (error) {
    const details = (error as { code?: number; details?: string } | undefined) ?? {};
    if (details.code === 6 || /already exists/i.test(String(details.details ?? ''))) return false;
    throw error;
  }

  console.log(
    JSON.stringify({
      level: 'info',
      fn: 'createDue',
      outcome: 'due_created',
      driverUid: due.driverUid,
      kind: due.kind,
      dueId: due.dueId,
      totalPaise: due.totalPaise,
    }),
  );
  return true;
}

/** Resolve the current Admin fee, including its tax, in whole paise. */
export function onboardingFeeAmounts(config: Record<string, unknown>) {
  const basePaise = typeof config.basePaise === 'number' && Number.isSafeInteger(config.basePaise) && config.basePaise >= 0
    ? config.basePaise
    : ONBOARDING_FEE.basePaise;
  const gstRate = typeof config.gstRate === 'number' && Number.isFinite(config.gstRate) && config.gstRate >= 0 && config.gstRate <= 1
    ? config.gstRate
    : ONBOARDING_FEE.gstRate;
  const gstPaise = Math.round(basePaise * gstRate);
  return { basePaise, gstRate, gstPaise, totalPaise: basePaise + gstPaise };
}

/** New applicants pay the Admin-configured onboarding fee (₹500 + 5% GST by default). */
export async function ensureOnboardingDue(driverUid: string): Promise<boolean> {
  const feeConfig = await db().doc(`${COLLECTIONS.appConfig}/onboardingFee`).get();
  const { basePaise, gstRate, gstPaise } = onboardingFeeAmounts(feeConfig.data() ?? {});
  const due = {
    driverUid,
    dueId: ONBOARDING_FEE.dueId,
    kind: ONBOARDING_FEE.kind,
    title: ONBOARDING_FEE.title,
    basePaise,
    // A flat fee has no rate and no fare behind it; the row says so rather than
    // borrowing the commission's numbers.
    rate: null,
    commissionablePaise: null,
    gstRate,
    gstPaise,
    fareTaxPaise: 0,
    fareTaxRate: 0,
    tdsBasePaise: 0,
    tdsRate: 0,
    tdsPaise: 0,
    totalPaise: basePaise + gstPaise,
    bookingId: null,
  };
  const dueRef = db().doc(driverDuePath(driverUid, ONBOARDING_FEE.dueId));
  const existing = await dueRef.get();
  if (existing.exists) {
    const row = existing.data() ?? {};
    // Refresh an unpaid row before checkout only if no gateway order is open.
    // Once an order exists its amount is a payment snapshot and must not move.
    if (row.status === 'unpaid' && !row.providerOrderId &&
      (Number(row.basePaise) !== basePaise || Number(row.gstRate) !== gstRate ||
        Number(row.gstPaise) !== gstPaise || Number(row.totalPaise) !== due.totalPaise)) {
      await db().runTransaction(async (tx) => {
        const [latest, latestConfig] = await Promise.all([tx.get(dueRef), tx.get(feeConfig.ref)]);
        if (latest.exists && latest.get('status') === 'unpaid' && !latest.get('providerOrderId')) {
          tx.update(dueRef, { ...onboardingFeeAmounts(latestConfig.data() ?? {}), updatedAtMs: serverTimestamp() });
        }
      });
    }
    return false;
  }
  return createDue(due);
}

/**
 * The cut the office has configured, or the default in `COMMISSION_TERMS`.
 *
 * `appConfig/commission` is a document a person edits, so a missing rate is not
 * an error — it means nobody has set one — and a rate outside 0–1 is refused the
 * same way rather than billing a driver more than the fare was worth.
 */
export async function configuredCommissionTerms(): Promise<{ rate: number; gstRate: number; tdsRate: number }> {
  const snap = await db()
    .doc(`${COLLECTIONS.appConfig}/${COMMISSION_CONFIG_DOC}`)
    .get();
  const config = snap.data() ?? {};
  return {
    rate: commissionRateFrom(config.rate) ?? COMMISSION_TERMS.rate,
    gstRate: COMMISSION_TERMS.gstRate,
    // Ignore any stale Admin setting so the previous 1% deduction is not
    // reintroduced on a new trip.
    tdsRate: 0,
  };
}

/**
 * A finished trip worth billing, read off the booking document itself.
 *
 * Three things have to be true, and each one refuses a different way of
 * inventing money:
 * - `status: completed` — a cancelled or no-show trip produced no fare.
 * - an assigned driver — nobody earns a share on a trip no one drove.
 * - a server-produced fare — `finalFare` when the trip was finalised, the
 *   estimate only as a fallback, and never a number guessed at here.
 *
 * The *rate* comes from the commission block the booking was created with, so the
 * office changing its cut tomorrow cannot rewrite a trip already driven, and the
 * driver's earnings screen reads the same figures the ledger charges. The
 * *base* comes from the fare the booking carries — the metered receipt when there
 * is one — and is always the commissionable subtotal, never the tax-inclusive
 * total, which would tax the same rupee twice.
 */
export function billableCompletion(
  booking: Record<string, unknown> | null | undefined,
  rate: number = COMMISSION_TERMS.rate,
  gstRate: number = COMMISSION_TERMS.gstRate,
  tdsRate: number = COMMISSION_TERMS.tdsRate,
): { driverUid: string; terms: CommissionSnapshot; due: NewDriverDue } | null {
  if (!booking || booking.status !== 'completed') return null;

  const driverUid = booking.assignedDriverUid;
  if (typeof driverUid !== 'string' || driverUid.length === 0) return null;

  const fare = [booking.finalFare, booking.estimate]
    .filter((candidate): candidate is Record<string, unknown> => typeof candidate === 'object' && candidate !== null)
    .find((candidate) => {
      const subtotal = (candidate as { subtotalPaise?: unknown }).subtotalPaise;
      return typeof subtotal === 'number' && Number.isFinite(subtotal) && subtotal > 0;
    });
  if (!fare) return null;

  const bookingId = String(booking.id ?? '');
  if (bookingId.length === 0) return null;
  const pickup = typeof booking.pickup === 'object' && booking.pickup !== null ? booking.pickup as Record<string, unknown> : {};
  const destination = typeof booking.destination === 'object' && booking.destination !== null ? booking.destination as Record<string, unknown> : {};
  const gstType = gstTypeForRoute(pickup.state, destination.state);

  // The office's *rate* stays the one the quote carried, so a change of mind
  // cannot rewrite a trip already driven. The *base* follows the fare the
  // customer was actually billed: a metered receipt of ₹709.00 is commissioned on
  // ₹709.00, not on the ₹439.00 the map promised before the car moved.
  const pinned = readCommissionSnapshot(booking.commission);
  const terms = commissionSnapshotFor(
    {
      items: Array.isArray(fare.items) ? (fare.items as FareLineItem[]) : [],
      subtotalPaise: fare.subtotalPaise as MoneyPaise,
      taxPaise: typeof fare.taxPaise === 'number' ? (fare.taxPaise as MoneyPaise) : (0 as MoneyPaise),
    },
    pinned?.rate ?? rate,
    COMMISSION_TERMS.gstRate,
    0,
    gstType,
  );

  return {
    driverUid,
    terms,
    due: {
      driverUid,
      dueId: commissionDueId(bookingId),
      kind: COMMISSION_TERMS.kind,
      title: commissionTitleFor(String(booking.reference ?? bookingId)),
      basePaise: terms.basePaise,
      rate: terms.rate,
      commissionablePaise: terms.commissionablePaise,
      gstRate: terms.gstRate,
      gstPaise: terms.gstPaise,
      fareTaxPaise: terms.fareTaxPaise ?? 0,
      fareTaxRate: terms.fareTaxRate ?? 0,
      gstType,
      tdsBasePaise: terms.tdsBasePaise ?? 0,
      tdsRate: 0,
      tdsPaise: terms.tdsPaise ?? 0,
      totalPaise: terms.totalPaise,
      bookingId,
      settlementDay: indiaSettlementDay(epochMs(booking.completedAtMs) ?? Date.now()),
    },
  };
}

/** Create the approved flat safety charge in the driver's day ledger. */
export async function createSpeedPenaltyDue(input: {
  driverUid: string;
  bookingId: string;
  incidentId: string;
  reference: string;
  approvedByUid: string;
}): Promise<boolean> {
  return createDue({
    driverUid: input.driverUid,
    dueId: `speed_penalty_${input.incidentId}`,
    kind: 'speed_penalty',
    title: `Approved speed safety penalty · ${input.reference}`,
    basePaise: DRIVER_SPEED_SAFETY_POLICY.penaltyPaise,
    rate: null,
    commissionablePaise: null,
    gstRate: 0,
    gstPaise: 0,
    fareTaxPaise: 0,
    fareTaxRate: 0,
    tdsBasePaise: 0,
    tdsRate: 0,
    tdsPaise: 0,
    totalPaise: DRIVER_SPEED_SAFETY_POLICY.penaltyPaise,
    bookingId: input.bookingId,
    settlementDay: indiaSettlementDay(),
    metadata: { incidentId: input.incidentId, approvedByUid: input.approvedByUid },
  });
}

/**
 * Collect all commission and approved safety rows for one India-local day into
 * a single immutable Cashfree/admin due. Child rows stay as the audit detail.
 */
export async function createDailySettlement(driverUid: string, settlementDay: string): Promise<boolean> {
  const duesRef = db().collection(`${COLLECTIONS.driverProfiles}/${driverUid}/${SUBCOLLECTIONS.driverDues}`);
  const pending = await duesRef.where('status', '==', 'unpaid').get();
  const directRows = pending.docs.filter((row) => dueAccruesToSettlement(row.data(), settlementDay));
  if (directRows.length === 0) return false;
  const byId = new Map(pending.docs.map((row) => [row.id, row]));
  const oldSettlementIds = new Set(directRows.filter((row) => row.get('kind') === 'daily_settlement').map((row) => row.id));
  const nestedRows = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  for (const settlement of directRows) {
    if (!oldSettlementIds.has(settlement.id)) continue;
    const childIds = Array.isArray(settlement.get('childDueIds')) ? settlement.get('childDueIds') as unknown[] : [];
    for (const id of childIds) {
      if (typeof id !== 'string') continue;
      const child = byId.get(id);
      if (child?.get('status') === 'unpaid' && child.get('dailySettlementDueId') === settlement.id) nestedRows.set(id, child);
    }
  }
  const nestedCandidates = [...nestedRows.values()];
  const candidates = [...directRows, ...nestedCandidates];
  // A single Firestore transaction must stay below the 500-write limit. This
  // cap leaves room for the parent settlement row and future ledger metadata.
  if (candidates.length > 400) {
    console.error(JSON.stringify({ level: 'error', fn: 'createDailySettlement', outcome: 'too_many_daily_rows', driverUid, settlementDay, count: candidates.length }));
    return false;
  }
  const dueId = `daily_settlement_${settlementDay}`;
  const aggregateRef = duesRef.doc(dueId);
  return db().runTransaction(async (tx) => {
    const snapshots = await tx.getAll(aggregateRef, ...candidates.map((row) => row.ref));
    const aggregate = snapshots[0];
    if (!aggregate) return false;
    const directLatest = snapshots.slice(1, directRows.length + 1);
    const activeDirect = directLatest.filter((row) => row.exists && row.get('status') === 'unpaid' && !row.get('dailySettlementDueId'));
    const activeOldSettlementIds = new Set(activeDirect.filter((row) => row.get('kind') === 'daily_settlement').map((row) => row.id));
    const nestedLatest = snapshots.slice(directRows.length + 1);
    const activeNested = nestedLatest.filter((row) => row.exists && row.get('status') === 'unpaid' &&
      typeof row.get('dailySettlementDueId') === 'string' && activeOldSettlementIds.has(String(row.get('dailySettlementDueId'))));
    const active = [...activeDirect, ...activeNested];
    if (activeDirect.length === 0) return false;
    // A delayed completion trigger can land after the scheduled aggregate was
    // already created. Put late rows in a deterministic adjustment instead of
    // leaving them as orphan balances that can block the driver forever.
    const targetDueId = aggregate.exists
      ? `daily_settlement_${settlementDay}_adj_${createHash('sha256').update(active.map((row) => row.id).sort().join('|')).digest('hex').slice(0, 10)}`
      : dueId;
    const targetRef = targetDueId === dueId ? aggregateRef : duesRef.doc(targetDueId);
    if (targetDueId !== dueId && (await tx.get(targetRef)).exists) return false;
    const sum = (field: string) => activeDirect.reduce((total, row) => total + Number(row.get(field) ?? 0), 0);
    const sumKind = (kind: string, rowField: string, aggregateField: string) => activeDirect.reduce((total, row) => {
      if (row.get('kind') === kind) return total + Number(row.get(rowField) ?? 0);
      if (row.get('kind') === 'daily_settlement') return total + Number(row.get(aggregateField) ?? 0);
      return total;
    }, 0);
    const commissionRates = new Set<number>();
    for (const row of activeDirect) {
      if (row.get('kind') === 'commission' && typeof row.get('rate') === 'number') commissionRates.add(Number(row.get('rate')));
      if (row.get('kind') === 'daily_settlement' && Array.isArray(row.get('commissionRates'))) {
        for (const rate of row.get('commissionRates') as unknown[]) if (typeof rate === 'number') commissionRates.add(rate);
      }
    }
    const childBreakdown = activeDirect.flatMap((row) => {
      const legacyBreakdown = row.get('kind') === 'daily_settlement' && Array.isArray(row.get('childBreakdown'))
        ? row.get('childBreakdown') as unknown[] : [];
      if (legacyBreakdown.length > 0) return legacyBreakdown.filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === 'object');
      return [{
        dueId: row.id,
        kind: row.get('kind'),
        bookingId: row.get('bookingId') ?? null,
        title: row.get('title') ?? 'Trip charge',
        rate: typeof row.get('rate') === 'number' ? row.get('rate') : null,
        totalPaise: Number(row.get('totalPaise') ?? 0),
        basePaise: Number(row.get('basePaise') ?? 0),
        gstPaise: Number(row.get('gstPaise') ?? 0),
        fareTaxPaise: Number(row.get('fareTaxPaise') ?? 0),
      }];
    });
    const totalPaise = sum('totalPaise');
    tx.create(targetRef, {
      id: targetDueId,
      driverUid,
      kind: 'daily_settlement',
      title: `${targetDueId === dueId ? 'Daily commission and safety settlement' : 'Daily settlement adjustment'} · ${settlementDay}`,
      bookingId: null,
      currency: 'INR',
      settlementDay,
      childDueIds: active.map((row) => row.id),
      childBreakdown,
      commissionPaise: sumKind('commission', 'basePaise', 'commissionPaise'),
      commissionRates: [...commissionRates],
      speedPenaltyPaise: sumKind('speed_penalty', 'basePaise', 'speedPenaltyPaise'),
      lateArrivalPenaltyPaise: sumKind('late_arrival_penalty', 'basePaise', 'lateArrivalPenaltyPaise'),
      basePaise: sum('basePaise'),
      commissionablePaise: sum('commissionablePaise'),
      rate: null,
      gstRate: 0,
      gstPaise: sum('gstPaise'),
      fareTaxPaise: sum('fareTaxPaise'),
      fareTaxRate: 0,
      tdsBasePaise: sum('tdsBasePaise'),
      tdsRate: 0,
      tdsPaise: sum('tdsPaise'),
      totalPaise,
      status: 'unpaid',
      method: null,
      reference: null,
      recordedByUid: null,
      recordedAtMs: null,
      createdAtMs: serverTimestamp(),
      updatedAtMs: serverTimestamp(),
    });
    for (const row of active) tx.update(row.ref, { dailySettlementDueId: targetDueId, updatedAtMs: serverTimestamp() });
    return true;
  });
}

/** Mark an aggregate and its audit child rows paid in the same transaction. */
export async function markDueAndChildrenPaidInTransaction(
  transaction: Transaction,
  dueRef: DocumentReference,
  dueSnapshot: DocumentSnapshot,
  payment: Record<string, unknown>,
): Promise<void> {
  const data = dueSnapshot.data() ?? {};
  const childIds = Array.isArray(data.childDueIds)
    ? data.childDueIds.filter((id): id is string => typeof id === 'string').slice(0, 400)
    : [];
  const children = childIds.map((id) => dueRef.parent.doc(id));
  const snapshots = children.length ? await transaction.getAll(...children) : [];
  transaction.update(dueRef, payment);
  snapshots.forEach((child, index) => {
    if (child.exists && child.get('status') === 'unpaid') transaction.update(children[index]!, {
      status: 'paid',
      method: payment.method ?? null,
      reference: payment.reference ?? null,
      recordedByUid: payment.recordedByUid ?? null,
      recordedAtMs: payment.recordedAtMs ?? serverTimestamp(),
      settledBy: payment.settledBy ?? null,
      updatedAtMs: serverTimestamp(),
    });
  });
}

/**
 * Bills the platform's share of a completed trip.
 *
 * Returns false when the trip was already billed, or when it is not billable —
 * an unassigned or unfared booking is logged rather than charged on a guess.
 *
 * A booking that carries its own commission block is billed from those numbers
 * and the configured rate is only a fallback for one that predates the block, so
 * the office changing the rate cannot rewrite a trip quoted under the old one.
 */
export async function chargeCommissionDue(
  booking: Record<string, unknown> | null | undefined,
): Promise<boolean> {
  const terms = await configuredCommissionTerms();
  const billable = billableCompletion(booking, terms.rate, terms.gstRate, terms.tdsRate);
  if (!billable) {
    console.log(
      JSON.stringify({
        level: 'info',
        fn: 'chargeCommissionDue',
        outcome: 'not_billable',
        bookingId: String(booking?.id ?? 'unknown'),
        status: String(booking?.status ?? 'unknown'),
      }),
    );
    return false;
  }
  return createDue(billable.due);
}

/** Charges this driver has not cleared. Empty once the office records the money. */
export async function outstandingDues(driverUid: string): Promise<Array<Record<string, unknown>>> {
  const snap = await db()
    .collection(COLLECTIONS.driverProfiles)
    .doc(driverUid)
    .collection(SUBCOLLECTIONS.driverDues)
    .get();
  // This is a driver's tiny personal ledger (one onboarding row plus one row
  // per completed trip). Read it by path and filter locally so review/dispatch
  // gates do not depend on a Firestore single-field index finishing its build.
  return snap.docs
    .filter((docSnap) => docSnap.get('status') === 'unpaid')
    .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

/** Total rupees owed across the unpaid rows, for the message a reviewer reads. */
export function totalOutstandingPaise(dues: Array<Record<string, unknown>>): number {
  return dues.reduce((sum, due) => sum + Number(due.totalPaise ?? 0), 0);
}

/**
 * What a driver is told when unpaid money blocks their work.
 *
 * Names the kinds rather than only the total, because a trip remittance contains
 * commission and taxes. With one kind
 * owing, the breakdown is the total twice over, so only the breakdown is said.
 */
export function describeOutstanding(dues: Array<Record<string, unknown>>): string {
  const rupees = (rows: Array<Record<string, unknown>>) =>
    formatINR(rows.reduce((sum, due) => sum + Number(due.totalPaise ?? 0), 0));
  const trips = dues.filter((due) => due.kind === 'commission' || due.kind === 'daily_settlement');
  const penalties = dues.filter((due) => due.kind === 'speed_penalty' || due.kind === 'late_arrival_penalty');
  const fees = dues.filter((due) => due.kind === 'onboarding_fee');

  const parts = [
    ...(fees.length > 0 ? [`${rupees(fees)} of fees`] : []),
    ...(trips.length > 0
      ? [`${rupees(trips)} of trip remittances (${trips.length} ${trips.length === 1 ? 'trip' : 'trips'})`]
      : []),
    ...(penalties.length > 0 ? [`${rupees(penalties)} of approved safety penalties`] : []),
  ];
  if (parts.length === 1) return `${parts[0]} is uncleared on this account.`;
  return `${rupees(dues)} is uncleared on this account: ${parts.join(' and ')}.`;
}

/**
 * The gate on the driver's own trip-work calls.
 *
 * Dispatch is what enforces "no new bookings" for real once it lands, but every
 * driver-work endpoint already passes through this, so a driver with an unpaid
 * row cannot reach one either. Only the server writes the ledger; the rules let
 * the driver read their own rows, which is what makes the refusal trustworthy.
 */
export async function assertNoOutstandingDues(driverUid: string): Promise<void> {
  const all = await outstandingDues(driverUid);
  const dues = blockingDriverDues(all);
  if (dues.length === 0) return;
  throw failedPrecondition(
    `${describeOutstanding(dues)} New bookings are held until the office records it.`,
  );
}
