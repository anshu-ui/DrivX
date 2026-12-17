'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { callFunction } from '@drivx/firebase-client';
import { formatINR } from '@drivx/domain';
import { firebaseClients } from '../lib/firebase';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession } from '../lib/staff-session';
import { loadLeaflet } from './DriverLiveLocation';

type Period = 'today' | '24h' | '7d';
type Counts = { opened: number; fare_shown: number; submitted: number; confirmed: number; submit_failed: number };
type Group = { key: string; counts: Counts };
type Conversion = { sampledAtMs: number; startMs: number; limited: boolean; counts: Counts; platforms: Group[]; services: Group[];
  failures: Array<{ code: string; count: number }> };
type Cell = { id: string; lat: number; lng: number; zone: string; bookings: number; online: number; pending: number; gap: number };
type Demand = { sampledAtMs: number; startMs: number; limited: boolean; cells: Cell[] };
type Due = { driverUid: string; dueId: string; kind: string; totalPaise: number; providerOrderId: string;
  providerOrderStatus: string; updatedAtMs: number | null; currentFeePaise: number | null };
type Failure = { id: string; driverUid: string; dueId: string; status: string; amountPaise: number; createdAtMs: number | null };
type Alert = { id: string; reason: string; status: string; driverUid: string; dueId: string;
  originalAmountPaise: number | null; gatewayAmountPaise: number | null; updatedAtMs: number | null };
type Recovery = { sampledAtMs: number; currentFeePaise: number; limited: boolean; dues: Due[]; failures: Failure[]; alerts: Alert[] };

const links = [
  { href: '/', label: 'Overview' }, { href: '/bookings', label: 'Bookings & dispatch' },
  { href: '/verification', label: 'Driver reviews' }, { href: '/dues', label: 'Earnings & dues' },
  { href: '/reports', label: 'Reports & growth' }, { href: '/pricing', label: 'Fare settings' },
  { href: '/rewards', label: 'Rewards & loyalty' },
];
const periods: Array<[Period, string]> = [['today', 'Today'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days']];

function useReport<T>(action: string, period?: Period) {
  const [result, setResult] = useState<{ key: string; data: T | null; error: string | null } | null>(null);
  const [revision, setRevision] = useState(0);
  const key = action + ':' + (period ?? '') + ':' + revision;
  useEffect(() => {
    let active = true;
    void callFunction<Record<string, unknown>, T>(firebaseClients(), action, period ? { period } : {})
      .then((data) => { if (active) setResult({ key, data, error: null }); })
      .catch((caught: unknown) => { if (active) setResult({ key, data: null, error: describe(caught) }); });
    return () => { active = false; };
  }, [action, period, key]);
  const current = result?.key === key ? result : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: !current, refresh: () => setRevision((n) => n + 1) };
}

function Frame({ title, blurb, admin = false, children }: {
  title: string; blurb: string; admin?: boolean; children: ReactNode;
}) {
  const { reviewer, checked } = useReviewerSession();
  return <main className="flex-1"><StaffGate checked={checked} reviewer={reviewer} claim={admin ? 'admin' : 'staff'}
    signInHeading={admin ? 'Administrator sign-in' : 'Staff sign-in'} signInBlurb="Sign in to view DrivX reports.">
    {(signedIn) => <><ConsoleHeader title={title} blurb={blurb} reviewer={signedIn} links={links} />
      <div className="console-content mx-auto w-full max-w-7xl space-y-5 px-5 py-7 sm:px-8">{children}</div></>}
  </StaffGate></main>;
}

function Controls({ period, setPeriod, loading, refresh }: {
  period?: Period; setPeriod?: (period: Period) => void; loading: boolean; refresh: () => void;
}) {
  return <div className="flex flex-wrap items-center justify-between gap-3">
    <div className="flex flex-wrap gap-2">{setPeriod && periods.map(([key, label]) =>
      <button key={key} type="button" aria-pressed={period === key} onClick={() => setPeriod(key)}
        className={`rounded-full border px-4 py-2 text-xs font-bold ${period === key ? 'border-accent bg-accent-soft text-accent' : 'border-line bg-surface text-ink-muted'}`}>{label}</button>)}</div>
    <button type="button" disabled={loading} onClick={refresh} className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-bold text-accent disabled:opacity-50">Refresh</button>
  </div>;
}
function Status({ loading, error }: { loading: boolean; error: string | null }) {
  return error ? <p role="alert" className="rounded-xl bg-danger-soft p-4 text-sm text-badge-danger">{error}</p>
    : loading ? <p role="status" className="text-sm text-ink-muted">Loading report…</p> : null;
}
function Panel({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return <section className="min-w-0 rounded-2xl border border-line bg-surface p-5 shadow-card sm:p-6">
    <h2 className="text-lg font-extrabold text-ink">{title}</h2><p className="mb-4 mt-1 text-sm leading-5 text-ink-muted">{detail}</p>{children}
  </section>;
}
function Stats({ items }: { items: Array<[string, number | string]> }) {
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{items.map(([label, value]) =>
    <article key={label} className="rounded-xl border border-line bg-surface p-4"><p className="text-xs font-semibold text-ink-muted">{label}</p>
      <p className="mt-2 text-2xl font-extrabold text-ink">{value}</p></article>)}</div>;
}

function AreaMap({ cells }: { cells: Cell[] }) {
  const element = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    let map: ReturnType<NonNullable<Window['L']>['map']> | null = null;
    void loadLeaflet().then((leaflet) => {
      if (disposed || !element.current) return;
      map = leaflet.map(element.current, { scrollWheelZoom: false });
      leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
      map.setView([28.6, 77.2], 10);
      const points: Array<[number, number]> = [];
      for (const cell of cells) {
        const point: [number, number] = [cell.lat, cell.lng];
        points.push(point);
        const color = cell.gap > 0 ? '#b91c1c' : cell.bookings > 0 ? '#2563eb' : '#15803d';
        leaflet.circleMarker(point, { radius: Math.min(22, 7 + Math.sqrt(cell.bookings + cell.online)), color: '#fff',
          weight: 2, fillColor: color, fillOpacity: 0.82 }).addTo(map)
          .bindTooltip(`Bookings ${cell.bookings} · waiting ${cell.pending} · online ${cell.online}`);
      }
      if (points.length) map.fitBounds(leaflet.latLngBounds(points), { padding: [35, 35], maxZoom: 13 });
      window.setTimeout(() => map?.invalidateSize(), 0);
    }).catch(() => { if (!disposed) setError('Map could not load. The area table remains available.'); });
    return () => { disposed = true; map?.remove(); };
  }, [cells]);
  return <>{error ? <p role="alert" className="text-sm text-badge-danger">{error}</p> : null}
    <div ref={element} aria-label="Coarse booking demand and online driver area map" className="h-80 w-full overflow-hidden rounded-xl border border-line bg-surface-muted" /></>;
}

export function DemandReport() {
  return <Frame title="Smart demand map" blurb="Booking demand by area and current driver availability."><DemandContent /></Frame>;
}
function DemandContent() {
  const [period, setPeriod] = useState<Period>('today');
  const report = useReport<Demand>('getDemandMap', period);
  const cells = report.data?.cells ?? [];
  const sum = (key: 'bookings' | 'online' | 'pending') => cells.reduce((n, cell) => n + cell[key], 0);
  return <>
    <Controls period={period} setPeriod={setPeriod} loading={report.loading} refresh={report.refresh} />
    <Status loading={report.loading} error={report.error} />
    {report.data && <><Stats items={[[ 'Bookings in period', sum('bookings') ], ['Waiting now', sum('pending')],
      ['Online now', sum('online')], ['Areas with shortage', cells.filter((cell) => cell.gap > 0).length]]} />
      <Panel title="Area map" detail="Each marker covers an approximately 5 km grid cell. Red marks areas with more unassigned requests than online drivers. Blue marks booking demand. Supply is a current snapshot.">
        <AreaMap cells={cells} />
      </Panel>
      <Panel title="Area breakdown" detail="Only fresh locations from approved, online drivers are counted. This is an indication of supply, not a dispatch eligibility guarantee.">
        <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-sm"><thead className="text-ink-muted"><tr><th className="py-2">Area</th><th>Bookings</th><th>Waiting</th><th>Online</th><th>Shortage</th></tr></thead>
          <tbody>{cells.map((cell) => <tr key={cell.id} className="border-t border-line"><td className="py-3 font-semibold">{cell.zone || 'Grid area'} <span className="block text-xs font-normal text-ink-muted">{cell.lat.toFixed(3)}, {cell.lng.toFixed(3)}</span></td>
            <td>{cell.bookings}</td><td>{cell.pending}</td><td>{cell.online}</td><td className={cell.gap ? 'font-bold text-badge-danger' : ''}>{cell.gap}</td></tr>)}</tbody></table>
          {!cells.length && <p className="py-4 text-sm text-ink-muted">No mapped activity in this period.</p>}</div>
      </Panel>
      {report.data.limited && <p role="status" className="text-sm text-badge-warning">This view reached a read limit. Counts are partial.</p>}
      <p className="text-xs text-ink-muted">Updated {stamp(report.data.sampledAtMs)} · Times use India Standard Time.</p>
    </>}
  </>;
}

const stages: Array<[keyof Counts, string]> = [['opened', 'Booking opened'], ['fare_shown', 'Fare shown'],
  ['submitted', 'Submitted'], ['confirmed', 'Confirmed'], ['submit_failed', 'Submission failed']];
function Groups({ title, groups }: { title: string; groups: Group[] }) {
  return <Panel title={title} detail="Distinct booking sessions by group.">
    <div className="overflow-x-auto"><table className="w-full min-w-[500px] text-left text-sm"><thead className="text-ink-muted"><tr><th className="py-2">Group</th>
      {stages.map(([key, label]) => <th key={key} className="px-2">{label}</th>)}</tr></thead><tbody>
      {groups.map((group) => <tr key={group.key} className="border-t border-line"><td className="py-3 font-semibold">{group.key}</td>
        {stages.map(([key]) => <td key={key} className="px-2">{group.counts[key]}</td>)}</tr>)}</tbody></table></div>
    {!groups.length && <p className="text-sm text-ink-muted">No sessions recorded yet.</p>}
  </Panel>;
}
export function ConversionReport() {
  return <Frame title="Booking conversion" blurb="Understand where booking sessions stop."><ConversionContent /></Frame>;
}
function ConversionContent() {
  const [period, setPeriod] = useState<Period>('today');
  const report = useReport<Conversion>('getBookingConversion', period);
  const counts = report.data?.counts;
  return <>
    <Controls period={period} setPeriod={setPeriod} loading={report.loading} refresh={report.refresh} />
    <Status loading={report.loading} error={report.error} />
    {counts && report.data && <>
      <Stats items={[[ 'Sessions opened', counts.opened ], ['Fare shown', counts.fare_shown], ['Confirmed', counts.confirmed],
        ['Fare-to-confirm rate', counts.fare_shown ? `${(100 * counts.confirmed / counts.fare_shown).toFixed(1)}%` : '—']]} />
      <Panel title="Booking funnel" detail="Sessions are counted once per stage. Retries may produce both a failure and a confirmation.">
        <div className="space-y-4">{stages.map(([key, label]) => <div key={key}>
          <div className="mb-1 flex justify-between text-sm font-semibold"><span>{label}</span><span>{counts[key]}</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-muted"><div className={`h-full rounded-full ${key === 'submit_failed' ? 'bg-danger' : 'bg-accent'}`}
            style={{ width: `${counts.opened ? Math.min(100, counts[key] * 100 / counts.opened) : 0}%` }} /></div>
        </div>)}</div>
      </Panel>
      <Groups title="By platform" groups={report.data.platforms} /><Groups title="By service" groups={report.data.services} />
      <Panel title="Submission errors" detail="First reported error per failed session. No customer messages are collected.">
        {report.data.failures.length ? <ul className="space-y-2">{report.data.failures.map((row) =>
          <li key={row.code} className="flex justify-between rounded-lg border border-line px-3 py-2 text-sm">
            <span>{row.code}</span><strong>{row.count}</strong></li>)}</ul>
          : <p className="text-sm text-ink-muted">No submission errors recorded.</p>}
      </Panel>
      <p className="text-xs text-ink-muted">Tracking begins when updated customer clients send events. Older clients and historical sessions are not included.
        {report.data.limited ? ' The latest 5,000 sessions are shown.' : ''} Updated {stamp(report.data.sampledAtMs)}.</p>
    </>}
  </>;
}

export function PaymentRecoveryReport() {
  return <Frame title="Payment recovery" blurb="Review unpaid driver dues and Cashfree reconciliation." admin><RecoveryContent /></Frame>;
}
function RecoveryContent() {
  const report = useReport<Recovery>('getPaymentRecovery');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  async function verify(due: Due) {
    const key = due.driverUid + '/' + due.dueId;
    setBusy(key); setNotice(null);
    try {
      const result = await callFunction<{ driverUid: string; dueId: string }, { status: string }>(
        firebaseClients(), 'refreshPaymentRecovery', { driverUid: due.driverUid, dueId: due.dueId });
      setNotice(`Cashfree verified: ${result.status}. No new charge was created.`); report.refresh();
    } catch (caught) { setNotice(describe(caught)); } finally { setBusy(null); }
  }
  return <>
    <Controls loading={report.loading} refresh={report.refresh} />
    <Status loading={report.loading} error={report.error} />
    {notice && <p role="status" className="rounded-xl border border-line bg-surface p-3 text-sm">{notice}</p>}
    {report.data && <>
      <Stats items={[[ 'Unpaid dues shown', report.data.dues.length ], ['Failed attempts shown', report.data.failures.length],
        ['Reconciliation alerts', report.data.alerts.filter((row) => row.status === 'needs_review').length],
        ['Current onboarding fee', formatINR(report.data.currentFeePaise)]]} />
      <Panel title="Unpaid dues" detail="Verify an existing Cashfree order without charging the driver. An active order keeps its original amount.">
        <div className="overflow-x-auto"><table className="w-full min-w-[740px] text-left text-sm"><thead className="text-ink-muted"><tr>
          <th className="py-2">Driver / due</th><th>Amount</th><th>Current fee</th><th>Order status</th><th>Action</th></tr></thead><tbody>
          {report.data.dues.map((due) => <tr key={due.driverUid + '/' + due.dueId} className="border-t border-line">
            <td className="py-3 font-mono text-xs">{due.driverUid}<span className="block text-ink-muted">{due.dueId}</span></td>
            <td>{formatINR(due.totalPaise)}</td><td>{due.currentFeePaise === null ? '—' : formatINR(due.currentFeePaise)}
              {due.currentFeePaise !== null && due.currentFeePaise !== due.totalPaise ? <span className="block text-xs text-badge-warning">Saved amount differs</span> : null}</td>
            <td>{due.providerOrderStatus}</td><td><button type="button" disabled={!due.providerOrderId || busy !== null}
              onClick={() => void verify(due)} className="rounded-lg border border-line px-3 py-2 text-xs font-bold text-accent disabled:opacity-50">
              {busy === due.driverUid + '/' + due.dueId ? 'Verifying…' : 'Verify status'}</button></td>
          </tr>)}</tbody></table>{!report.data.dues.length && <p className="py-4 text-sm text-ink-muted">No unpaid dues found.</p>}</div>
      </Panel>
      <Panel title="Failed attempts" detail="Recorded Cashfree failure events. A later successful payment may resolve the due.">
        {report.data.failures.length ? <div className="overflow-x-auto"><table className="w-full min-w-[530px] text-left text-sm"><thead><tr className="text-ink-muted"><th>Time</th><th>Driver / due</th><th>Status</th><th>Amount</th></tr></thead>
          <tbody>{report.data.failures.map((row) => <tr key={row.id} className="border-t border-line"><td className="py-3">{row.createdAtMs ? stamp(row.createdAtMs) : '—'}</td>
            <td className="font-mono text-xs">{row.driverUid}<br />{row.dueId}</td><td>{row.status}</td><td>{formatINR(row.amountPaise)}</td></tr>)}</tbody></table></div>
          : <p className="text-sm text-ink-muted">No recorded failed attempts.</p>}
      </Panel>
      <Panel title="Reconciliation alerts" detail="Orders that need a manual review.">
        {report.data.alerts.length ? <ul className="space-y-2">{report.data.alerts.map((row) => <li key={row.id} className="rounded-lg border border-line p-3 text-sm">
          <strong>{row.reason.replaceAll('_', ' ')}</strong> · {row.status}<p className="font-mono text-xs text-ink-muted">Order {row.id}
            {row.driverUid ? ` · Driver ${row.driverUid}` : ''}{row.dueId ? ` · Due ${row.dueId}` : ''}</p>
          <p className="mt-1 text-xs text-ink-muted">Saved amount {row.originalAmountPaise === null ? '—' : formatINR(row.originalAmountPaise)} ·
            {' '}Gateway amount {row.gatewayAmountPaise === null ? '—' : formatINR(row.gatewayAmountPaise)}
            {row.updatedAtMs ? ` · ${stamp(row.updatedAtMs)}` : ''}</p></li>)}</ul>
          : <p className="text-sm text-ink-muted">No reconciliation alerts found.</p>}
      </Panel>
      {report.data.limited && <p className="text-sm text-badge-warning">Read limit reached. This report is partial.</p>}
    </>}
  </>;
}
