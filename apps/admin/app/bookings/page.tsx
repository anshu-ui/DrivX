'use client';

import { useEffect, useState } from 'react';
import { collection, collectionGroup, limit, onSnapshot, orderBy, query, where, type DocumentData } from 'firebase/firestore';
import { COLLECTIONS, SUBCOLLECTIONS, formatINR, type ServiceTypeId } from '@drivx/domain';
import { callFunction, toEpochMs } from '@drivx/firebase-client';
import { firebaseClients } from '../../lib/firebase';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession } from '../../lib/staff-session';

type Booking = { id: string; reference: string; status: string; archived: boolean; pickup: string; pickupLocation: { lat: number; lng: number } | null; destination: string; zoneId: string; serviceTypeId: ServiceTypeId; amount: number; createdAt: number | null; driverUid: string | null; driverName: string | null; driverPhone: string | null; paymentStatus: string; paymentMethod: string; commissionPaise: number; startOdometerKm: number | null; endOdometerKm: number | null; arrivalConfirmedAtMs: number | null; waitingStartedAtMs: number | null; pickupWaitingMinutes: number | null; pickupWaitFreeMinutes: number; pickupWaitRatePaise: number };
type Driver = { uid: string; name: string; phone: string; zoneId: string; services: string[] };
type CommissionPayment = { status: string; method: string | null; reference: string | null };
type State = { bookings: Booking[]; drivers: Driver[]; commissionPayments: Record<string, CommissionPayment> } | { error: string } | null;

const placeLabel = (value: unknown) => typeof value === 'object' && value !== null && 'label' in value && typeof value.label === 'string' ? value.label : 'Location unavailable';
function readBooking(id: string, data: DocumentData): Booking {
  const fare = (data.finalFare ?? data.runningFare ?? data.estimate) as { totalPaise?: number } | null;
  const driver = typeof data.driver === 'object' && data.driver !== null ? data.driver as Record<string, unknown> : {};
  const commission = typeof data.commission === 'object' && data.commission !== null ? data.commission as Record<string, unknown> : {};
  const pricing = typeof data.pricingRuleSnapshot === 'object' && data.pricingRuleSnapshot !== null ? data.pricingRuleSnapshot as Record<string, unknown> : {};
  const pickup = data.pickup as { location?: { lat?: unknown; lng?: unknown } } | undefined;
  const lat = pickup?.location?.lat;
  const lng = pickup?.location?.lng;
  return { id, reference: typeof data.reference === 'string' ? data.reference : id, status: String(data.status ?? 'unknown'), archived: data.adminArchivedAtMs != null, pickup: placeLabel(data.pickup), pickupLocation: typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null, destination: placeLabel(data.destination), zoneId: String(data.zoneId ?? ''), serviceTypeId: data.serviceTypeId as ServiceTypeId, amount: Number(fare?.totalPaise ?? 0), createdAt: toEpochMs(data.createdAtMs), driverUid: typeof data.assignedDriverUid === 'string' ? data.assignedDriverUid : null, driverName: typeof driver.fullName === 'string' ? driver.fullName : null, driverPhone: typeof driver.phoneE164 === 'string' ? driver.phoneE164 : null, paymentStatus: String(data.paymentStatus ?? 'not_recorded'), paymentMethod: String(data.paymentMethod ?? '—'), commissionPaise: Number(commission.totalPaise ?? 0), startOdometerKm: typeof data.startOdometerKm === 'number' ? data.startOdometerKm : null, endOdometerKm: typeof data.endOdometerKm === 'number' ? data.endOdometerKm : null, arrivalConfirmedAtMs: toEpochMs(data.arrivalConfirmedAtMs), waitingStartedAtMs: toEpochMs(data.waitingStartedAtMs), pickupWaitingMinutes: typeof data.pickupWaitingMinutes === 'number' ? data.pickupWaitingMinutes : null, pickupWaitFreeMinutes: Number.isFinite(Number(pricing.includedWaitMinutes)) ? Number(pricing.includedWaitMinutes) : 10, pickupWaitRatePaise: Number.isFinite(Number(pricing.waitChargePerMinutePaise)) ? Number(pricing.waitChargePerMinutePaise) : 200 };
}

function PickupWaitStatus({ booking }: { booking: Booking }) {
  const [now, setNow] = useState(0);
  const waitStartedAt = booking.waitingStartedAtMs ?? booking.arrivalConfirmedAtMs;
  const isWaiting = booking.status === 'driver_arrived' && waitStartedAt !== null;
  useEffect(() => {
    if (!isWaiting) return undefined;
    const initial = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [isWaiting]);

  const elapsed = waitStartedAt === null ? 0 : Math.max(0, now - waitStartedAt);
  const totalMinutes = booking.pickupWaitingMinutes ?? Math.ceil(elapsed / 60_000);
  const paidMinutes = Math.max(0, totalMinutes - booking.pickupWaitFreeMinutes);
  const waitingPaise = paidMinutes * booking.pickupWaitRatePaise;
  const taxPaise = Math.round(waitingPaise * 0.05);
  const freeRemainingSeconds = Math.max(0, (booking.pickupWaitFreeMinutes * 60_000 - elapsed) / 1_000);
  const clock = `${String(Math.floor(Math.ceil(freeRemainingSeconds) / 60)).padStart(2, '0')}:${String(Math.ceil(freeRemainingSeconds) % 60).padStart(2, '0')}`;
  const scheduledStartPending = waitStartedAt !== null && now < waitStartedAt;

  return <div className="mt-3 rounded-xl border border-line bg-surface-muted p-3 text-sm">
    <p className="font-semibold">Pickup waiting · {booking.arrivalConfirmedAtMs === null ? 'awaiting driver arrival' : `arrived ${stamp(booking.arrivalConfirmedAtMs)}`}</p>
    {booking.arrivalConfirmedAtMs === null
      ? <p className="mt-1 text-xs text-ink-muted">No wait charge before driver arrival. Saved policy: {booking.pickupWaitFreeMinutes} free min, then {formatINR(booking.pickupWaitRatePaise)}/min + GST.</p>
      : isWaiting && scheduledStartPending
        ? <p className="mt-1 text-xs text-ink-muted">Early arrival · timer begins at the scheduled pickup time.</p>
        : isWaiting && totalMinutes <= booking.pickupWaitFreeMinutes
          ? <p className="mt-1 text-xs text-ink-muted">Free wait remaining · {clock} · then {formatINR(booking.pickupWaitRatePaise)} per started min.</p>
          : <p className="mt-1 text-xs text-ink-muted">{totalMinutes} min total · {paidMinutes} paid · waiting {formatINR(waitingPaise)} + GST {formatINR(taxPaise)}{isWaiting ? ' · live estimate until start OTP' : ''}</p>}
  </div>;
}

export default function BookingsPage() {
  const { reviewer, checked } = useReviewerSession();
  const [state, setState] = useState<State>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string; error?: boolean } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [recentLimit, setRecentLimit] = useState(10);
  const [queueLimit, setQueueLimit] = useState(5);
  const loaded = state && !('error' in state) ? state.bookings : [];
  const waiting = loaded.filter((b) => !b.archived && ['requested', 'searching_driver'].includes(b.status));
  const recent = loaded.filter((b) => !['requested', 'searching_driver'].includes(b.status) &&
    (showArchived || !b.archived) && [b.id, b.reference, b.pickup, b.destination, b.driverName, b.driverPhone]
      .some((value) => (value ?? '').toLowerCase().includes(search.trim().toLowerCase())));

  useEffect(() => {
    const db = firebaseClients().firestore;
    let bookings: Booking[] = [];
    let drivers: Driver[] = [];
    let commissionPayments: Record<string, CommissionPayment> = {};
    const done = new Set<string>();
    let failed = false;
    const update = (source: string) => { done.add(source); if (!failed && done.size === 3) setState({ bookings, drivers, commissionPayments }); };
    const fail = (error: Error) => { failed = true; setState({ error: error.message }); };
    const stopBookings = onSnapshot(query(collection(db, COLLECTIONS.bookings), orderBy('createdAtMs', 'desc'), limit(100)), (snap) => {
      bookings = snap.docs.map((doc) => readBooking(doc.id, doc.data())); update('bookings');
    }, fail);
    const stopDrivers = onSnapshot(query(collection(db, COLLECTIONS.driverProfiles), where('availabilityState', '==', 'online'), where('verificationStatus', '==', 'approved')), (snap) => {
      drivers = snap.docs.map((doc) => { const data = doc.data(); return { uid: doc.id, name: String(data.fullName ?? 'Driver'), phone: String(data.phoneE164 ?? ''), zoneId: String(data.zoneId ?? ''), services: Array.isArray(data.serviceTypeIds) ? data.serviceTypeIds.map(String) : [] }; }); update('drivers');
    }, fail);
    const stopCommissionPayments = onSnapshot(query(collectionGroup(db, SUBCOLLECTIONS.driverDues), orderBy('createdAtMs', 'desc'), limit(500)), (snap) => {
      commissionPayments = Object.fromEntries(snap.docs.flatMap((due) => {
        const data = due.data();
        if (data.kind !== 'commission' || typeof data.bookingId !== 'string') return [];
        return [[data.bookingId, { status: String(data.status ?? 'unknown'), method: typeof data.method === 'string' ? data.method : null, reference: typeof data.reference === 'string' ? data.reference : null }]];
      })); update('payments');
    }, fail);
    return () => { stopBookings(); stopDrivers(); stopCommissionPayments(); };
  }, []);



  async function assign(booking: Booking, drivers: Driver[]) {
    const driverUid = selected[booking.id];
    const why = reason[booking.id]?.trim() || 'Admin selected this online driver for the booking.';
    if (!driverUid) { setNotice({ id: booking.id, text: 'Choose a driver first.', error: true }); return; }
    const driver = drivers.find((item) => item.uid === driverUid);
    if (!driver) { setNotice({ id: booking.id, text: 'That driver is no longer online. Refresh and choose again.', error: true }); return; }
    setBusy(booking.id); setNotice(null);
    try {
      await callFunction(firebaseClients(), 'manualAssign', { bookingId: booking.id, driverUid, reason: why });
      setNotice({ id: booking.id, text: `Offer sent to ${driver.name}. They must accept it in the driver app.` });
    } catch (error) { setNotice({ id: booking.id, text: describe(error), error: true }); }
    finally { setBusy(null); }
  }

  async function manageBooking(booking: Booking, action: 'cancel' | 'archive') {
    const prompt = action === 'cancel'
      ? `Cancel ${booking.reference}? This is allowed only before a trip starts; the customer and assigned driver will be notified.`
      : `Archive ${booking.reference}? This only hides it from the default list; payments and audit history stay intact.`;
    const reasonText = window.prompt(`${prompt}\n\nEnter a reason (minimum 8 characters):`);
    if (!reasonText || reasonText.trim().length < 8) return;
    setBusy(booking.id); setNotice(null);
    try {
      const result = await callFunction<{ bookingId: string; action: 'cancel' | 'archive'; reason: string }, { bookingId: string; action: 'cancel' | 'archive'; auditLogId: string }>(firebaseClients(), 'adminManageBooking', { bookingId: booking.id, action, reason: reasonText.trim() });
      setNotice({ id: booking.id, text: `${action === 'cancel' ? 'Booking cancelled' : 'Booking archived'} · audit ${result.auditLogId}.` });
    } catch (error) {
      setNotice({ id: booking.id, text: describe(error), error: true });
    } finally { setBusy(null); }
  }

  return <main className="flex-1">
    <StaffGate checked={checked} reviewer={reviewer} claim="admin" signInHeading="Administrator sign-in required" signInBlurb="Sign in with the DrivX administrator account. Customer and driver accounts use phone OTP in their own apps.">
      {(signedIn) => <>
        <ConsoleHeader title="Bookings & dispatch" blurb="Every approved, online driver receives the booking offer. Admin can also send it directly to any online driver; the first to accept gets the trip." reviewer={signedIn} links={[{ href: '/', label: 'Overview' }, { href: '/bookings', label: 'Bookings & dispatch' }, { href: '/verification', label: 'Driver reviews' }, { href: '/dues', label: 'Earnings & dues' }, { href: '/pricing', label: 'Fare settings' }]} />
        <div className="console-content mx-auto w-full max-w-6xl px-5 py-8 sm:px-8">
          {state && !('error' in state) ? <section className="mb-6 rounded-2xl border border-line bg-surface p-5"><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold">Approved drivers online</h2><p className="text-sm text-ink-muted">Every approved, online, duty-ready driver can receive all customer-car chauffeur offers. Active trips and unpaid dues still block another offer.</p></div><span className="rounded-full bg-info-soft px-3 py-1 text-sm font-semibold">{state.drivers.length} online</span></div>{state.drivers.length ? <details className="mt-4"><summary className="cursor-pointer text-sm font-semibold text-badge-info">Show online drivers</summary><div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{state.drivers.map((driver) => <div key={driver.uid} className="rounded-xl bg-surface-muted p-3 text-sm"><p className="font-semibold">{driver.name}{driver.phone ? ` · ${driver.phone}` : ''}</p><p className="mt-1 text-xs text-ink-muted">Profile zone: {driver.zoneId || 'not set'} · Service preference: {driver.services.join(', ') || 'all DrivX chauffeur services'}</p></div>)}</div></details> : <p className="mt-4 text-sm text-ink-muted">No approved driver currently has Online status. They must be approved, clear dues, accept duty terms and turn on duty with location enabled.</p>}</section> : null}
          {state === null ? <div className="rounded-2xl border border-line bg-surface p-8 text-sm text-ink-muted">Loading live bookings and drivers…</div> : 'error' in state ? <div role="alert" className="rounded-xl border border-danger/30 bg-danger-soft p-5 text-sm text-badge-danger">Could not read dispatch data: {state.error}</div> : state.bookings.length === 0 ? <section className="rounded-2xl border border-line bg-surface px-6 py-16 text-center"><p className="text-lg font-semibold">No bookings yet</p><p className="mt-2 text-sm text-ink-muted">New customer requests and completed trips appear here in real time.</p></section> : <div className="space-y-8"><section><div className="mb-4"><h2 className="text-lg font-bold">Waiting for a driver</h2><p className="text-sm text-ink-muted">Bookings stay here until a driver accepts. Manual dispatch sends an offer; the driver still confirms it.</p></div><div className="space-y-5">{waiting.slice(0, queueLimit).map((booking) => {
            const eligible = state.drivers;
            return <article key={booking.id} className="rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h3 className="text-lg font-bold">{booking.reference}</h3><span className="rounded-full bg-warning-soft px-2.5 py-1 text-xs font-medium capitalize text-badge-warning">{booking.status.replaceAll('_', ' ')}</span></div><p className="mt-1 text-sm text-ink-faint">ID {booking.id} · Received {stamp(booking.createdAt)}</p></div><p className="text-xl font-bold">{formatINR(booking.amount)}</p></div>
              <div className="mt-5 grid gap-3 sm:grid-cols-2"><div className="rounded-xl bg-surface-muted p-3"><p className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Pickup</p><p className="mt-1 text-sm">{booking.pickup}</p></div><div className="rounded-xl bg-surface-muted p-3"><p className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Destination</p><p className="mt-1 text-sm">{booking.destination}</p></div></div>
              <div className="mt-5 grid gap-3 lg:grid-cols-[1fr_1fr_auto] lg:items-end"><label className="text-sm font-medium">Online drivers<select value={selected[booking.id] ?? ''} onChange={(event) => setSelected((prev) => ({ ...prev, [booking.id]: event.target.value }))} className="mt-1.5 w-full rounded-control border border-line bg-surface px-3 py-2.5 font-normal"><option value="">{eligible.length ? 'Choose an online driver' : 'No approved driver online'}</option>{state.drivers.map((driver) => <option key={driver.uid} value={driver.uid}>{driver.name}{driver.phone ? ` · ${driver.phone}` : ''} · Online</option>)}</select></label><label className="text-sm font-medium">Dispatch note<input value={reason[booking.id] ?? ''} onChange={(event) => setReason((prev) => ({ ...prev, [booking.id]: event.target.value }))} placeholder="Optional dispatch note" maxLength={400} className="mt-1.5 w-full rounded-control border border-line bg-surface px-3 py-2.5 font-normal" /></label><button type="button" disabled={!eligible.length || busy === booking.id} onClick={() => void assign(booking, state.drivers)} className="rounded-control bg-surface-brand px-5 py-2.5 font-semibold text-ink-on-brand disabled:cursor-not-allowed disabled:opacity-50">{busy === booking.id ? 'Sending…' : 'Send offer'}</button></div>
              <button type="button" disabled={busy === booking.id} onClick={() => void manageBooking(booking, 'cancel')} className="mt-3 rounded-control border border-danger px-4 py-2 text-sm font-semibold text-badge-danger disabled:opacity-50">Cancel booking</button>
              {notice?.id === booking.id ? <p role={notice.error ? 'alert' : 'status'} className={`mt-3 text-sm ${notice.error ? 'text-badge-danger' : 'text-badge-success'}`}>{notice.text}</p> : null}
            </article>;
          })}{waiting.length > queueLimit ? <button className="console-button" onClick={() => setQueueLimit((n) => n + 5)}>Show more waiting</button> : null}{waiting.length === 0 ? <div className="rounded-2xl border border-line bg-surface px-6 py-8 text-sm text-ink-muted">No bookings are waiting for a driver.</div> : null}</div></section><section><div className="mb-4 flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-lg font-bold">Other recent bookings · live</h2><p className="text-sm text-ink-muted">Assigned, active and completed bookings from the latest 100. Refreshes automatically as trip and payment status change.</p></div><button type="button" onClick={() => setShowArchived((value) => !value)} className="rounded-control border border-line px-3 py-2 text-sm font-medium">{showArchived ? 'Hide archived' : `Show archived (${state.bookings.filter((booking) => booking.archived).length})`}</button></div><input className="console-search-input mb-3" aria-label="Search recent bookings" placeholder="Search reference, location or driver" value={search} onChange={(e) => { setSearch(e.target.value); setRecentLimit(10); }} /><div className="space-y-3">{recent.slice(0, recentLimit).map((booking) => { const commissionPayment = state.commissionPayments[booking.id]; return <details key={`live-${booking.id}`} className="rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-5"><summary className="cursor-pointer text-sm font-semibold text-badge-info">Booking details</summary><div className="mt-3 flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold">{booking.reference}</h3><span className="rounded-full bg-info-soft px-2.5 py-1 text-xs font-medium capitalize text-badge-info">{booking.status.replaceAll('_', ' ')}</span>{booking.archived ? <span className="rounded-full bg-surface-muted px-2.5 py-1 text-xs">Archived</span> : null}</div><p className="mt-1 break-all text-xs text-ink-faint">Booking ID: {booking.id}</p></div><div className="text-right"><p className="font-bold">{formatINR(booking.amount)}</p><p className="text-xs text-ink-muted">{stamp(booking.createdAt)}</p></div></div><div className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><p><span className="text-ink-muted">Pickup:</span> {booking.pickup}</p><p><span className="text-ink-muted">Drop:</span> {booking.destination}</p><p><span className="text-ink-muted">Driver:</span> {booking.driverName ?? booking.driverUid ?? 'Not assigned'}{booking.driverPhone ? ` · ${booking.driverPhone}` : ''}</p><p><span className="text-ink-muted">Customer fare payment:</span> {booking.paymentStatus.replaceAll('_', ' ')} · {booking.paymentMethod}</p><p><span className="text-ink-muted">Driver commission:</span> {booking.commissionPaise ? `${formatINR(booking.commissionPaise)} · ${commissionPayment ? `${commissionPayment.status}${commissionPayment.method ? ` via ${commissionPayment.method}` : ''}${commissionPayment.reference ? ` · Ref ${commissionPayment.reference}` : ''}` : booking.status === 'completed' ? 'Ledger pending' : 'Created on completion'}` : booking.status === 'completed' ? 'Ledger pending' : 'Calculated on completion'}</p><p><span className="text-ink-muted">Odometer:</span> {booking.startOdometerKm ?? '—'} km → {booking.endOdometerKm ?? '—'} km</p></div>{booking.driverUid ? <PickupWaitStatus booking={booking} /> : null}<div className="mt-4 flex flex-wrap gap-2">{!booking.archived && ['requested', 'searching_driver', 'assigned', 'driver_en_route', 'driver_arrived'].includes(booking.status) ? <button type="button" disabled={busy === booking.id} onClick={() => void manageBooking(booking, 'cancel')} className="rounded-control border border-danger px-3 py-2 text-sm font-semibold text-badge-danger disabled:opacity-50">Cancel before trip starts</button> : null}{!booking.archived && ['cancelled', 'completed'].includes(booking.status) ? <button type="button" disabled={busy === booking.id} onClick={() => void manageBooking(booking, 'archive')} className="rounded-control border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50">Archive record</button> : null}</div>{notice?.id === booking.id ? <p role={notice.error ? 'alert' : 'status'} className={`mt-3 text-sm ${notice.error ? 'text-badge-danger' : 'text-badge-success'}`}>{notice.text}</p> : null}</details>; })}{!recent.length ? <p className="console-empty">No matching bookings.</p> : null}{recent.length > recentLimit ? <button className="console-button" onClick={() => setRecentLimit((n) => n + 10)}>Show more bookings</button> : null}</div></section></div>}
        </div>
      </>}
    </StaffGate>
  </main>;
}
