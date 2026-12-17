'use client';

import { useState } from 'react';
import { callFunction } from '@drivx/firebase-client';
import { firebaseClients } from '../lib/firebase';
import { describe, stamp } from '../lib/staff-session';
import { ChartCard } from './ConsoleCharts';
import { ReportShell, useAction } from './ServiceReports';

type Policy = { enabled: boolean; graceMinutes: number };
type Candidate = { id: string; reference: string; scheduledForMs: number | null; driverUid: string };
type Report = { policy: Policy; candidates: Candidate[]; limited: boolean };
function Content() {
  const report = useAction<Report>('getBackupDispatch');
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [bookingId, setBookingId] = useState('');
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const p = policy ?? report.data?.policy;
  async function save() {
    if (!p) return;
    setBusy(true); setNotice('');
    try { await callFunction(firebaseClients(), 'saveBackupPolicy', p); setPolicy(null); report.refresh(); setNotice('Backup policy saved.'); }
    catch (e) { setNotice(describe(e)); } finally { setBusy(false); }
  }
  async function release(id: string, why: string) {
    if (!window.confirm('Return this booking to dispatch? The current driver will be taken offline.')) return;
    setBusy(true); setNotice('');
    try {
      const r = await callFunction<unknown, { offered: boolean }>(firebaseClients(), 'adminReleaseTripForBackup', { bookingId: id, reason: why });
      setNotice(r.offered ? 'Backup offers sent.' : 'Booking returned to dispatch. No eligible driver available yet; retries will continue.');
      setBookingId(''); setReason(''); report.refresh();
    } catch (e) { setNotice(describe(e)); } finally { setBusy(false); }
  }
  return <>
    {notice ? <p role="status" className="console-empty">{notice}</p> : null}
    {report.error ? <p className="console-error">{report.error}</p> : null}
    {report.loading ? <p className="console-empty">Loading backup status…</p> : null}
    {p ? <ChartCard title="Automatic backup" detail="Every 5 minutes, check scheduled trips still assigned without an on-way update. Arrived and started trips are never released automatically.">
      <div className="console-form">
        <label className="console-check"><input type="checkbox" checked={p.enabled} onChange={(e) => setPolicy({ ...p, enabled: e.target.checked })} /> Enable automatic backup</label>
        <label>Minutes after pickup and assignment<input type="number" min={10} max={60} value={p.graceMinutes}
          onChange={(e) => setPolicy({ ...p, graceMinutes: Number(e.target.value) })} /></label>
        <button className="console-button" disabled={busy || !Number.isInteger(p.graceMinutes) || p.graceMinutes < 10 || p.graceMinutes > 60} onClick={() => void save()}>Save policy</button>
      </div>
    </ChartCard> : null}
    <ChartCard title="Overdue assignments" detail="Review bookings that have passed the configured grace period.">
      {report.data?.candidates.length ? <div className="console-action-list">{report.data.candidates.map((c) => <div className="console-history-row" key={c.id}>
        <span><b>{c.reference}</b><small>{stamp(c.scheduledForMs)} · Driver {c.driverUid.slice(0, 8)}</small></span>
        <button className="console-button" disabled={busy} onClick={() => void release(c.id, 'Admin requested backup for overdue assignment')}>Find backup</button>
      </div>)}</div> : <p className="console-empty">No overdue assignments in the current sample.</p>}
      {report.data?.limited ? <p className="console-footnote">The assignment sample reached its limit.</p> : null}
    </ChartCard>
    <ChartCard title="Manual backup" detail="Use before arrival when the current driver cannot continue.">
      <form className="console-form" onSubmit={(e) => { e.preventDefault(); void release(bookingId.trim(), reason.trim()); }}>
        <label>Booking ID<input required value={bookingId} onChange={(e) => setBookingId(e.target.value)} /></label>
        <label>Reason<input required minLength={4} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <button className="console-button" disabled={busy || bookingId.trim().length < 8 || reason.trim().length < 4}>Return to dispatch</button>
      </form>
    </ChartCard>
  </>;
}
export function BackupPage() {
  return <ReportShell title="Backup dispatch" blurb="Recover assigned trips when a driver cannot reach pickup.">{(admin) => admin ? <Content /> : <p>Administrator access required.</p>}</ReportShell>;
}
