'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, Timestamp, where, type DocumentData } from 'firebase/firestore';
import { COLLECTIONS } from '@drivx/domain';
import { toEpochMs } from '@drivx/firebase-client';
import { firebaseClients } from '../lib/firebase';
import { ConsoleHeader, StaffGate, stamp, useReviewerSession } from '../lib/staff-session';
import { BarSeries, ChartCard } from '../components/ConsoleCharts';

type Booking = { id: string; reference: string; status: string; paymentStatus: string; pickup: string; destination: string; amount: number; estimatePaise: number | null; finalFarePaise: number | null; createdAt: number | null };
type Overview = { bookings: Booking[]; todayBookings: Booking[]; onlineDrivers: number; pendingDrivers: number; paymentFailures: number };
type View = { value: Overview } | { error: string } | null;

function readBooking(id: string, data: DocumentData): Booking {
  const place = (value: unknown) => typeof value === 'object' && value !== null && 'label' in value && typeof value.label === 'string' ? value.label : 'Location unavailable';
  const fare = data.finalFare ?? data.runningFare ?? data.estimate;
  return {
    id,
    reference: typeof data.reference === 'string' ? data.reference : id,
    status: typeof data.status === 'string' ? data.status : 'unknown',
    paymentStatus: typeof data.paymentStatus === 'string' ? data.paymentStatus.toLowerCase() : 'unknown',
    pickup: place(data.pickup),
    destination: place(data.destination),
    amount: typeof fare?.totalPaise === 'number' ? fare.totalPaise : 0,
    estimatePaise: typeof data.estimate?.totalPaise === 'number' ? data.estimate.totalPaise : null,
    finalFarePaise: typeof data.finalFare?.totalPaise === 'number' ? data.finalFare.totalPaise : null,
    createdAt: toEpochMs(data.createdAtMs),
  };
}

function todayStartIst(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return Date.UTC(part('year'), part('month') - 1, part('day')) - 330 * 60_000;
}

function LiveOverview({ admin }: { admin: boolean }) {
  const [view, setView] = useState<View>(null);
  useEffect(() => {
    const db = firebaseClients().firestore;
    let bookings: Booking[] = [];
    let todayBookings: Booking[] = [];
    let timestampBookings: Booking[] = [];
    let numericBookings: Booking[] = [];
    let onlineDrivers = 0;
    let pendingDrivers = 0;
    let paymentFailures = 0;
    const ready = new Set<string>();
    let failed = false;
    const publish = (source: string) => {
      ready.add(source);
      if (!failed && ready.size === 6) {
        todayBookings = [...timestampBookings, ...numericBookings];
        setView({ value: { bookings, todayBookings, onlineDrivers, pendingDrivers, paymentFailures } });
      }
    };
    const fail = (error: Error) => { failed = true; setView({ error: error.message }); };
    const stops = [
      onSnapshot(query(collection(db, COLLECTIONS.bookings), where('status', 'in', ['requested', 'searching_driver'])), (snapshot) => {
        bookings = snapshot.docs.map((row) => readBooking(row.id, row.data())).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0)); publish('queue');
      }, fail),
      onSnapshot(query(
        collection(db, COLLECTIONS.bookings),
        where('createdAtMs', '>=', Timestamp.fromMillis(todayStartIst())),
      ), (snapshot) => {
        timestampBookings = snapshot.docs.map((row) => readBooking(row.id, row.data())); publish('today-timestamp');
      }, fail),
      onSnapshot(query(collection(db, COLLECTIONS.bookings), where('createdAtMs', '>=', todayStartIst())), (snapshot) => {
        numericBookings = snapshot.docs.map((row) => readBooking(row.id, row.data())); publish('today-numeric');
      }, fail),
      onSnapshot(query(collection(db, COLLECTIONS.driverProfiles), where('availabilityState', '==', 'online')), (snapshot) => { onlineDrivers = snapshot.size; publish('online'); }, fail),
      onSnapshot(query(collection(db, COLLECTIONS.driverProfiles), where('verificationStatus', '==', 'pending_review')), (snapshot) => { pendingDrivers = snapshot.docs.filter((row) => row.data().applicationSubmittedAtMs != null).length; publish('pending'); }, fail),
      onSnapshot(query(collection(db, 'paymentFailures'), where('createdAtMs', '>=', todayStartIst())), (snapshot) => { paymentFailures = snapshot.size; publish('payments'); }, fail),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);

  if (!view) return <section className="rounded-2xl border border-line bg-surface p-8 text-sm text-ink-muted">Connecting to live operations…</section>;
  if ('error' in view) return <section role="alert" className="rounded-2xl border border-danger/30 bg-danger-soft p-6 text-sm text-badge-danger">Could not load live operations: {view.error}</section>;
  const data = view.value;
  const cancelledToday = data.todayBookings.filter((booking) => booking.status === 'cancelled').length;
  const completedToday = data.todayBookings.filter((booking) => booking.status === 'completed').length;
  const fareReview = data.todayBookings.filter((booking) => {
    return booking.estimatePaise !== null && booking.finalFarePaise !== null &&
      Math.abs(booking.finalFarePaise - booking.estimatePaise) >= Math.max(25_000, booking.estimatePaise * 0.25);
  }).length;
  const priorities = [
    ...(data.bookings.length ? [{ label: 'Bookings awaiting a driver', count: data.bookings.length, href: admin ? '/bookings' : '/operations' }] : []),
    ...(data.pendingDrivers ? [{ label: 'Driver reviews', count: data.pendingDrivers, href: admin ? '/verification' : '/operations' }] : []),
    ...(data.paymentFailures ? [{ label: 'Payment failures today', count: data.paymentFailures, href: admin ? '/payment-recovery' : '/operations' }] : []),
    ...(fareReview ? [{ label: 'Fare changes to review', count: fareReview, href: '/fare-reviews' }] : []),
  ];
  const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' });
  const hourNow = Number(hourFormat.format(new Date()));
  const hours = Array.from({ length: hourNow + 1 }, (_, hour) => ({
    label: String(hour).padStart(2, '0'),
    value: data.todayBookings.filter((row) => row.createdAt !== null && Number(hourFormat.format(new Date(row.createdAt))) === hour).length,
  }));
  const metrics = [
    { label: 'Bookings today', value: data.todayBookings.length, detail: 'Since midnight IST', href: admin ? '/bookings' : '/operations' },
    { label: 'Completed today', value: completedToday, detail: 'Finished trips', href: '/reports' },
    { label: 'Drivers online', value: data.onlineDrivers, detail: 'Current availability', href: '/demand' },
    { label: 'Cancelled today', value: cancelledToday, detail: 'Booking status', href: '/reports' },
  ];
  return <div className="console-overview">
    <div className="console-kpis">{metrics.map((metric) => <Link href={metric.href} key={metric.label} className="console-kpi">
      <span>{metric.label}</span><strong>{metric.value}</strong><small>{metric.detail}</small>
    </Link>)}</div>
    <div className="console-overview-grid">
      <ChartCard title="Booking activity" detail="Requests by hour today · India time">
        <BarSeries rows={hours} label="Bookings by hour today" sparse />
      </ChartCard>
      <ChartCard title="Needs attention" detail="Open the relevant workspace to review.">
        {priorities.length ? <div className="console-action-list">{priorities.map((item) =>
          <Link href={item.href} key={item.label}><span>{item.label}</span><strong>{item.count} →</strong></Link>)}</div>
          : <p className="console-empty">No current priority flags.</p>}
      </ChartCard>
    </div>
    <ChartCard title="Dispatch queue" detail="Oldest unassigned requests first"
      action={<Link href={admin ? "/bookings" : "/operations"} className="console-text-link">View queue →</Link>}>
      {data.bookings.length ? <div className="console-action-list">{data.bookings.slice(0, 5).map((booking) =>
        <Link key={booking.id} href={admin ? "/bookings" : "/operations"}><span><b>{booking.reference}</b><small>{booking.pickup} → {booking.destination}</small></span><strong>{stamp(booking.createdAt)}</strong></Link>)}</div>
        : <p className="console-empty">No bookings are waiting for a driver.</p>}
    </ChartCard>
  </div>;
}

export default function ConsoleHome() {
  const { reviewer, checked } = useReviewerSession();
  return <main className="flex-1">
    <StaffGate checked={checked} reviewer={reviewer} claim="staff" signInHeading="Sign in to DrivX operations" signInBlurb="Admin access is for amit@referralme.in. Customers and drivers sign in with phone OTP in their own apps.">
      {(signedIn) => <>
        <ConsoleHeader title="Operations overview" blurb="Live bookings, driver availability and dispatch." reviewer={signedIn} links={[{ href: '/bookings', label: 'Bookings' }, { href: '/verification', label: 'Driver reviews' }, { href: '/dues', label: 'Earnings & dues' }, { href: '/invoices', label: 'Trip invoices' }, { href: '/pricing', label: 'Fare settings' }, { href: '/rewards', label: 'Rewards & loyalty' }]} />
        <div className="console-content mx-auto w-full max-w-6xl px-5 py-8 sm:px-8"><LiveOverview admin={signedIn.admin} /></div>
      </>}
    </StaffGate>
  </main>;
}
