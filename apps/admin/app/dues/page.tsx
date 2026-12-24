'use client';

import { useEffect, useState } from 'react';
import {
  collection,
  collectionGroup,
  documentId,
  getDocs,
  onSnapshot,
  query,
  where,
  type DocumentData,
} from 'firebase/firestore';
import {
  COLLECTIONS,
  COMMISSION_TERMS,
  SUBCOLLECTIONS,
  formatINR,
  gstComponentsFor,
  type DriverDueKind,
  type GstType,
} from '@drivx/domain';
import { toEpochMs } from '@drivx/firebase-client';
import { callFunction } from '@drivx/firebase-client';
import { firebaseClients } from '../../lib/firebase';
import { DriverLiveLocation } from '../../components/DriverLiveLocation';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession, type Reviewer } from '../../lib/staff-session';

/**
 * Clear dues.
 *
 * The owner's money page. It reads unpaid charges and the Cashfree-confirmed
 * payment receipts across all drivers. Cashfree is the online settlement source;
 * the due ledger stays owned by Cloud Functions.
 *
 * The list is a collection-group query, which is exactly what the verification
 * screen cannot do for documents. It works here because the rules carry a
 * staff-only `match /{path=**}/dues/{dueId}` — without it, Firestore evaluates a
 * `list` against the catch-all, denies the *whole* query, and the console sees an
 * empty page instead of a permission error. That rule is tested.
 */

type DueRow = {
  dueId: string;
  driverUid: string;
  status: string;
  kind: DriverDueKind;
  title: string;
  bookingId: string | null;
  basePaise: number;
  /** The cut this row was billed at; null on the one-time fee. */
  rate: number | null;
  /** The fare that cut was taken from; null on the one-time fee. */
  commissionablePaise: number | null;
  gstPaise: number;
  gstRate: number;
  fareTaxPaise: number;
  fareTaxRate: number;
  gstType: GstType | null;
  tdsBasePaise: number;
  tdsRate: number;
  tdsPaise: number;
  totalPaise: number;
  createdAtMs: number | null;
  recordedAtMs: number | null;
  method: string | null;
  reference: string | null;
  settledBy: string | null;
  dailySettlementDueId: string | null;
  settlementDay: string | null;
  commissionPaise: number;
  commissionRates: number[];
  speedPenaltyPaise: number;
  childBreakdown: { bookingId: string | null; title: string; kind: string; rate: number | null; totalPaise: number }[];
};

type DriverFace = {
  fullName: string;
  phoneE164: string;
  driverId: string | null;
  availabilityState: string | null;
};

type Group = {
  driverUid: string;
  rows: DueRow[];
  totalPaise: number;
  driver: DriverFace | null;
};

type ViewState = { rows: DueRow[] } | { error: string };

type DriverReport = {
  driver: { uid: string; name: string; driverId: string | null; phone: string | null };
  totals: { bookingCount: number; completedCount: number; cancelledCount: number; grossFarePaise: number; driverNetPaise: number; commissionTotalPaise: number; commissionPaidPaise: number; commissionOutstandingPaise: number };
  limited: boolean;
  bookings: Array<{ id: string; reference: string; status: string; createdAtMs: number | null; completedAtMs: number | null; farePaise: number; fareKind: 'final' | 'estimate' | null; commissionPaise: number | null; commissionStatus: string | null }>;
};

const KIND_LABEL: Record<DriverDueKind, string> = {
  onboarding_fee: 'Onboarding fee',
  commission: 'Trip remittance',
  late_arrival_penalty: 'Late start penalty',
  speed_penalty: 'Speed safety penalty',
  daily_settlement: 'Daily settlement',
};

function readDue(snap: { id: string; ref: { path: string }; data: () => DocumentData }): DueRow | null {
  const data = snap.data();
  // driverProfiles/{uid}/dues/{dueId} — the path is the only trustworthy source
  // of the owner, because a seeded row may not carry driverUid at all.
  const segments = snap.ref.path.split('/');
  const driverUid = segments[segments.indexOf(SUBCOLLECTIONS.driverDues) - 1];
  if (!driverUid) return null;
  return {
    dueId: snap.id,
    driverUid,
    status: String(data.status ?? 'unpaid'),
    kind: data.kind === 'commission' || data.kind === 'late_arrival_penalty' || data.kind === 'speed_penalty' || data.kind === 'daily_settlement'
      ? data.kind
      : 'onboarding_fee',
    title: typeof data.title === 'string' ? data.title : 'Amount due',
    bookingId: typeof data.bookingId === 'string' ? data.bookingId : null,
    basePaise: Number(data.basePaise ?? 0),
    rate: typeof data.rate === 'number' ? data.rate : null,
    commissionablePaise: typeof data.commissionablePaise === 'number' ? data.commissionablePaise : null,
    gstPaise: Number(data.gstPaise ?? 0),
    gstRate: Number(data.gstRate ?? 0),
    fareTaxPaise: Number(data.fareTaxPaise ?? 0),
    fareTaxRate: Number(data.fareTaxRate ?? 0),
    gstType: data.gstType === 'intra_state' || data.gstType === 'inter_state' ? data.gstType : null,
    tdsBasePaise: Number(data.tdsBasePaise ?? 0),
    tdsRate: Number(data.tdsRate ?? 0),
    tdsPaise: Number(data.tdsPaise ?? 0),
    totalPaise: Number(data.totalPaise ?? 0),
    createdAtMs: toEpochMs(data.createdAtMs),
    recordedAtMs: toEpochMs(data.recordedAtMs),
    method: typeof data.method === 'string' ? data.method : null,
    reference: typeof data.reference === 'string' ? data.reference : null,
    settledBy: typeof data.settledBy === 'string' ? data.settledBy : null,
    dailySettlementDueId: typeof data.dailySettlementDueId === 'string' ? data.dailySettlementDueId : null,
    settlementDay: typeof data.settlementDay === 'string' ? data.settlementDay : null,
    commissionPaise: Number(data.commissionPaise ?? 0),
    commissionRates: Array.isArray(data.commissionRates) ? data.commissionRates.filter((rate): rate is number => typeof rate === 'number') : [],
    speedPenaltyPaise: Number(data.speedPenaltyPaise ?? 0),
    childBreakdown: Array.isArray(data.childBreakdown) ? data.childBreakdown.map((item) => {
      const part = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return {
        bookingId: typeof part.bookingId === 'string' ? part.bookingId : null,
        title: typeof part.title === 'string' ? part.title : 'Trip charge',
        kind: typeof part.kind === 'string' ? part.kind : 'commission',
          rate: typeof part.rate === 'number' ? part.rate : null,
        totalPaise: Number(part.totalPaise ?? 0),
      };
    }) : [],
  };
}

function taxDescription(prefix: string, amountPaise: number, rate: number, gstType: GstType | null): string[] {
  if (!gstType) return [`${prefix} ${formatINR(amountPaise)}`];
  const components = gstComponentsFor(amountPaise, gstType);
  if (gstType === 'intra_state') {
    const halfRate = Number.isInteger(rate * 50) ? String(rate * 50) : (rate * 50).toFixed(1);
    return [`CGST ${halfRate}% ${formatINR(components.cgstPaise)}`, `SGST ${halfRate}% ${formatINR(components.sgstPaise)}`];
  }
  const fullRate = Number.isInteger(rate * 100) ? String(rate * 100) : (rate * 100).toFixed(1);
  return [`IGST ${fullRate}% ${formatINR(components.igstPaise)}`];
}

/**
 * Names come from a one-shot `documentId in (...)` read per refresh rather than a
 * listener each: the dues snapshot is the thing that has to be live, and it
 * re-fires whenever a collection is recorded, which is when the faces matter.
 * Chunked because Firestore caps an `in` at 30 ids — a page that quietly dropped
 * the 31st driver would be worse than one that never showed a name.
 */
async function resolveDrivers(uids: string[]): Promise<Record<string, DriverFace>> {
  const db = firebaseClients().firestore;
  const faces: Record<string, DriverFace> = {};
  for (let start = 0; start < uids.length; start += 30) {
    const chunk = uids.slice(start, start + 30);
    const snap = await getDocs(
      query(collection(db, COLLECTIONS.driverProfiles), where(documentId(), 'in', chunk)),
    );
    for (const doc of snap.docs) {
      const data = doc.data();
      faces[doc.id] = {
        fullName: typeof data.fullName === 'string' && data.fullName.trim() ? data.fullName : 'No name on file',
        phoneE164: typeof data.phoneE164 === 'string' ? data.phoneE164 : '—',
        driverId: typeof data.driverId === 'string' ? data.driverId : null,
        availabilityState: typeof data.availabilityState === 'string' ? data.availabilityState : null,
      };
    }
  }
  return faces;
}

export default function ClearDues() {
  const { reviewer, checked } = useReviewerSession();

  return (
    <main className="flex-1">
      <StaffGate
        checked={checked}
        reviewer={reviewer}
        claim="staff"
        signInHeading="Staff sign-in"
        signInBlurb="Only an account carrying the administrator or operations claim can read the live due ledger and confirmed payment receipts."
      >
        {(signedIn) => <>
          <ConsoleHeader
            title="Clear dues"
            blurb="Live unpaid driver charges and Cashfree-confirmed payment receipts."
            reviewer={signedIn}
            links={[{ href: '/', label: 'Overview' }, { href: '/bookings', label: 'Bookings & dispatch' }, { href: '/verification', label: 'Driver reviews' }, { href: '/dues', label: 'Earnings & dues' }, { href: '/invoices', label: 'Trip invoices' }, { href: '/pricing', label: 'Fare settings' }]}
          />
          <div className="console-content mx-auto w-full max-w-5xl px-6 py-8"><DuesBoard reviewer={signedIn} /></div>
        </>}
      </StaffGate>
    </main>
  );
}

function DuesBoard({ reviewer }: { reviewer: Reviewer }) {
  const [view, setView] = useState<ViewState | null>(null);
  const [faces, setFaces] = useState<Record<string, DriverFace>>({});
  const [namesError, setNamesError] = useState<string | null>(null);
  const [drivers, setDrivers] = useState<Array<DriverFace & { uid: string }>>([]);
  const [driverFilter, setDriverFilter] = useState('');
  const [selectedDriverUid, setSelectedDriverUid] = useState<string | null>(null);
  const [driverReport, setDriverReport] = useState<DriverReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getDocs(collection(firebaseClients().firestore, COLLECTIONS.driverProfiles))
      .then((snap) => {
        if (!active) return;
        const rows = snap.docs.map((row) => {
          const data = row.data();
          return {
            uid: row.id,
            fullName: typeof data.fullName === 'string' && data.fullName.trim() ? data.fullName : 'No name on file',
            phoneE164: typeof data.phoneE164 === 'string' ? data.phoneE164 : '—',
            driverId: typeof data.driverId === 'string' ? data.driverId : null,
            availabilityState: typeof data.availabilityState === 'string' ? data.availabilityState : null,
          };
        }).sort((a, b) => a.fullName.localeCompare(b.fullName));
        setDrivers(rows);
      })
      .catch((error) => { if (active) setNamesError(describe(error)); });
    return () => { active = false; };
  }, []);

  async function openDriverReport(uid: string) {
    setSelectedDriverUid(uid);
    setDriverReport(null);
    setReportError(null);
    setReportLoading(true);
    try {
      const result = await callFunction<{ driverUid: string }, DriverReport>(firebaseClients(), 'getAdminDriverEarningsReport', { driverUid: uid });
      setDriverReport(result);
    } catch (error) {
      setReportError(describe(error));
    } finally {
      setReportLoading(false);
    }
  }


  useEffect(() => {
    const stop = onSnapshot(
      query(
        collectionGroup(firebaseClients().firestore, SUBCOLLECTIONS.driverDues),
      ),
      async (snap) => {
        const rows = snap.docs
          .map((doc) => readDue(doc))
          .filter((row): row is DueRow => row !== null);
        rows.sort((a, b) => (b.recordedAtMs ?? b.createdAtMs ?? 0) - (a.recordedAtMs ?? a.createdAtMs ?? 0));
        setView({ rows });
        // A payment settlement re-fires this listener, so both outstanding
        // charges and successful receipts stay in sync without a reload.
        try {
          const resolved = await resolveDrivers([...new Set(rows.map((row) => row.driverUid))]);
          // Merged, not replaced: keep previously resolved names for payment
          // history rows when a driver's unpaid balance reaches zero.
          setFaces((previous) => ({ ...previous, ...resolved }));
          setNamesError(null);
        } catch (error) {
          setNamesError(describe(error));
        }
      },
      (error) => setView({ error: describe(error) }),
    );
    return stop;
  }, []);

  const allRows = view && 'rows' in view ? view.rows : null;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const accruingToday = allRows?.filter((row) => row.status === 'unpaid' && !row.dailySettlementDueId && row.settlementDay === today && (row.kind === 'commission' || row.kind === 'speed_penalty')) ?? [];
  const rows = allRows?.filter((row) => row.status === 'unpaid' && !row.dailySettlementDueId && !accruingToday.includes(row)) ?? null;
  const successfulPayments = allRows?.filter((row) => row.status === 'paid' && row.settledBy === 'cashfree' && !row.dailySettlementDueId) ?? [];
  const listError = view && 'error' in view ? view.error : null;

  const groups: Group[] = [];
  if (rows) {
    const byDriver = new Map<string, DueRow[]>();
    for (const row of rows) {
      const list = byDriver.get(row.driverUid) ?? [];
      list.push(row);
      byDriver.set(row.driverUid, list);
    }
    for (const [driverUid, driverRows] of byDriver) {
      groups.push({
        driverUid,
        rows: driverRows,
        totalPaise: driverRows.reduce((sum, row) => sum + row.totalPaise, 0),
        driver: faces[driverUid] ?? null,
      });
    }
    groups.sort((a, b) => b.totalPaise - a.totalPaise);
  }

  const totalPaise = (rows ?? []).reduce((sum, row) => sum + row.totalPaise, 0);
  const commissionRows = (rows ?? []).filter((row) => row.kind === 'commission' || row.kind === 'daily_settlement');
  const commissionPaise = commissionRows.reduce((sum, row) => sum + (row.kind === 'daily_settlement'
    ? row.commissionPaise + row.gstPaise + row.fareTaxPaise + row.tdsPaise
    : row.totalPaise), 0);
  const penaltyPaise = (rows ?? []).reduce((sum, row) => sum + (row.kind === 'daily_settlement'
    ? row.speedPenaltyPaise
    : row.kind === 'speed_penalty' || row.kind === 'late_arrival_penalty' ? row.totalPaise : 0), 0);
  const feePaise = (rows ?? []).filter((row) => row.kind === 'onboarding_fee').reduce((sum, row) => sum + row.totalPaise, 0);
  /**
   * The rates that are actually on the ledger. Each trip was billed at the rate
   * the office had set when it was booked, so a panel quoting one number for the
   * whole column would be a claim about rows it did not read.
   */
  const billedRates = [
    ...new Set(
      commissionRows.flatMap((row) => row.kind === 'daily_settlement' ? row.commissionRates : row.rate === null ? [] : [row.rate]),
    ),
  ].sort((a, b) => a - b);

  return (
    <>
      <section className="rounded-card border border-line bg-surface p-6 shadow-card">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-ink-muted">
          Outstanding
        </h2>
        {listError ? (
          <p className="mt-3 rounded-control bg-danger-soft px-3 py-2 text-sm text-badge-danger">
            Could not read the ledger: {listError}
          </p>
        ) : null}
        {namesError ? (
          <p className="mt-3 rounded-control bg-warning-soft px-3 py-2 text-sm text-badge-warning">
            The charges came through but their names did not: {namesError}
          </p>
        ) : null}

        <dl className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-[0.14em] text-ink-faint">Total to collect</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold">{rows === null ? '—' : formatINR(totalPaise)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-[0.14em] text-ink-faint">
              Trip settlement (
              {billedRates.length > 0
                ? billedRates.map((rate) => `${Math.round(rate * 100)}%`).join(' or ')
                : `${Math.round(COMMISSION_TERMS.rate * 100)}%`}{' '}
              of fare + commission GST + customer fare GST)
            </dt>
            <dd className="mt-1 font-mono text-xl">{rows === null ? '—' : formatINR(commissionPaise)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-[0.14em] text-ink-faint">Safety penalties</dt>
            <dd className="mt-1 font-mono text-xl">{rows === null ? '—' : formatINR(penaltyPaise)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-[0.14em] text-ink-faint">Onboarding fees</dt>
            <dd className="mt-1 font-mono text-xl">{rows === null ? '—' : formatINR(feePaise)}</dd>
          </div>
        </dl>

        <p className="mt-4 text-xs text-ink-faint">
          {groups.length === 1 ? '1 driver has' : `${groups.length} drivers have`}{' '}
          an unpaid previous-day or onboarding balance. Current-day commission accrues until the 00:05 IST settlement; no driver is stopped mid-trip.
        </p>
      </section>

      {accruingToday.length > 0 ? <section className="mt-6 rounded-card border border-line bg-surface p-6 shadow-card">
        <h2 className="text-lg font-semibold">Accruing today · settles after midnight IST</h2>
        <p className="mt-1 text-sm text-ink-muted">These rows are part of the driver’s end-of-day total and cannot be paid separately during today’s duty.</p>
        <ul className="mt-4 divide-y divide-line border-t border-line">{accruingToday.map((row) => <li key={`${row.driverUid}-${row.dueId}`} className="flex flex-wrap justify-between gap-3 py-3"><span>{faces[row.driverUid]?.fullName ?? `Driver ${row.driverUid.slice(0, 8)}`} · {row.title}</span><strong className="font-mono">{formatINR(row.totalPaise)}</strong></li>)}</ul>
      </section> : null}

      <section className="mt-6 rounded-card border border-line bg-surface p-6 shadow-card">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="text-lg font-semibold">Driver earnings & trip history</h2><p className="mt-1 text-sm text-ink-muted">Choose a driver to review bookings, cancellations, trip fares and driver remittances settled or outstanding.</p></div>
          <label className="grid gap-1 text-xs font-semibold text-ink-muted">Find driver<input value={driverFilter} onChange={(event) => setDriverFilter(event.target.value)} placeholder="Name, phone or driver ID" className="min-h-10 w-64 rounded-control border border-line bg-surface px-3 text-sm text-ink" /></label>
        </div>
        <div className="mt-4 max-h-56 overflow-y-auto divide-y divide-line rounded-xl border border-line">
          {drivers.filter((driver) => `${driver.fullName} ${driver.phoneE164} ${driver.driverId ?? ''}`.toLowerCase().includes(driverFilter.trim().toLowerCase())).map((driver) => <button key={driver.uid} type="button" onClick={() => void openDriverReport(driver.uid)} className={`flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-surface-muted ${selectedDriverUid === driver.uid ? 'bg-accent-soft' : ''}`}><span><span className="block text-sm font-semibold">{driver.fullName}</span><span className="text-xs text-ink-muted">{driver.driverId ?? 'No driver ID'} · {driver.phoneE164}</span></span><span className="text-xs font-semibold text-accent">View report →</span></button>)}
          {drivers.length === 0 ? <p className="p-4 text-sm text-ink-muted">Loading driver accounts…</p> : null}
        </div>
        {reportError ? <p role="alert" className="mt-4 rounded-control bg-danger-soft p-3 text-sm text-badge-danger">Could not load this driver report: {reportError}</p> : null}
        {reportLoading ? <p className="mt-4 text-sm text-ink-muted">Loading driver history…</p> : null}
        {driverReport ? <div className="mt-5 border-t border-line pt-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-xl font-bold">{driverReport.driver.name}</h3><p className="mt-1 text-sm text-ink-muted">{driverReport.driver.driverId ?? 'No driver ID'} · {driverReport.driver.phone ?? 'No phone on file'} · {driverReport.driver.uid}</p></div><button type="button" onClick={() => { setSelectedDriverUid(null); setDriverReport(null); }} className="rounded-control border border-line px-3 py-2 text-xs font-semibold">Close details</button></div>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[
            ['Bookings', driverReport.totals.bookingCount], ['Completed', driverReport.totals.completedCount], ['Cancelled', driverReport.totals.cancelledCount], ['Trip fares', formatINR(driverReport.totals.grossFarePaise)], ['Driver net', formatINR(driverReport.totals.driverNetPaise)], ['Remittance billed', formatINR(driverReport.totals.commissionTotalPaise)], ['Remittance paid', formatINR(driverReport.totals.commissionPaidPaise)], ['Remittance outstanding', formatINR(driverReport.totals.commissionOutstandingPaise)],
          ].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-surface-muted p-3"><dt className="text-xs text-ink-muted">{label}</dt><dd className="mt-1 font-mono text-lg font-bold">{value}</dd></div>)}</dl>
          {driverReport.limited ? <p className="mt-3 text-xs text-badge-warning">Showing totals and the latest 5,000 assigned bookings; older trip rows exceed the report limit.</p> : null}
          <DriverLiveLocation
            driverUid={driverReport.driver.uid}
            activeBookingId={driverReport.bookings.find((row) => ['assigned', 'driver_en_route', 'driver_arrived', 'trip_started', 'in_progress', 'destination_reached'].includes(row.status))?.id ?? null}
            profileAvailability={drivers.find((row) => row.uid === driverReport.driver.uid)?.availabilityState ?? null}
          />
          <div className="mt-5 overflow-x-auto"><table className="w-full min-w-[680px] text-left text-sm"><thead><tr className="border-b border-line text-xs uppercase text-ink-muted"><th className="py-2 pr-3">Booking</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3">Created / completed</th><th className="py-2 pr-3">Fare</th><th className="py-2 pr-3">Driver remittance</th></tr></thead><tbody>{driverReport.bookings.slice(0, 100).map((row) => <tr key={row.id} className="border-b border-line"><td className="py-2 pr-3 font-medium">{row.reference}<span className="block text-[10px] text-ink-faint">{row.id}</span></td><td className="py-2 pr-3 capitalize">{row.status.replaceAll('_', ' ')}</td><td className="py-2 pr-3 text-xs text-ink-muted">{stamp(row.createdAtMs)}{row.completedAtMs ? <span className="block">Done {stamp(row.completedAtMs)}</span> : null}</td><td className="py-2 pr-3 font-mono">{row.farePaise > 0 ? <>{formatINR(row.farePaise)}<span className="block text-[10px] text-ink-faint">{row.fareKind}</span></> : '—'}</td><td className="py-2 pr-3 font-mono">{row.commissionPaise === null ? '—' : `${formatINR(row.commissionPaise)} · ${row.commissionStatus}`}</td></tr>)}</tbody></table>{driverReport.bookings.length > 100 ? <p className="mt-2 text-xs text-ink-muted">Showing latest 100 of {driverReport.bookings.length} booking rows; totals above include all loaded rows.</p> : null}</div>
        </div> : selectedDriverUid && !reportLoading && !reportError ? <p className="mt-4 text-sm text-ink-muted">No report available.</p> : null}
      </section>

      {rows === null && !listError ? <p className="mt-6 text-sm text-ink-muted">Loading…</p> : null}



      {rows !== null && rows.length === 0 ? (
        <p className="mt-6 rounded-card border border-line bg-surface p-6 text-sm text-ink-muted">
          Nobody owes anything. A trip remittance row appears here on its own once a trip is marked
          completed, and the onboarding fee appears when a driver first files a document.
        </p>
      ) : null}

      <ul className="mt-6 space-y-5">
        {groups.map((group) => (
          <li key={group.driverUid}>
            <DriverDues group={group} canRecord={reviewer.admin} />
          </li>
        ))}
      </ul>

      {successfulPayments.length > 0 ? (
        <section className="mt-10 rounded-card border border-line bg-surface p-6 shadow-card">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Successful online payments</h2>
              <p className="mt-1 text-sm text-ink-muted">Confirmed by Cashfree. Cleared charges stay visible here as receipts.</p>
            </div>
            <p className="font-mono text-lg font-semibold">{formatINR(successfulPayments.reduce((sum, row) => sum + row.totalPaise, 0))}</p>
          </div>
          <ul className="mt-4 divide-y divide-line border-t border-line">
            {successfulPayments.map((row) => (
              <li key={`${row.driverUid}-${row.dueId}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{faces[row.driverUid]?.fullName ?? `Driver ${row.driverUid.slice(0, 8)}`} · {row.title}</p>
                  <p className="mt-0.5 text-xs text-ink-faint">Successful payment · {row.method ?? 'Online'}{row.reference ? ` · ${row.reference}` : ''}{row.recordedAtMs ? ` · ${stamp(row.recordedAtMs)}` : ''}</p>
                </div>
                <p className="font-mono font-semibold">{formatINR(row.totalPaise)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!reviewer.admin ? (
        <p className="mt-6 rounded-card border border-line bg-surface-muted p-5 text-sm text-ink-muted">
          Signed in as {reviewer.label}, which carries the operations claim only. You can read the
          ledger and confirmed receipts; payment settlement itself is verified by Cashfree.
        </p>
      ) : null}
    </>
  );
}

function DriverDues({ group, canRecord }: { group: Group; canRecord: boolean }) {
  return (
    <article className="rounded-card border border-line bg-surface p-6 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold">
            {group.driver?.fullName ?? 'Driver ' + group.driverUid.slice(0, 8)}
          </h3>
          <p className="mt-1 font-mono text-sm text-ink-muted">{group.driver?.phoneE164 ?? '—'}</p>
          <p className="mt-1 text-xs text-ink-faint">
            {group.driver?.driverId ? `Driver id ${group.driver.driverId}` : 'No driver id yet'} ·{' '}
            {group.driver?.availabilityState ? `availability ${group.driver.availabilityState}` : 'availability unknown'}
          </p>
          <p className="mt-1 font-mono text-[11px] text-ink-faint">{group.driverUid}</p>
        </div>
        <p className="font-mono text-2xl font-semibold">{formatINR(group.totalPaise)}</p>
      </div>

      <ul className="mt-4 divide-y divide-line border-t border-line">
        {group.rows.map((row) => (
          <li key={row.dueId} className="flex flex-wrap items-baseline justify-between gap-3 py-3">
            <div>
              <p className="font-medium">{row.title}</p>
              <p className="mt-0.5 text-xs text-ink-faint">
                {KIND_LABEL[row.kind]}
                {row.rate !== null && row.commissionablePaise !== null
                  ? ` · ${Math.round(row.rate * 100)}% of ${formatINR(row.commissionablePaise)} fare`
                  : ''}
                {row.bookingId ? ` · booking ${row.bookingId}` : ''} ·{' '}
                {row.createdAtMs === null ? 'no date on the row' : `billed ${stamp(row.createdAtMs)}`}
              </p>
              {row.kind === 'commission' ? <p className="mt-1 text-xs text-ink-muted">Commission tax: {taxDescription('commission GST', row.gstPaise, row.gstRate, row.gstType).join(' · ')} · Customer tax to remit: {taxDescription('fare GST', row.fareTaxPaise, row.fareTaxRate, row.gstType).join(' · ')}{row.tdsPaise > 0 ? ` · Legacy TDS ${formatINR(row.tdsPaise)}` : ''}</p> : null}
              {row.kind === 'daily_settlement' && row.childBreakdown.length > 0 ? <ul className="mt-2 space-y-1 text-xs text-ink-muted">{row.childBreakdown.map((part) => <li key={part.bookingId ?? part.title}>{part.title} · {KIND_LABEL[part.kind as DriverDueKind] ?? 'Trip charge'} · {formatINR(part.totalPaise)}</li>)}</ul> : null}
            </div>
            <p className="font-mono text-sm">
              {row.kind === 'daily_settlement'
                ? `Commission ${formatINR(row.commissionPaise)} + approved safety penalties ${formatINR(row.speedPenaltyPaise)} + commission GST ${formatINR(row.gstPaise)} + customer fare GST ${formatINR(row.fareTaxPaise)} = `
                : `${formatINR(row.basePaise)} + ${Math.round(row.gstRate * 100)}% commission GST ${formatINR(row.gstPaise)}${row.kind === 'commission' ? ` + fare GST ${formatINR(row.fareTaxPaise)}${row.tdsPaise > 0 ? ` + legacy TDS ${formatINR(row.tdsPaise)}` : ''} = ` : ' = '}`}
              <span className="font-semibold">{formatINR(row.totalPaise)}</span>
            </p>
          </li>
        ))}
      </ul>

      {canRecord ? (
        <p className="mt-4 text-xs text-ink-muted">
          Payment is completed by the driver through Cashfree. After gateway confirmation, this charge moves to Successful online payments and the driver&apos;s dues clear automatically.
        </p>
      ) : (
        <p className="mt-4 text-xs text-ink-muted">
          Read-only for this account: only the administrator can review the ledger.
        </p>
      )}

    </article>
  );
}
