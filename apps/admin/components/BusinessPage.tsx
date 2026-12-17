'use client';

import { useState } from 'react';
import { callFunction } from '@drivx/firebase-client';
import { formatINR } from '@drivx/domain';
import { firebaseClients } from '../lib/firebase';
import { describe, stamp } from '../lib/staff-session';
import { ChartCard } from './ConsoleCharts';
import { ReportShell, useAction } from './ServiceReports';

type Account = { id: string; name: string; gstin: string; active: boolean; maxBookingPaise: number; monthlyLimitPaise: number;
  members: Array<{ uid: string; phone: string }> };
type Statement = { limited: boolean; items: Array<{ bookingId: string; reference: string; completedAtMs: number | null; subtotalPaise: number; taxPaise: number; totalPaise: number }> };
const blank = { name: '', gstin: '', active: true, maxBooking: '5000', monthlyLimit: '50000' };
function csvCell(value: string | number) {
  let s = String(value);
  if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
function downloadStatement(data: Statement, month: string) {
  const rows = [['Booking ID', 'Reference', 'Completed', 'Subtotal INR', 'GST INR', 'Total INR'],
    ...data.items.map((x) => [x.bookingId, x.reference, stamp(x.completedAtMs), (x.subtotalPaise / 100).toFixed(2), (x.taxPaise / 100).toFixed(2), (x.totalPaise / 100).toFixed(2)])];
  const url = URL.createObjectURL(new Blob([rows.map((row) => row.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = 'DrivX-business-' + month + '.csv'; a.click(); URL.revokeObjectURL(url);
}
function Content() {
  const list = useAction<{ accounts: Account[] }>('listBusinessAccounts');
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(blank);
  const [phone, setPhone] = useState('');
  const [month, setMonth] = useState(() => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
    return parts.find((p) => p.type === 'year')?.value + '-' + parts.find((p) => p.type === 'month')?.value;
  });
  const [statementKey, setStatementKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const account = list.data?.accounts.find((a) => a.id === selected);
  const statement = useAction<Statement>('getBusinessStatement', { accountId: selected ?? '', month: month.replace('-', '') },
    Boolean(selected && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && statementKey === selected + ':' + month));
  function edit(a?: Account) {
    setForm(a ? { name: a.name, gstin: a.gstin, active: a.active, maxBooking: String(a.maxBookingPaise / 100), monthlyLimit: String(a.monthlyLimitPaise / 100) } : blank);
    setSelected(a?.id ?? null); setEditing(true); setNotice('');
  }
  async function save() {
    setBusy(true); setNotice('');
    try {
      const result = await callFunction<Record<string, unknown>, { id: string }>(firebaseClients(), 'manageBusinessAccount', {
        ...(selected ? { id: selected } : {}), name: form.name, gstin: form.gstin, active: form.active,
        maxBookingPaise: Math.round(Number(form.maxBooking) * 100), monthlyLimitPaise: Math.round(Number(form.monthlyLimit) * 100),
      });
      setSelected(result.id); setEditing(false); list.refresh(); setNotice('Business account saved.');
    } catch (e) { setNotice(describe(e)); } finally { setBusy(false); }
  }
  async function member(add: boolean, rawPhone = phone) {
    setBusy(true); setNotice('');
    try {
      await callFunction(firebaseClients(), 'manageBusinessMember', { accountId: selected, phone: rawPhone.trim(), add });
      setPhone(''); list.refresh(); setNotice(add ? 'Employee added.' : 'Employee removed.');
    } catch (e) { setNotice(describe(e)); } finally { setBusy(false); }
  }
  return <>
    <div className="console-report-toolbar"><p>Employee access, estimated spending limits and monthly statements</p>
      <button className="console-button" onClick={() => edit()}>+ New business</button></div>
    {notice ? <p role="status" className="console-empty">{notice}</p> : null}
    {list.error ? <p role="alert" className="console-error">{list.error}</p> : null}
    <ChartCard title="Business accounts" detail="Select an account to manage employees or view its statement.">
      {list.loading ? <p className="console-empty">Loading accounts…</p> : !list.data?.accounts.length ? <p className="console-empty">No business accounts yet.</p> :
        <div className="console-action-list">{list.data.accounts.map((a) => <button key={a.id} onClick={() => { setSelected(a.id); setEditing(false); setStatementKey(''); setNotice(''); }}>
          <span><b>{a.name}</b><small>{a.gstin} · {a.members.length} employees</small></span><strong>{a.active ? 'Active' : 'Paused'} →</strong></button>)}</div>}
    </ChartCard>
    {editing ? <ChartCard title={selected ? 'Edit business' : 'New business'} detail="Limits are checked against the fare estimate. Final metered fares can differ.">
      <form className="console-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label>Registered name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>GSTIN<input required value={form.gstin} maxLength={15} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} /></label>
        <label>Maximum estimate per booking (₹)<input type="number" min="1" step=".01" required value={form.maxBooking} onChange={(e) => setForm({ ...form, maxBooking: e.target.value })} /></label>
        <label>Monthly estimate budget (₹)<input type="number" min="1" step=".01" required value={form.monthlyLimit} onChange={(e) => setForm({ ...form, monthlyLimit: e.target.value })} /></label>
        <label className="console-check"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active</label>
        <div className="flex gap-2"><button className="console-button" disabled={busy}>Save</button><button type="button" className="console-button" onClick={() => setEditing(false)}>Cancel</button></div>
      </form>
    </ChartCard> : account ? <>
      <ChartCard title={account.name} detail={account.gstin + ' · ' + formatINR(account.maxBookingPaise) + ' per booking · ' + formatINR(account.monthlyLimitPaise) + ' monthly'}>
        <button className="console-button" onClick={() => edit(account)}>Edit account</button>
      </ChartCard>
      <ChartCard title="Employees" detail="Add an existing customer using their +91 phone number.">
        <form className="console-search" onSubmit={(e) => { e.preventDefault(); void member(true); }}>
          <input type="tel" placeholder="+91XXXXXXXXXX" aria-label="Employee phone" required value={phone} onChange={(e) => setPhone(e.target.value)} />
          <button className="console-button" disabled={busy}>Add employee</button>
        </form>
        <div className="console-action-list">{account.members.map((m) => <div className="console-history-row" key={m.uid}><span>{m.phone}</span>
          <button className="console-button" disabled={busy} onClick={() => void member(false, m.phone)}>Remove</button></div>)}</div>
      </ChartCard>
      <ChartCard title="Monthly statement" detail="Completed trips and their recorded GST. This statement does not replace individual tax invoices.">
        <div className="console-search"><input type="month" aria-label="Statement month" value={month} onChange={(e) => { setMonth(e.target.value); setStatementKey(''); }} />
          <button className="console-button" onClick={() => setStatementKey(account.id + ':' + month)}>Load statement</button></div>
        {statement.error ? <p className="console-error">{statement.error}</p> : null}
        {statement.data ? <><div className="console-table-wrap"><table className="console-table"><thead><tr><th>Trip</th><th>Completed</th><th>GST</th><th>Total</th></tr></thead><tbody>
          {statement.data.items.map((x) => <tr key={x.bookingId}><td>{x.reference}</td><td>{stamp(x.completedAtMs)}</td><td>{formatINR(x.taxPaise)}</td><td>{formatINR(x.totalPaise)}</td></tr>)}
        </tbody></table></div><p className="console-footnote">Total {formatINR(statement.data.items.reduce((s, x) => s + x.totalPaise, 0))}{statement.data.limited ? ' · Partial results, read limit reached' : ''}</p>
          <button className="console-button" onClick={() => downloadStatement(statement.data!, month)}>Download CSV</button></> : null}
      </ChartCard>
    </> : null}
  </>;
}
export function BusinessPage() {
  return <ReportShell title="Business accounts" blurb="Manage company access and trip spending.">{(admin) => admin ? <Content /> : <p>Administrator access required.</p>}</ReportShell>;
}
