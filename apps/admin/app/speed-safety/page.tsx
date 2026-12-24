'use client';

import { useCallback, useEffect, useState } from 'react';
import { callFunction } from '@drivx/firebase-client';
import { firebaseClients } from '../../lib/firebase';
import { ConsoleHeader, StaffGate, describe, stamp, useReviewerSession, type Reviewer } from '../../lib/staff-session';

type Incident = {
  id: string;
  bookingId: string;
  bookingReference: string;
  driverUid: string;
  driverName: string;
  driverPhone: string | null;
  maximumSpeedKmh: number;
  confirmedSamples: number;
  reviewRequiredAtMs: unknown;
};

export default function SpeedSafetyPage() {
  const { reviewer, checked } = useReviewerSession();
  return <main className="flex-1"><StaffGate checked={checked} reviewer={reviewer} claim="staff" signInHeading="Staff sign-in" signInBlurb="Speed safety incidents and driver penalties are restricted to DrivX staff.">
    {(signedIn) => <>
      <ConsoleHeader title="Speed safety review" blurb="Review verified GPS incidents. A ₹100 penalty is created only after an Admin approves it, and joins the driver’s end-of-day settlement." reviewer={signedIn} links={[{ href: '/', label: 'Overview' }, { href: '/operations', label: 'Operations monitor' }, { href: '/dues', label: 'Earnings & dues' }, { href: '/speed-safety', label: 'Speed safety' }]} />
      <div className="console-content mx-auto w-full max-w-5xl px-5 py-8 sm:px-8"><IncidentQueue reviewer={signedIn} /></div>
    </>}
  </StaffGate></main>;
}

function IncidentQueue({ reviewer }: { reviewer: Reviewer }) {
  const [rows, setRows] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await callFunction<Record<string, never>, Incident[]>(firebaseClients(), 'listSpeedSafetyIncidents', {});
      setRows(result);
      setError(null);
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  // The effect starts an asynchronous callable read; all state updates happen
  // only after that network request resolves.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (reviewer.admin) void refresh(); }, [refresh, reviewer.admin]);

  async function approve(row: Incident) {
    if (!reviewer.admin || busy) return;
    setBusy(row.id);
    setNotice(null);
    setError(null);
    try {
      await callFunction(firebaseClients(), 'approveSpeedSafetyPenalty', { incidentId: row.id });
      setNotice(`₹100 approved for ${row.bookingReference}; it will be included in the driver’s daily settlement.`);
      await refresh();
    } catch (reason) {
      setError(describe(reason));
    } finally {
      setBusy(null);
    }
  }

  return <section className="rounded-card border border-line bg-surface p-6 shadow-card">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">Needs Admin review</h2><p className="mt-1 max-w-2xl text-sm text-ink-muted">Only active-trip GPS readings with accuracy up to 30 m, three consecutive samples and at least eight seconds above the DrivX 100 km/h cap enter this queue. No penalty is charged before approval.</p></div>
      <button type="button" onClick={() => { setLoading(true); void refresh(); }} disabled={loading} className="rounded-control border border-line px-4 py-2 text-sm font-semibold disabled:opacity-50">{loading ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    {error ? <p role="alert" className="mt-4 rounded-control bg-danger-soft px-3 py-2 text-sm text-badge-danger">{error}</p> : null}
    {notice ? <p role="status" className="mt-4 rounded-control bg-success-soft px-3 py-2 text-sm text-badge-success">{notice}</p> : null}
    {!reviewer.admin ? <p className="mt-5 text-sm text-ink-muted">Read-only for this staff account. An Admin can review or approve a penalty.</p> : null}
    {reviewer.admin && loading ? <p className="mt-5 text-sm text-ink-muted">Loading incidents…</p> : reviewer.admin && rows.length === 0 ? <p className="mt-5 rounded-control bg-surface-muted p-4 text-sm text-ink-muted">No speed incidents are waiting for review.</p> : reviewer.admin ? <ul className="mt-5 space-y-3">{rows.map((row) => <li key={row.id} className="rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0"><h3 className="font-semibold">{row.driverName} · {row.bookingReference}</h3><p className="mt-1 text-sm text-ink-muted">Peak verified GPS speed · <strong>{row.maximumSpeedKmh} km/h</strong> · {row.confirmedSamples} confirmed samples</p><p className="mt-1 text-xs text-ink-faint">{row.driverPhone ?? row.driverUid} · incident {row.id} · flagged {stamp(typeof row.reviewRequiredAtMs === 'number' ? row.reviewRequiredAtMs : null)}</p></div>
        {reviewer.admin ? <button type="button" onClick={() => void approve(row)} disabled={busy !== null} className="min-h-11 rounded-control bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy === row.id ? 'Approving…' : 'Approve ₹100 penalty'}</button> : null}
      </div>
    </li>)}</ul> : null}
  </section>;
}
