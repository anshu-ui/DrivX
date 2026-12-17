'use client';

import Link from 'next/link';
import { useState } from 'react';
import { callFunction } from '@drivx/firebase-client';
import { firebaseClients } from '../lib/firebase';
import { describe, stamp } from '../lib/staff-session';
import { ReportShell, useAction } from './ServiceReports';
import { ChartCard } from './ConsoleCharts';

type Signal = { id: string; kind: string; bookingId: string; reference: string; category: string; priority: string;
  status: string; reasons: string[]; createdAtMs: number | null; lastSeenAtMs: number | null };
type Result = { limited: boolean; rows: Signal[] };
function SignalRow({ item, admin, refresh }: { item: Signal; admin: boolean; refresh: () => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ score: number | null; comment: string } | null>(null);
  async function showFeedback() {
    if (feedback) { setFeedback(null); return; }
    setBusy(true); setError('');
    try {
      setFeedback(await callFunction<{ id: string }, { score: number | null; comment: string }>(
        firebaseClients(), 'getSignalFeedback', { id: item.id }));
    } catch (e) { setError(describe(e)); } finally { setBusy(false); }
  }
  async function review() {
    setBusy(true); setError('');
    try { await callFunction(firebaseClients(), 'reviewOperationsSignal', { id: item.id, note }); refresh(); }
    catch (e) { setError(describe(e)); } finally { setBusy(false); }
  }
  return <article className="console-fare-box">
    <div className="console-report-toolbar"><strong>{item.reference || 'Feedback'}</strong>
      <span className={'console-status ' + (item.priority === 'urgent' ? 'failed' : item.status === 'open' ? 'warning' : 'ok')}>{item.priority} · {item.status}</span></div>
    <p>{item.kind.replaceAll('_', ' ')} · {item.category.replaceAll('_', ' ')} · {stamp(item.createdAtMs ?? 0)}</p>
    <ul className="list-disc pl-5">{item.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    <div className="flex flex-wrap gap-3">
      {item.kind === 'fare_review' ? <Link className="console-text-link" href="/fare-reviews">Fare reviews</Link> : null}
      {item.kind === 'feedback' || item.kind === 'pickup_delay' ? <Link className="console-text-link" href="/support">Support inbox</Link> : null}
      {item.kind === 'feedback' ? <button className="console-button" disabled={busy} onClick={() => void showFeedback()}>
        {feedback ? 'Hide feedback' : 'View feedback'}</button> : null}
    </div>
    {feedback ? <p className="whitespace-pre-wrap">{feedback.score ?? '—'}/5 · {feedback.comment || 'No comment provided.'}</p> : null}
    {admin && item.status === 'open' ? <form onSubmit={(e) => { e.preventDefault(); void review(); }} className="mt-3 grid gap-2">
      <label>Review note<input className="console-input" value={note} onChange={(e) => setNote(e.target.value)} minLength={8} maxLength={1000} required /></label>
      <button className="console-button" disabled={busy || note.trim().length < 8}>{busy ? 'Saving…' : 'Mark reviewed'}</button>
    </form> : null}
    {error ? <p role="alert" className="console-error">{error}</p> : null}
  </article>;
}
function Alerts({ admin }: { admin: boolean }) {
  const report = useAction<Result>('listOperationsSignals');
  const [filter, setFilter] = useState('open');
  const rows = (report.data?.rows ?? []).filter((r) => filter === 'all' || r.status === filter);
  return <>
    <div className="console-report-toolbar">
      <select aria-label="Filter alerts" className="console-input" value={filter} onChange={(e) => setFilter(e.target.value)}>
        <option value="open">Open</option><option value="reviewed">Reviewed</option><option value="cleared">Cleared</option><option value="all">All</option>
      </select>
      <button className="console-button" onClick={report.refresh} disabled={report.loading}>Refresh</button>
    </div>
    {report.error ? <p role="alert" className="console-error">{report.error}</p> : null}
    {report.loading ? <p role="status">Loading alerts…</p> : null}
    <ChartCard title="Review queue" detail="Delay and fare/GPS signals are suggestions for a human review. They never change fares or penalties.">
      {rows.length ? <div className="grid gap-3">{rows.map((item) => <SignalRow key={item.id} item={item} admin={admin} refresh={report.refresh} />)}</div>
        : <p className="console-empty">No matching alerts in the recent sample.</p>}
      {report.data?.limited ? <p className="console-footnote">Showing the most recent 200 alerts.</p> : null}
    </ChartCard>
  </>;
}
export function ServiceAlertsPage() {
  return <ReportShell title="Service alerts" blurb="Pickup delays, unusual fare and GPS readings, and categorized customer feedback.">
    {(admin) => <Alerts admin={admin} />}
  </ReportShell>;
}
