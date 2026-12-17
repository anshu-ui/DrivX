import type { ReactNode } from 'react';

export function ChartCard({ title, detail, action, children }: { title: string; detail?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="console-card">
    <div className="console-card-heading"><div><h2>{title}</h2>{detail ? <p>{detail}</p> : null}</div>{action}</div>
    {children}
  </section>;
}

export function BarSeries({ rows, label, sparse = false }: { rows: Array<{ label: string; value: number }>; label: string; sparse?: boolean }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return <figure className="console-chart" aria-label={label}>
    <div className="console-chart-plot" aria-hidden="true">
      {rows.map((row, index) => <div className="console-chart-column" key={row.label}>
        <div className="console-chart-track"><span title={row.label + ' · ' + row.value} style={{ height: (row.value / max * 100) + '%' }} /></div>
        <span className="console-chart-tick">{!sparse || index % 3 === 0 ? row.label : '\u00a0'}</span>
      </div>)}
    </div>
    <figcaption className="sr-only">{label}. {rows.map((row) => row.label + ': ' + row.value).join(', ')}</figcaption>
  </figure>;
}

export function ProgressRows({ rows }: { rows: Array<{ label: string; value: number; detail?: string }> }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return <div className="console-progress-list">{rows.map((row) => <div key={row.label} className="console-progress-row">
    <div><span>{row.label}</span><strong>{row.detail ?? row.value}</strong></div>
    <div className="console-progress-track"><span style={{ width: (row.value / max * 100) + '%' }} /></div>
  </div>)}</div>;
}
