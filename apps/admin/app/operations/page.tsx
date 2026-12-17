'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { formatINR } from '@drivx/domain';
import { callFunction } from '@drivx/firebase-client';
import { firebaseClients } from '../../lib/firebase';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession } from '../../lib/staff-session';
import { BarSeries } from '../../components/ConsoleCharts';

type BookingRow = {
  id: string; reference: string; status: string; pickup: string; destination: string;
  updatedAtMs: number | null; ageMinutes: number | null; serviceType: string;
};
type WaitRow = {
  id: string; reference: string; pickup: string; driverName: string; arrivalConfirmedAtMs: number | null;
  waitingStartedAtMs: number | null; pickupWaitingMinutes: number | null; freeMinutes: number; ratePaise: number;
};
type AssignmentRow = {
  id: string; bookingId: string; reference: string; driverName: string; status: string; strategy: string;
  offeredAtMs: number | null; respondedAtMs: number | null; updatedAtMs: number | null;
  expiresAtMs: number | null; declineReason: string;
};
type DeliverySide = { pdfStatus: string; emailStatus: string; whatsappStatus: string };
type InvoiceRow = {
  bookingId: string; reference: string; completedAtMs: number | null; pdfStatus: string;
  customer: DeliverySide; driver: DeliverySide;
};
type TicketRow = {
  id: string; subject: string; status: string; priority: string; channel: string; forRole: string;
  bookingReference: string; updatedAtMs: number | null;
};
type WhatsAppRow = {
  id: string; bookingId: string; reference: string; side: string; state: string; status: string;
  updatedAtMs: number; errorCode: string;
};
type MonitorData = {
  sampledAtMs: number; unassignedBookings: BookingRow[]; pickupWaits: WaitRow[];
  assignmentEvents: AssignmentRow[]; invoices: InvoiceRow[]; supportTickets: TicketRow[]; whatsappEvents: WhatsAppRow[];
};
type View = { data: MonitorData; receivedAtMs: number } | null;

const attentionStatuses = new Set(['failed', 'expired', 'declined', 'awaiting_approved_template']);
const deliveryFailure = (value: string) => value === 'failed' || value === 'awaiting_approved_template';
const readable = (value: string) => value.replaceAll('_', ' ');

function StatusBadge({ value }: { value: string }) {
  const tone = attentionStatuses.has(value)
    ? 'bg-danger-soft text-badge-danger'
    : value === 'sent' || value === 'accepted' || value === 'ready'
      ? 'bg-success-soft text-badge-success'
      : value === 'offered' || value === 'pending' || value === 'sending'
        ? 'bg-warning-soft text-badge-warning'
        : 'bg-surface-muted text-ink-muted';
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold capitalize ${tone}`}>{readable(value)}</span>;
}

function Panel({ title, detail, href, linkLabel, children }: {
  title: string; detail: string; href?: string; linkLabel?: string; children: ReactNode;
}) {
  return <section className="min-w-0 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-base font-extrabold text-ink">{title}</h2><p className="mt-1 text-xs leading-5 text-ink-muted">{detail}</p></div>
      {href && linkLabel ? <Link href={href} className="shrink-0 rounded-lg border border-line px-3 py-2 text-xs font-bold text-accent transition hover:bg-accent-soft">{linkLabel} →</Link> : null}
    </div>
    {children}
  </section>;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-ink-muted">{children}</p>;
}

function OperationsMonitor() {
  const [view, setView] = useState<View>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const refreshRef = useRef<(() => void) | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [section, setSection] = useState<'dispatch' | 'waiting' | 'delivery' | 'support'>('dispatch');

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      if (active) setLoading(true);
      try {
        const data = await callFunction<Record<string, never>, MonitorData>(firebaseClients(), 'getOperationsMonitor', {});
        if (!active) return;
        setView({ data, receivedAtMs: Date.now() });
        setError(null);
      } catch (caught) {
        if (active) setError(describe(caught));
      } finally {
        inFlight = false;
        if (active) setLoading(false);
      }
    };
    refreshRef.current = () => { void refresh(); };
    void refresh();
    const poll = setInterval(() => { void refresh(); }, 30_000);
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      active = false;
      clearInterval(poll);
      clearInterval(clock);
      refreshRef.current = null;
    };
  }, []);

  const data = view?.data;
  const assignmentResponses = data?.assignmentEvents.filter((row) => row.status === 'accepted' || row.status === 'declined' || row.status === 'expired') ?? [];
  const deliveryIssues = [
    ...(data?.whatsappEvents.filter((row) => deliveryFailure(row.status)) ?? []),
    ...(data?.invoices.flatMap((row) => [row.customer, row.driver]).filter((side) => deliveryFailure(side.emailStatus) || deliveryFailure(side.whatsappStatus) || deliveryFailure(side.pdfStatus)) ?? []),
  ].length;
  const projectedWaitPaise = data?.pickupWaits.reduce((total, row) => {
    if (row.waitingStartedAtMs === null) return total;
    const elapsed = Math.max(0, now - row.waitingStartedAtMs);
    const paidMinutes = Math.max(0, Math.ceil((elapsed - row.freeMinutes * 60_000) / 60_000));
    return total + paidMinutes * row.ratePaise;
  }, 0) ?? 0;
  const metrics = [
    { label: 'Bookings without a driver', value: data?.unassignedBookings.length ?? '—', note: 'Requested or searching', mark: '↗', tone: 'text-accent', tint: 'bg-accent-soft' },
    { label: 'Driver responses', value: data ? assignmentResponses.length : '—', note: 'Accepted, declined or expired · 7 days', mark: '✓', tone: 'text-ink', tint: 'bg-surface-muted' },
    { label: 'Pickup waits', value: data?.pickupWaits.length ?? '—', note: `${formatINR(projectedWaitPaise)} live estimate`, mark: '◷', tone: 'text-warning', tint: 'bg-warning-soft' },
    { label: 'Delivery issues', value: data ? deliveryIssues : '—', note: 'WhatsApp, email or PDF failures', mark: '⇧', tone: deliveryIssues ? 'text-danger' : 'text-success', tint: deliveryIssues ? 'bg-danger-soft' : 'bg-success-soft' },
    { label: 'Open support tickets', value: data?.supportTickets.length ?? '—', note: 'App and WhatsApp inbox', mark: '✉', tone: 'text-ink', tint: 'bg-surface-muted' },
  ];

  return <>
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div><p className="text-sm font-bold uppercase tracking-[0.14em] text-accent">Live operations</p><p className="mt-1 max-w-2xl text-sm leading-6 text-ink-muted">Dispatch, pickup waiting, delivery and support refresh every 30 seconds.</p></div>
      <div className="flex items-center gap-3">
        {view ? <span className="text-xs text-ink-faint">Updated {stamp(view.receivedAtMs)}</span> : null}
        <button type="button" onClick={() => refreshRef.current?.()} disabled={loading} className="rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-ink-on-brand shadow-sm transition hover:bg-accent-pressed disabled:opacity-60">{loading ? 'Refreshing…' : 'Refresh now'}</button>
      </div>
    </div>

    {error ? <div role="alert" className="mb-5 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-badge-danger">Could not refresh monitor: {error}{data ? ' Showing the last successful snapshot.' : ''}</div> : null}
    {!data ? <div className="rounded-2xl border border-line bg-surface p-8 text-sm text-ink-muted">{loading ? 'Loading operations data…' : 'No operations data is available yet.'}</div> : <>
      <section aria-label="Operations summary" className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {metrics.map((metric) => <article key={metric.label} className="rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-5"><div className="flex items-start justify-between gap-3"><p className="text-xs font-bold leading-5 text-ink-muted">{metric.label}</p><span className={`flex h-9 w-9 items-center justify-center rounded-xl ${metric.tint} text-lg font-bold ${metric.tone}`}>{metric.mark}</span></div><p className="mt-4 text-3xl font-extrabold tracking-tight text-ink">{metric.value}</p><p className="mt-1 text-[11px] leading-4 text-ink-faint">{metric.note}</p></article>)}
      </section>

      <div className="console-section-tabs" aria-label="Operations sections">
        {([['dispatch', 'Dispatch'], ['waiting', 'Pickup waiting'], ['delivery', 'Delivery'], ['support', 'Support']] as const).map(([key, label]) =>
          <button type="button" key={key} aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>)}
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        {section === 'dispatch' ? <>
        <Panel title="Needs a driver" detail="Open requests with no assigned driver. Older requests appear first." href="/bookings" linkLabel="Open dispatch">
          {data.unassignedBookings.length === 0 ? <Empty>All current requests have a driver.</Empty> : <div className="space-y-2">{data.unassignedBookings.slice(0, 8).map((row) => <div key={row.id} className="flex min-w-0 items-start justify-between gap-3 rounded-xl border border-line bg-surface-muted/50 p-3"><div className="min-w-0"><p className="truncate text-sm font-bold text-ink">{row.reference} <span className="font-normal text-ink-muted">· {readable(row.serviceType)}</span></p><p className="mt-1 truncate text-xs text-ink-muted">{row.pickup} → {row.destination}</p></div><div className="shrink-0 text-right"><StatusBadge value={row.status} /><p className={`mt-1 text-[11px] ${row.ageMinutes !== null && row.ageMinutes >= 10 ? 'font-bold text-danger' : 'text-ink-faint'}`}>{row.ageMinutes === null ? 'Age unavailable' : `${row.ageMinutes} min open`}</p></div></div>)}</div>}
        </Panel>

        <Panel title="Driver response timeline" detail="Offer responses and timeouts from the last 7 days. No customer or driver phone numbers are shown." href="/bookings" linkLabel="Review bookings">
          {assignmentResponses.length === 0 ? <Empty>No offer responses or timeouts in the last 7 days.</Empty> : <div className="space-y-2">{assignmentResponses.slice(0, 8).map((row) => <div key={row.id} className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-line p-3"><div className="min-w-0"><p className="truncate text-sm font-bold text-ink">{row.driverName} <span className="font-normal text-ink-muted">· {row.reference}</span></p><p className="mt-1 truncate text-xs capitalize text-ink-faint">{readable(row.strategy)}{row.declineReason ? ` · ${row.declineReason}` : ''}</p></div><div className="shrink-0 text-right"><StatusBadge value={row.status} /><p className="mt-1 text-[11px] text-ink-faint">{stamp(row.respondedAtMs ?? row.updatedAtMs)}</p></div></div>)}</div>}
        </Panel>

        <Panel title="Driver response outcomes" detail="Recorded offer outcomes in the last 7 days.">
          <BarSeries label="Driver offer outcomes" rows={['accepted', 'declined', 'expired'].map((status) => ({
            label: readable(status), value: assignmentResponses.filter((row) => row.status === status).length,
          }))} />
        </Panel>
        </> : null}
        {section === 'waiting' ? <Panel title="Pickup waiting" detail="Live charge estimate uses the waiting rule saved with each confirmed booking. It stops when the trip starts." href="/bookings" linkLabel="Open booking details">
          {data.pickupWaits.length === 0 ? <Empty>No driver is currently marked as arrived and waiting.</Empty> : <div className="space-y-2">{data.pickupWaits.slice(0, 8).map((row) => {
            const elapsedMs = row.waitingStartedAtMs === null ? 0 : Math.max(0, now - row.waitingStartedAtMs);
            const totalMinutes = row.pickupWaitingMinutes ?? Math.ceil(elapsedMs / 60_000);
            const paidMinutes = Math.max(0, Math.ceil((elapsedMs - row.freeMinutes * 60_000) / 60_000));
            const chargePaise = row.pickupWaitingMinutes === null ? paidMinutes * row.ratePaise : Math.max(0, row.pickupWaitingMinutes - row.freeMinutes) * row.ratePaise;
            const freeLeftMs = Math.max(0, row.freeMinutes * 60_000 - elapsedMs);
            const countdown = `${String(Math.floor(freeLeftMs / 60_000)).padStart(2, '0')}:${String(Math.floor((freeLeftMs % 60_000) / 1_000)).padStart(2, '0')}`;
            return <div key={row.id} className="rounded-xl border border-line bg-surface-muted/50 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-sm font-bold text-ink">{row.reference} <span className="font-normal text-ink-muted">· {row.driverName}</span></p><p className="mt-1 truncate text-xs text-ink-muted">Pickup: {row.pickup}</p><p className="mt-1 text-[11px] text-ink-faint">Driver arrived {stamp(row.arrivalConfirmedAtMs)}</p></div><p className="text-sm font-extrabold text-ink">{formatINR(chargePaise)}</p></div><div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs"><span className="text-ink-muted">{totalMinutes} min elapsed · {paidMinutes} chargeable · {formatINR(row.ratePaise)}/started min</span><span className={`font-bold ${freeLeftMs > 0 || paidMinutes === 0 ? 'text-success' : 'text-warning'}`}>{freeLeftMs > 0 ? `${countdown} free` : paidMinutes === 0 ? 'Free wait complete' : 'Paid waiting'}</span></div></div>;
          })}</div>}
        </Panel>

        : null}
        {section === 'delivery' ? <Panel title="WhatsApp and invoice delivery" detail="Recent lifecycle messages and the separate customer/driver trip PDFs. Delivery errors are highlighted." href="/invoices" linkLabel="Open invoices">
          <div className="space-y-5">
            <div><p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-faint">WhatsApp trip updates · 7 days</p>{data.whatsappEvents.length === 0 ? <Empty>No trip update delivery events in the last 7 days.</Empty> : <div className="space-y-2">{data.whatsappEvents.slice(0, 5).map((row) => <div key={row.id} className="flex items-center justify-between gap-3 rounded-xl border border-line p-3"><div className="min-w-0"><p className="truncate text-sm font-bold capitalize text-ink">{row.reference} · {readable(row.side)} {row.state}</p><p className="mt-1 text-[11px] text-ink-faint">{stamp(row.updatedAtMs)}{row.errorCode ? ` · ${row.errorCode}` : ''}</p></div><StatusBadge value={row.status} /></div>)}</div>}</div>
            <div><p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-faint">Completed trip invoices · 30 days</p>{data.invoices.length === 0 ? <Empty>No invoice records in the last 30 days.</Empty> : <div className="space-y-2">{data.invoices.slice(0, 5).map((row) => <div key={row.bookingId} className="rounded-xl border border-line p-3"><div className="mb-2 flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-bold text-ink">{row.reference}</p><span className="text-[11px] text-ink-faint">{stamp(row.completedAtMs)}</span></div><div className="grid gap-2 sm:grid-cols-2">{(['customer', 'driver'] as const).map((side) => <div key={side} className="rounded-lg bg-surface-muted/60 p-2.5"><p className="mb-2 text-[11px] font-bold capitalize text-ink">{side} PDF</p><div className="flex flex-wrap gap-1.5"><StatusBadge value={row[side].pdfStatus} /><StatusBadge value={row[side].emailStatus} /><StatusBadge value={row[side].whatsappStatus} /></div></div>)}</div></div>)}</div>}</div>
          </div>
        </Panel>

        : null}
        {section === 'support' ? <Panel title="Open support tickets" detail="One queue for app and WhatsApp conversations; replies and assignment remain in the Support inbox." href="/support" linkLabel="Open support inbox">
          {data.supportTickets.length === 0 ? <Empty>No support tickets are waiting.</Empty> : <div className="space-y-2">{data.supportTickets.slice(0, 8).map((row) => <div key={row.id} className="flex min-w-0 items-start justify-between gap-3 rounded-xl border border-line p-3"><div className="min-w-0"><p className="truncate text-sm font-bold text-ink">{row.subject}</p><p className="mt-1 truncate text-xs capitalize text-ink-muted">{row.channel} · {row.forRole}{row.bookingReference ? ` · ${row.bookingReference}` : ''} · {row.id.slice(0, 12)}</p></div><div className="shrink-0 text-right"><StatusBadge value={row.priority} /><p className="mt-1 text-[11px] capitalize text-ink-faint">{readable(row.status)} · {stamp(row.updatedAtMs)}</p></div></div>)}</div>}
        </Panel>
        : null}
      </div>
      <p className="mt-5 text-right text-[11px] text-ink-faint">Snapshot generated {stamp(data.sampledAtMs)} · updates every 30 seconds</p>
    </>}
  </>;
}

export default function OperationsPage() {
  const { reviewer, checked } = useReviewerSession();
  return <main className="flex-1">
    <StaffGate checked={checked} reviewer={reviewer} claim="staff" signInHeading="Staff sign-in" signInBlurb="The operations monitor contains limited booking, delivery, and support status data for DrivX staff.">
      {(signedIn) => <>
        <ConsoleHeader title="Operations monitor" blurb="Dispatch, trip waits, delivery status, and open support cases." reviewer={signedIn} links={[{ href: '/', label: 'Overview' }, { href: '/bookings', label: 'Bookings & dispatch' }, { href: '/operations', label: 'Operations monitor' }]} />
        <div className="console-content mx-auto w-full max-w-7xl px-5 py-7 sm:px-8 sm:py-8"><OperationsMonitor /></div>
      </>}
    </StaffGate>
  </main>;
}
