/** Coarse areas keep individual pickup and driver coordinates out of reports. */
export function areaCell(lat: unknown, lng: unknown) {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) ||
    Math.abs(lat) > 85 || Math.abs(lng) > 180) return null;
  const y = Math.floor(lat * 20);
  const x = Math.floor(lng * 20);
  return { id: `${y}:${x}`, lat: (y + 0.5) / 20, lng: (x + 0.5) / 20 };
}

export function insightWindow(period: 'today' | '24h' | '7d', now: number) {
  if (period === '24h') return now - 86_400_000;
  if (period === '7d') return now - 7 * 86_400_000;
  const ist = new Date(now + 330 * 60_000);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000;
}

export const FUNNEL_STAGES = ['opened', 'fare_shown', 'submitted', 'confirmed', 'submit_failed'] as const;
export type FunnelStage = typeof FUNNEL_STAGES[number];
export function funnelCounts(rows: Array<Record<string, unknown>>) {
  const counts = { opened: 0, fare_shown: 0, submitted: 0, confirmed: 0, submit_failed: 0 };
  for (const row of rows) for (const stage of FUNNEL_STAGES) if (row[stage] === true) counts[stage]++;
  return counts;
}
