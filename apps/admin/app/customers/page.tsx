'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatINR } from '@drivx/domain';
import { callFunction } from '@drivx/firebase-client';
import { firebaseClients } from '../../lib/firebase';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession } from '../../lib/staff-session';

type Customer = {
  uid: string; phone: string; name: string; email: string; status: string; disabled: boolean;
  createdAtMs: number | null; lastSignInAtMs: number | null; hasDriver: boolean;
};
type Trip = {
  id: string; reference: string; status: string; service: string; pickup: string; destination: string;
  createdAtMs: number | null; scheduledForMs: number | null; driverUid: string; driverName: string;
  driverPhone: string; farePaise: number | null; taxPaise: number | null; paymentStatus: string;
};
type Directory = { items: Customer[]; nextCursor: string | null };
type Details = {
  customer: Customer; bookingCount: number; bookings: Trip[]; nextCursor: string | null;
  profile: { defaultPickup: string; preferredCarTypes: string[]; preferredTransmission: string; ratingAverage: number | null; ratingCount: number; privacy: { marketingOptIn: boolean; whatsappMarketingOptIn: boolean } };
};
type Deletions = {
  pending: { id: string; status: string; phone: string; phoneLast4: string; requestedAtMs: number | null; attempts: number; phase: string | null; code: string | null }[];
  completed: { id: string; status: string; phoneLast4: string | null; requestedAtMs: number | null; completedAtMs: number | null; retainedCategories: string[] }[];
};
const api = <T,>(payload: unknown) => callFunction<unknown, T>(firebaseClients(), 'manageAdminCustomers', payload);

export default function CustomersPage() {
  const { reviewer, checked } = useReviewerSession();
  const [tab, setTab] = useState<'directory' | 'deletions'>('directory');
  const [phone, setPhone] = useState('');
  const [search, setSearch] = useState('');
  const [directory, setDirectory] = useState<Directory>({ items: [], nextCursor: null });
  const [detail, setDetail] = useState<Details | null>(null);
  const [deletions, setDeletions] = useState<Deletions | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState('');

  const loadDirectory = useCallback(async (query: string, cursor?: string) => {
    setBusy(true); setError(null);
    try {
      const result = await api<Directory>({ action: 'list', ...(query ? { phone: query } : {}), ...(cursor ? { cursor } : {}) });
      setDirectory((old) => ({ items: cursor ? [...old.items, ...result.items] : result.items, nextCursor: result.nextCursor }));
    } catch (caught) { setError(describe(caught)); }
    finally { setBusy(false); }
  }, []);
  const loadDeletions = useCallback(async () => {
    setBusy(true); setError(null);
    try { setDeletions(await api<Deletions>({ action: 'deletions' })); }
    catch (caught) { setError(describe(caught)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    if (!reviewer?.admin) return;
    const timer = window.setTimeout(() => void loadDirectory(''), 0);
    return () => window.clearTimeout(timer);
  }, [reviewer?.admin, loadDirectory]);

  async function openCustomer(uid: string, cursor?: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await api<Details>({ action: 'detail', uid, ...(cursor ? { cursor } : {}) });
      setSelected(uid);
      setDetail((old) => cursor && old?.customer.uid === uid ? { ...result, bookings: [...old.bookings, ...result.bookings] } : result);
      if (!cursor) setReason('');
    } catch (caught) { setError(describe(caught)); }
    finally { setBusy(false); }
  }
  async function changeStatus() {
    if (!detail || reason.trim().length < 8) return;
    const status = detail.customer.disabled || detail.customer.status === 'suspended' ? 'active' : 'suspended';
    if (!window.confirm(status === 'active' ? 'Reactivate this account? Deleted accounts cannot be restored.' : 'Suspend this account and its sign-in?')) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api({ action: 'status', uid: detail.customer.uid, status, reason: reason.trim() });
      setNotice(status === 'active' ? 'Account reactivated.' : 'Account suspended.');
      setReason('');
      const result = await api<Details>({ action: 'detail', uid: detail.customer.uid });
      setDetail(result);
      setDirectory((old) => ({ ...old, items: old.items.map((item) => item.uid === result.customer.uid ? result.customer : item) }));
    } catch (caught) { setError(describe(caught)); }
    finally { setBusy(false); }
  }
  function switchTab(value: 'directory' | 'deletions') {
    setTab(value); setError(null); setNotice(null);
    if (value === 'deletions') void loadDeletions();
  }

  return <StaffGate checked={checked} reviewer={reviewer} claim="admin" signInHeading="Admin sign-in" signInBlurb="Customer records are available to administrators only.">
    {(signedIn) => <>
      <ConsoleHeader title="Customers & accounts" blurb="Search customers, review trip history and manage account access." reviewer={signedIn} links={[]} />
      <main className="console-content mx-auto w-full max-w-6xl px-5 py-7 sm:px-8">
        <div className="mb-5 flex flex-wrap gap-2">
          {(['directory', 'deletions'] as const).map((value) => <button key={value} type="button" onClick={() => switchTab(value)}
            className={`rounded-control px-4 py-2 text-sm font-bold ${tab === value ? 'bg-accent text-white' : 'border border-line bg-surface text-ink'}`}>
            {value === 'directory' ? 'Customer directory' : 'Deletion activity'}
          </button>)}
        </div>
        {error ? <p role="alert" className="mb-4 rounded-xl bg-danger-soft p-4 text-sm text-badge-danger">{error}</p> : null}
        {notice ? <p role="status" className="mb-4 rounded-xl bg-success-soft p-4 text-sm">{notice}</p> : null}
        {tab === 'directory' ? <>
          <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
            <h2 className="text-xl font-bold">Find a customer</h2>
            <p className="mt-1 text-sm text-ink-muted">Search by complete registered phone number. Accounts that never registered cannot be identified.</p>
            <form className="mt-4 flex flex-wrap gap-2" onSubmit={(event) => {
              event.preventDefault(); setSearch(phone.trim()); setDetail(null); setSelected(''); void loadDirectory(phone.trim());
            }}>
              <input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+91 phone number"
                aria-label="Registered phone number" className="min-h-11 flex-1 rounded-control border border-line bg-surface px-3" />
              <button disabled={busy} className="rounded-control bg-accent px-4 py-2 font-bold text-white">Search</button>
              <button type="button" disabled={busy} onClick={() => { setPhone(''); setSearch(''); setDetail(null); setSelected(''); void loadDirectory(''); }}
                className="rounded-control border border-line px-4 py-2 font-semibold">Clear</button>
            </form>
            <div className="mt-4 divide-y divide-line">
              {directory.items.map((customer) => <button key={customer.uid} type="button" disabled={busy} onClick={() => void openCustomer(customer.uid)}
                className={`grid w-full gap-1 py-3 text-left sm:grid-cols-[1fr_auto] ${selected === customer.uid ? 'text-accent' : ''}`}>
                <span><strong>{customer.name || 'Name not provided'}</strong> · {customer.phone}
                  <span className="mt-1 block text-xs text-ink-muted">Last sign-in {stamp(customer.lastSignInAtMs)}</span>
                </span>
                <span className="text-sm font-semibold">{customer.disabled ? 'Sign-in disabled' : customer.status.replaceAll('_', ' ')}</span>
              </button>)}
              {!directory.items.length ? <p className="py-5 text-sm text-ink-muted">{busy ? 'Loading…' : search ? 'No matching customer found.' : 'No customers on this page.'}</p> : null}
            </div>
            {directory.nextCursor ? <button disabled={busy} onClick={() => void loadDirectory(search, directory.nextCursor ?? undefined)}
              className="mt-3 rounded-control border border-line px-4 py-2 text-sm font-bold">Load more</button> : null}
          </section>
          {detail ? <section className="mt-5 rounded-2xl border border-line bg-surface p-5 shadow-card">
            <h2 className="text-xl font-bold">{detail.customer.name || 'Customer profile'}</h2>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {[
                ['Phone', detail.customer.phone], ['Email', detail.customer.email || 'Not provided'],
                ['Account ID', detail.customer.uid], ['Status', detail.customer.disabled ? 'Sign-in disabled' : detail.customer.status],
                ['Created', stamp(detail.customer.createdAtMs)], ['Last sign-in', stamp(detail.customer.lastSignInAtMs)],
                ['Bookings', String(detail.bookingCount)], ['Driver access', detail.customer.hasDriver ? 'Also a driver' : 'No'],
                ['Default pickup', detail.profile.defaultPickup || 'Not set'],
                ['Car preferences', detail.profile.preferredCarTypes.join(', ') || 'Not set'],
                ['Transmission', detail.profile.preferredTransmission || 'Not set'],
                ['Rating', detail.profile.ratingAverage === null ? 'No rating' : `${detail.profile.ratingAverage} (${detail.profile.ratingCount})`],
                ['Offers consent', detail.profile.privacy.marketingOptIn ? 'Enabled' : 'Off'],
                ['WhatsApp offers consent', detail.profile.privacy.whatsappMarketingOptIn ? 'Enabled' : 'Off'],
              ].map(([label, value]) => <div key={label} className="min-w-0 rounded-xl bg-surface-muted p-3">
                <dt className="text-xs text-ink-muted">{label}</dt><dd className="mt-1 break-words font-semibold">{value}</dd>
              </div>)}
            </dl>
            {detail.customer.status !== 'not_provisioned' ? <div className="mt-5 grid gap-2 rounded-xl border border-line p-4">
              <label className="text-sm font-semibold">Reason for account access change
                <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={400}
                  className="mt-2 min-h-11 w-full rounded-control border border-line px-3" placeholder="At least 8 characters" />
              </label>
              <button type="button" disabled={busy || reason.trim().length < 8} onClick={() => void changeStatus()}
                className="justify-self-start rounded-control border border-line px-4 py-2 font-bold disabled:opacity-50">
                {detail.customer.disabled || detail.customer.status === 'suspended' ? 'Reactivate suspended account' : 'Suspend account'}
              </button>
              <p className="text-xs text-ink-muted">This affects both roles if the phone has customer and driver access. Completed deletions cannot be reversed.</p>
            </div> : null}
            <h3 className="mt-6 text-lg font-bold">Booking history</h3>
            <div className="mt-3 divide-y divide-line">
              {detail.bookings.map((trip) => <article key={trip.id} className="grid gap-2 py-4 text-sm">
                <div className="flex flex-wrap justify-between gap-2"><strong>{trip.reference}</strong><span className="font-semibold">{trip.status.replaceAll('_', ' ')}</span></div>
                <p className="break-all text-xs text-ink-muted">Booking ID {trip.id} · {trip.service || 'Service unavailable'} · {stamp(trip.createdAtMs)}</p>
                <p><strong>Pickup</strong> {trip.pickup || 'Unavailable'} <span aria-hidden>→</span> <strong>Destination</strong> {trip.destination || 'Unavailable'}</p>
                <p>Driver · {trip.driverName || 'Not assigned'} {trip.driverPhone ? `· ${trip.driverPhone}` : ''}</p>
                {trip.driverUid ? <p className="break-all text-xs text-ink-muted">Driver ID {trip.driverUid}</p> : null}
                <p>Fare · {trip.farePaise === null ? 'Unavailable' : formatINR(trip.farePaise)} · GST {trip.taxPaise === null ? 'Unavailable' : formatINR(trip.taxPaise)} · {trip.paymentStatus || 'Payment status unavailable'}</p>
              </article>)}
              {!detail.bookings.length ? <p className="py-4 text-sm text-ink-muted">No booking records found.</p> : null}
            </div>
            {detail.nextCursor ? <button disabled={busy} onClick={() => void openCustomer(detail.customer.uid, detail.nextCursor ?? undefined)}
              className="rounded-control border border-line px-4 py-2 text-sm font-bold">More bookings</button> : null}
          </section> : null}
        </> : <section className="rounded-2xl border border-line bg-surface p-5 shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-bold">Deletion activity</h2>
            <button disabled={busy} onClick={() => void loadDeletions()} className="rounded-control border border-line px-4 py-2 text-sm font-bold">Refresh</button></div>
          <p className="mt-2 text-sm text-ink-muted">Confirmed requests are processed automatically. Issued invoices and required billing records are retained. Completed accounts cannot be reactivated.</p>
          <h3 className="mt-5 font-bold">Pending requests</h3>
          {deletions?.pending.map((item) => <div key={item.id} className="mt-2 rounded-xl bg-surface-muted p-3 text-sm">
            <strong>{item.phone || `•••• ${item.phoneLast4 || 'unknown'}`} · {item.status}</strong>
            <p className="text-xs text-ink-muted">{stamp(item.requestedAtMs)} · Attempts {item.attempts} · {item.phase || 'Queued'} {item.code || ''}</p>
          </div>)}
          {!deletions?.pending.length ? <p className="mt-2 text-sm text-ink-muted">{busy ? 'Loading…' : 'No pending requests.'}</p> : null}
          <h3 className="mt-5 font-bold">Completed deletions</h3>
          {deletions?.completed.map((item) => <div key={item.id} className="mt-2 rounded-xl bg-surface-muted p-3 text-sm">
            <strong>•••• {item.phoneLast4 || 'unknown'} · Complete</strong>
            <p className="text-xs text-ink-muted">{stamp(item.completedAtMs)} · Retained: {item.retainedCategories.join(', ').replaceAll('_', ' ')}</p>
          </div>)}
          {!deletions?.completed.length ? <p className="mt-2 text-sm text-ink-muted">No completed receipts available.</p> : null}
        </section>}
      </main>
    </>}
  </StaffGate>;
}
