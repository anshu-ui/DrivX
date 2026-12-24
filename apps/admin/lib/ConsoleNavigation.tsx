'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

type LinkItem = { href: string; label: string; icon: string; admin?: boolean };
type Group = { label: string; items: LinkItem[] };

const groups: Group[] = [
  { label: 'Workspace', items: [
    { href: '/', label: 'Overview', icon: 'overview' },
    { href: '/bookings', label: 'Bookings', icon: 'route', admin: true },
    { href: '/operations', label: 'Operations monitor', icon: 'pulse' },
    { href: '/backup-dispatch', label: 'Backup dispatch', icon: 'route', admin: true },
    { href: '/support', label: 'Support inbox', icon: 'message' },
    { href: '/service-alerts', label: 'Service alerts', icon: 'pulse' },
    { href: '/speed-safety', label: 'Speed safety review', icon: 'pulse', admin: true },
  ] },
  { label: 'People', items: [
    { href: '/customers', label: 'Customers', icon: 'people', admin: true },
    { href: '/verification', label: 'Driver reviews', icon: 'check', admin: true },
    { href: '/rewards', label: 'Rewards', icon: 'gift', admin: true },
  ] },
  { label: 'Finance', items: [
    { href: '/pricing', label: 'Fare settings', icon: 'sliders', admin: true },
    { href: '/dues', label: 'Earnings & dues', icon: 'wallet' },
    { href: '/invoices', label: 'Invoices', icon: 'file' },
    { href: '/payment-recovery', label: 'Payment recovery', icon: 'wallet', admin: true },
  ] },
  { label: 'Insights', items: [
    { href: '/reports', label: 'Reports', icon: 'chart' },
    { href: '/demand', label: 'Demand map', icon: 'pin' },
    { href: '/conversion', label: 'Booking conversion', icon: 'chart' },
    { href: '/service-quality', label: 'Service quality', icon: 'pulse' },
    { href: '/fare-reviews', label: 'Fare reviews', icon: 'file' },
    { href: '/forecast', label: 'Demand forecast', icon: 'chart' },
    { href: '/system-health', label: 'System health', icon: 'pulse' },
  ] },
  { label: 'Growth', items: [
    { href: '/announcements', label: 'Push announcements', icon: 'message', admin: true },
    { href: '/business', label: 'Business accounts', icon: 'briefcase', admin: true },
  ] },
];

const paths: Record<string, string> = {
  overview: 'M3 3h8v8H3z M15 3h6v8h-6z M3 15h8v6H3z M15 15h6v6h-6z',
  route: 'M5 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M19 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M7 8h8a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h8',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  message: 'M4 5h16v12H9l-5 4z',
  people: 'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 21v-2a7 7 0 0 1 14 0v2 M17 5a4 4 0 0 1 0 8 M19 15a6 6 0 0 1 3 6',
  check: 'M12 2l8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6z M8 12l3 3 5-6',
  gift: 'M3 9h18v4H3z M5 13v8h14v-8 M12 9v12 M12 9C4 9 5 2 9 4c2 1 3 5 3 5z M12 9c8 0 7-7 3-5-2 1-3 5-3 5z',
  sliders: 'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M15 9v6 M10 15v6',
  wallet: 'M4 6h15v14H4z M4 6l12-3v3 M15 11h6v5h-6z',
  file: 'M6 3h8l5 5v13H6z M14 3v6h5 M9 13h7 M9 17h7',
  chart: 'M3 21h18 M6 17v-5 M12 17V7 M18 17V3',
  pin: 'M12 22s8-8 8-14a8 8 0 0 0-16 0c0 6 8 14 8 14z M12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  briefcase: 'M3 8h18v12H3z M8 8V4h8v4 M3 12h18 M10 12v3h4v-3',
};

function NavIcon({ name }: { name: string }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="console-icon"><path d={paths[name]} /></svg>;
}

export function ConsoleNavigation({ admin, label }: { admin: boolean; label?: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const activeGroup = groups.find((g) => g.items.some((i) => pathname === i.href || (i.href !== '/' && pathname.startsWith(i.href + '/'))))?.label;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); toggle.current?.focus(); } };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);

  return <>
    <button ref={toggle} type="button" className="console-menu-toggle" aria-label={open ? 'Close navigation' : 'Open navigation'} aria-expanded={open} aria-controls="console-navigation" onClick={() => setOpen(!open)}>
      <span aria-hidden="true">{open ? '×' : '☰'}</span>
    </button>
    {open ? <button type="button" className="console-nav-backdrop" aria-label="Close navigation" onClick={() => { setOpen(false); toggle.current?.focus(); }} /> : null}
    <aside id="console-navigation" className={'console-sidebar' + (open ? ' is-open' : '')} aria-label="DrivX admin navigation">
      <Link href="/" className="console-brand" onClick={() => setOpen(false)}>
        <span className="console-brand-mark" aria-hidden="true">D</span>
        <span><strong>DrivX</strong><small>Admin workspace</small></span>
      </Link>
      <nav className="console-nav" aria-label="Operations">
        {groups.map((group) => {
          const items = group.items.filter((item) => !item.admin || admin);
          if (!items.length) return null;
          const isExpanded = expanded[group.label] ?? (group.label === 'Workspace' || group.label === activeGroup);
          return <section key={group.label} className="console-nav-group">
            <button type="button" aria-expanded={isExpanded} onClick={() => setExpanded((old) => ({ ...old, [group.label]: !isExpanded }))}>
              {group.label}<span aria-hidden="true">{isExpanded ? '⌄' : '›'}</span></button>
            {isExpanded ? <div>{items.map((item) => {
              const active = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href + '/'));
              return <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined}
                className={'console-nav-link' + (active ? ' is-active' : '')} onClick={() => { setOpen(false); setExpanded((old) => ({ ...old, [group.label]: true })); }}>
                <NavIcon name={item.icon} /><span>{item.label}</span>
              </Link>;
            })}</div> : null}
          </section>;
        })}
      </nav>
      {label ? <div className="console-sidebar-bottom"><span className="console-avatar">{label.slice(0, 1).toUpperCase()}</span>
        <span className="min-w-0"><strong title={label}>{label}</strong><small>{admin ? 'Administrator' : 'Operations staff'}</small></span></div> : null}
    </aside>
  </>;
}
