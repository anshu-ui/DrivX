'use client';

import Link from 'next/link';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { callFunction } from '@drivx/firebase-client';
import { formatINR } from '@drivx/domain';
import { firebaseClients } from '../lib/firebase';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession } from '../lib/staff-session';
import { ChartCard, ProgressRows } from './ConsoleCharts';

export function useAction<T>(action: string, params: Record<string, unknown> = {}, enabled = true) {
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([action, params, revision]);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string } | null>(null);
  // The serialized key captures the request arguments without repeating calls on render.
  useEffectRequest(key, enabled, () => callFunction<Record<string, unknown>, T>(firebaseClients(), action, params), setResult);
  return { data: result?.key === key ? result.data : undefined, error: result?.key === key ? result.error : undefined,
    loading: enabled && result?.key !== key, refresh: () => setRevision((v) => v + 1) };
}

function useEffectRequest<T>(key: string, enabled: boolean, request: () => Promise<T>,
  update: (value: { key: string; data?: T; error?: string }) => void) {
  // Key is the complete immutable description of this request.
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void request().then((data) => { if (active) update({ key, data }); })
      .catch((error: unknown) => { if (active) update({ key, error: describe(error) }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
}

export function ReportShell({ title, blurb, children }: { title: string; blurb: string; children: (admin: boolean) => React.ReactNode }) {
  const { reviewer, checked } = useReviewerSession();
  return <main className="flex-1"><StaffGate checked={checked} reviewer={reviewer} claim="staff" signInHeading="Staff sign-in" signInBlurb="Sign in with your DrivX staff account.">
    {(signedIn) => <><ConsoleHeader title={title} blurb={blurb} reviewer={signedIn} links={[]} />
      <div className="console-content console-report">{children(signedIn.admin)}</div></>}
  </StaffGate></main>;
}
function Reload({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return <button type="button" className="console-button" onClick={onClick} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>;
}
function Status({ loading, error }: { loading: boolean; error?: string }) {
  return error ? <p role="alert" className="console-error">{error}</p> : loading ? <p role="status" className="console-empty">Loading report…</p> : null;
}

type Driver = { uid: string; name: string; completed: number; cancelled: number; scheduledArrivals: number; onTime: number; rating: number | null; ratings: number };
type Quality = { sampledAtMs: number; limited: boolean; sampleSize: number; completed: number; cancelled: number; lateUnstarted: number; drivers: Driver[] };
function QualityContent() {
  const report = useAction<Quality>('getServiceQuality');
  const [expanded, setExpanded] = useState(false);
  const d = report.data;
  return <><div className="console-report-toolbar"><p>Last 30 days · Booking records</p><Reload onClick={report.refresh} loading={report.loading} /></div>
    <Status {...report} />{d ? <>
      <div className="console-kpis">{[['Completed', d.completed], ['Cancelled', d.cancelled], ['Late, unstarted', d.lateUnstarted], ['Drivers sampled', d.drivers.length]].map(([label, value]) =>
        <div className="console-kpi" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
      <ChartCard title="Completed trips by driver" detail="Top drivers in the sampled booking records.">
        {d.drivers.length ? <ProgressRows rows={d.drivers.slice(0, 8).map((x) => ({ label: x.name + ' · ' + x.uid.slice(0, 6), value: x.completed }))} /> : <p className="console-empty">No assigned drivers in this period.</p>}
      </ChartCard>
      <ChartCard title="Driver quality" detail="On-time means arrival within 5 minutes of scheduled pickup. Use these figures for review.">
        <div className="console-table-wrap"><table className="console-table"><thead><tr><th>Driver</th><th>Completed</th><th>On time</th><th>Driver cancellations</th><th>Rating</th></tr></thead>
          <tbody>{d.drivers.slice(0, expanded ? 100 : 10).map((x) => <tr key={x.uid}><td>{x.name}</td><td>{x.completed}</td><td>{x.scheduledArrivals ? x.onTime + '/' + x.scheduledArrivals : '—'}</td><td>{x.cancelled}</td><td>{x.rating ?? '—'} · {x.ratings} ratings</td></tr>)}</tbody></table></div>
        {d.drivers.length > 10 ? <button className="console-button" onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show more'}</button> : null}
      </ChartCard>
      <p className="console-footnote">Based on {d.sampleSize} bookings{d.limited ? ' · sample limit reached' : ''}. Updated {stamp(d.sampledAtMs)}.</p>
    </> : null}</>;
}
export function ServiceQualityPage() {
  return <ReportShell title="Service quality" blurb="Punctuality, cancellations and ratings for coaching.">{() => <QualityContent />}</ReportShell>;
}

type Forecast = { sampledAtMs: number; limited: boolean; usable: number; cells: Array<{ id: string; zone: string; lat: number; lng: number; expected: number; count: number; observedWeeks: number; windowStartMs: number }> };
function ForecastContent() {
  const report = useAction<Forecast>('getDemandForecast');
  const [expanded, setExpanded] = useState(false);
  const d = report.data;
  return <><div className="console-report-toolbar"><p>Next 24 hours · Same weekday and hour over 8 weeks</p><Reload onClick={report.refresh} loading={report.loading} /></div>
    <Status {...report} />{d ? <>
      <ChartCard title="Expected requests by area" detail="Historical average per area and hour. Small samples can change substantially.">
        {d.cells.length ? <ProgressRows rows={d.cells.slice(0, 8).map((x) => ({ label: (x.zone || x.id) + ' · ' + stamp(x.windowStartMs), value: x.expected, detail: x.expected.toFixed(1) }))} />
          : <p className="console-empty">Not enough matching historical bookings to show a forecast.</p>}
      </ChartCard>
      {d.cells.length ? <ChartCard title="Forecast details" detail="Coarse areas only. This is an estimate, not a driver staffing guarantee.">
        <div className="console-table-wrap"><table className="console-table"><thead><tr><th>Area</th><th>Time</th><th>Expected</th><th>Observed weeks</th></tr></thead><tbody>
          {d.cells.slice(0, expanded ? 40 : 8).map((x) => <tr key={x.id + x.windowStartMs}><td>{x.zone || x.id}</td><td>{stamp(x.windowStartMs)}</td><td>{x.expected.toFixed(1)}</td><td>{x.observedWeeks}/8</td></tr>)}
        </tbody></table></div>
        {d.cells.length > 8 ? <button className="console-button" onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show more'}</button> : null}
      </ChartCard> : null}
      <p className="console-footnote">{d.usable} matching historical requests{d.limited ? ' · booking sample limit reached' : ''}. <Link href="/demand" className="console-text-link">View current demand map →</Link></p>
    </> : null}</>;
}
export function ForecastPage() {
  return <ReportShell title="Demand forecast" blurb="Estimate where and when requests may increase.">{() => <ForecastContent />}</ReportShell>;
}

type Health = { current: { checkedAtMs: number; checks: Array<{ name: string; state: string; detail: string; count?: number }> } | null;
  events: Array<{ id: string; checkedAtMs: number; issues: string }> };
function HealthContent({ admin }: { admin: boolean }) {
  const report = useAction<Health>('getSystemHealth');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const d = report.data;
  async function run() {
    setBusy(true); setError(null);
    try { await callFunction(firebaseClients(), 'runSystemHealth', {}); report.refresh(); }
    catch (e) { setError(describe(e)); } finally { setBusy(false); }
  }
  return <><div className="console-report-toolbar"><p>Automatic check every 15 minutes</p><div className="flex gap-2">
    {admin ? <button className="console-button" disabled={busy} onClick={() => void run()}>{busy ? 'Checking…' : 'Run check'}</button> : null}
    <Reload onClick={report.refresh} loading={report.loading} /></div></div>
    {error ? <p role="alert" className="console-error">{error}</p> : null}<Status {...report} />
    {d?.current ? <ChartCard title="Service status" detail={'Last checked ' + stamp(d.current.checkedAtMs)}>
      <div className="console-health-grid">{d.current.checks.map((c) => <div className="console-health-item" key={c.name}>
        <div><strong>{c.name}</strong><span className={'console-status ' + c.state}>{c.state}</span></div><p>{c.detail}</p>
      </div>)}</div>
    </ChartCard> : d ? <p className="console-empty">No health check has run yet.</p> : null}
    {d ? <ChartCard title="Alert history" detail="Recorded when the set of flagged services changes.">
      {d.events.length ? <div className="console-action-list">{d.events.map((e) => <div className="console-history-row" key={e.id}><span>{e.issues || 'All observed issues cleared'}</span><strong>{stamp(e.checkedAtMs)}</strong></div>)}</div>
        : <p className="console-empty">No status transitions recorded.</p>}
    </ChartCard> : null}</>;
}
export function HealthPage() {
  return <ReportShell title="System health" blurb="Connection checks and observed delivery failures.">{(admin) => <HealthContent admin={admin} />}</ReportShell>;
}

type Fare = { subtotalPaise: number; taxPaise: number; totalPaise: number; pricingVersion: number | null;
  items: Array<{ key: string; label: string; amountPaise: number; detail: string }> };
type Inspection = { bookingId: string; reference: string; status: string; createdAtMs: number | null; arrivalAtMs: number | null;
  scheduledForMs: number | null; waitingStartedAtMs: number | null; arrivalWasManual: boolean | null;
  pickupWaitingMinutes: number | null; waitRatePaise: number | null; freeWaitMinutes: number | null;
  startedAtMs: number | null; completedAtMs: number | null; estimate: Fare; final: Fare | null; timelineLimited: boolean;
  events: Array<{ type: string; atMs: number | null; distanceMeters: number | null; accuracyMeters: number | null; changeKind: string | null }>; review: { status: string; note: string; updatedAtMs: number | null } | null };
type ReviewList = { reviews: Array<{ bookingId: string; reference: string; status: string; updatedAtMs: number | null }>;
  tickets: Array<{ id: string; bookingId: string; reference: string; status: string }> };
function FareBreakdown({ fare, title }: { fare: Fare; title: string }) {
  return <div className="console-fare-box"><h3>{title}</h3>{fare.items.map((line, i) => <div key={line.key + i}><span>{line.label}</span><strong>{formatINR(line.amountPaise)}</strong></div>)}
    <div><span>GST</span><strong>{formatINR(fare.taxPaise)}</strong></div><div className="console-fare-total"><span>Total</span><strong>{formatINR(fare.totalPaise)}</strong></div></div>;
}
type Condition = { optedIn: boolean; entries: Array<{ phase: 'pickup' | 'dropoff'; atMs: number | null; note: string; odometerKm: number | null }> };
function ConditionDetails({ bookingId }: { bookingId: string }) {
  const report = useAction<Condition>('getTripCondition', { bookingId });
  const [photo, setPhoto] = useState<{ phase: string; url: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function show(phase: 'pickup' | 'dropoff') {
    if (photo?.phase === phase) { setPhoto(null); return; }
    setBusy(true); setError('');
    try {
      const result = await callFunction<{ bookingId: string; phase: string }, { dataUrl: string }>(firebaseClients(), 'getTripConditionPhoto', { bookingId, phase });
      setPhoto({ phase, url: result.dataUrl });
    } catch (e) { setError(describe(e)); } finally { setBusy(false); }
  }
  return <><Status {...report} />{report.data ? !report.data.optedIn ? <p className="console-empty">Customer did not opt in.</p>
    : report.data.entries.length ? <div className="console-action-list">{report.data.entries.map((entry) => <div className="console-history-row" key={entry.phase}>
      <div><strong>{entry.phase} · {stamp(entry.atMs)}</strong><p>{entry.odometerKm !== null ? entry.odometerKm + ' km · ' : ''}{entry.note}</p>
        <button type="button" className="console-button" disabled={busy} onClick={() => void show(entry.phase)}>{photo?.phase === entry.phase ? 'Hide photo' : 'View photo'}</button>
        {/* Private images are fetched on demand through the authorized callable. */}
        {photo?.phase === entry.phase ? <Image unoptimized src={photo.url} alt={entry.phase + ' condition'} width={640} height={480} className="mt-2 max-h-64 w-auto max-w-full rounded-lg object-contain" /> : null}</div>
    </div>)}</div> : <p className="console-empty">No retained photos available.</p> : null}
    {error ? <p role="alert" className="console-error">{error}</p> : null}</>;
}
function ConditionReview({ bookingId }: { bookingId: string }) {
  const [open, setOpen] = useState(false);
  return <details className="console-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-bold">Car condition report</summary>
    {open ? <ConditionDetails bookingId={bookingId} /> : null}
  </details>;
}
function FareContent({ admin }: { admin: boolean }) {
  const list = useAction<ReviewList>('listFareReviews');
  const [text, setText] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inspection = useAction<Inspection>('inspectFare', { reference }, Boolean(reference));
  const d = inspection.data;
  function search(value: string) { setText(value); setReference(value.trim()); setNotice(null); setNote(''); }
  async function save(status: 'open' | 'resolved') {
    if (!d) return;
    setBusy(true); setNotice(null);
    try {
      await callFunction(firebaseClients(), 'saveFareReview', { bookingId: d.bookingId, status, note });
      setNotice('Review saved. The fare and payment remain unchanged.'); setNote(''); list.refresh(); inspection.refresh();
    } catch (e) { setNotice(describe(e)); } finally { setBusy(false); }
  }
  return <><ChartCard title="Find a booking" detail="Search by booking ID or reference to inspect the saved fare and timeline.">
    <form className="console-search" onSubmit={(e) => { e.preventDefault(); search(text); }}>
      <input aria-label="Booking ID or reference" placeholder="Booking ID or DRX reference" value={text} onChange={(e) => setText(e.target.value)} />
      <button className="console-button" disabled={text.trim().length < 4}>Search</button>
    </form>
    {reference ? <Status {...inspection} /> : null}
  </ChartCard>
  {d ? <><ChartCard title={d.reference} detail={'Status · ' + d.status.replaceAll('_', ' ')}>
    <div className="console-overview-grid"><FareBreakdown fare={d.estimate} title="Saved estimate" />{d.final ? <FareBreakdown fare={d.final} title="Final fare" /> : <p className="console-empty">Final fare not recorded yet.</p>}</div>
  </ChartCard>
  <ChartCard title="Fare evidence" detail="Recorded pickup and waiting details">
    <div className="console-overview-grid">{[
      ['Scheduled pickup', d.scheduledForMs ? stamp(d.scheduledForMs) : 'On demand'],
      ['Arrival recorded', d.arrivalAtMs ? stamp(d.arrivalAtMs) : 'Not recorded'],
      ['Arrival verification', d.arrivalAtMs ? (d.arrivalWasManual === true ? 'Manual confirmation' : d.arrivalWasManual === false ? 'Location verified' : 'Verification not recorded') : 'Not recorded'],
      ['Waiting clock starts', d.waitingStartedAtMs ? stamp(d.waitingStartedAtMs) : 'Not recorded'],
      ['Trip started', d.startedAtMs ? stamp(d.startedAtMs) : 'Not recorded'],
      ['Trip completed', d.completedAtMs ? stamp(d.completedAtMs) : 'Not recorded'],
      ['Recorded wait', d.pickupWaitingMinutes !== null ? d.pickupWaitingMinutes + ' min' : 'Not recorded'],
      ['Saved wait rule', d.freeWaitMinutes !== null && d.waitRatePaise !== null ? d.freeWaitMinutes + ' min free · ' + formatINR(d.waitRatePaise) + '/min' : 'Not recorded'],
    ].map(([label, value]) => <div className="console-history-row" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
  </ChartCard>
  <ChartCard title="Trip timeline" detail="Server-recorded events">
    <div className="console-action-list">{d.events.map((event, i) => <div className="console-history-row" key={event.type + i}><span>{event.type.replaceAll('_', ' ')}
      {event.changeKind ? ' · ' + event.changeKind : ''}{event.distanceMeters !== null ? ' · ' + event.distanceMeters + ' m from pickup' : ''}
      {event.accuracyMeters !== null ? ' · GPS accuracy ' + event.accuracyMeters + ' m' : ''}</span><strong>{stamp(event.atMs)}</strong></div>)}</div>
    {d.timelineLimited ? <p className="console-empty">Showing the latest 100 events.</p> : null}
    {!d.events.length ? <p className="console-empty">No events recorded.</p> : null}
  </ChartCard>
  <ConditionReview bookingId={d.bookingId} />
  <ChartCard title="Review notes" detail="Notes are for internal review. No refund or fare adjustment is made here.">
    {d.review ? <p className="console-empty">{d.review.status} · {d.review.note}</p> : null}
    {admin ? <><textarea className="console-note" aria-label="Review note" placeholder="Enter at least 8 characters" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap gap-2"><button className="console-button" disabled={busy || note.trim().length < 8} onClick={() => void save('open')}>Save open review</button>
        <button className="console-button" disabled={busy || note.trim().length < 8} onClick={() => void save('resolved')}>Mark resolved</button></div></> : null}
    {notice ? <p role="status" className="console-empty">{notice}</p> : null}
  </ChartCard></> : null}
  <ChartCard title="Review queue" detail="Saved reviews and fare-dispute support tickets.">
    <Status {...list} />{list.data ? <><div className="console-action-list">{list.data.reviews.map((r) => <button key={r.bookingId} onClick={() => search(r.bookingId)}><span>{r.reference}</span><strong>{r.status} →</strong></button>)}
      {list.data.tickets.filter((t) => t.bookingId || t.reference).map((t) => <button key={t.id} onClick={() => search(t.bookingId || t.reference)}><span>Support · {t.reference || t.bookingId}</span><strong>{t.status} →</strong></button>)}</div>
      {!list.data.reviews.length && !list.data.tickets.length ? <p className="console-empty">No fare reviews or linked disputes yet.</p> : null}</> : null}
    <Link href="/support" className="console-text-link">Open support inbox →</Link>
  </ChartCard></>;
}
export function FareReviewsPage() {
  return <ReportShell title="Fare reviews" blurb="Inspect trip charges and record a review decision.">{(admin) => <FareContent admin={admin} />}</ReportShell>;
}
