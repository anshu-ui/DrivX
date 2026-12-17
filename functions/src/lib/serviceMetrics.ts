import { areaCell } from './insightMetrics';

type Row = Record<string, unknown>;
const object = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {};
const string = (v: unknown): string => typeof v === 'string' ? v : '';
export function milliseconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') {
    const n: unknown = value.toMillis();
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  }
  return null;
}

export function qualityMetrics(rows: Row[]) {
  const drivers = new Map<string, { uid: string; name: string; completed: number; cancelled: number; scheduledArrivals: number; onTime: number; ratings: number; ratingSum: number }>();
  let completed = 0; let cancelled = 0; let lateUnstarted = 0;
  const now = Date.now();
  for (const row of rows) {
    const status = string(row.status);
    if (status === 'completed') completed++;
    if (status === 'cancelled') cancelled++;
    const scheduled = milliseconds(row.scheduledForMs);
    if (['assigned', 'driver_en_route'].includes(status) && scheduled !== null && now - scheduled >= 15 * 60_000) lateUnstarted++;
    const uid = string(row.assignedDriverUid);
    if (!uid) continue;
    const card = object(row.driver);
    const d = drivers.get(uid) ?? { uid, name: string(card.fullName) || 'Driver', completed: 0, cancelled: 0, scheduledArrivals: 0, onTime: 0, ratings: 0, ratingSum: 0 };
    if (status === 'completed') d.completed++;
    if (status === 'cancelled' && object(row.cancellation).by === 'driver') d.cancelled++;
    const arrived = milliseconds(row.arrivalConfirmedAtMs);
    if (scheduled !== null && arrived !== null) {
      d.scheduledArrivals++;
      if (arrived <= scheduled + 5 * 60_000) d.onTime++;
    }
    if (typeof row.customerRating === 'number' && row.customerRating >= 1 && row.customerRating <= 5) {
      d.ratings++; d.ratingSum += row.customerRating;
    }
    drivers.set(uid, d);
  }
  return { completed, cancelled, lateUnstarted, drivers: [...drivers.values()].map((d) => ({
    ...d, rating: d.ratings ? Math.round(d.ratingSum / d.ratings * 10) / 10 : null,
  })).sort((a, b) => b.completed - a.completed) };
}

/** Same weekday/hour over eight complete weeks, with zero-demand weeks included. */
export function demandForecast(rows: Row[], now: number) {
  const hourMs = 3_600_000;
  const offset = 330 * 60_000;
  const currentHour = Math.floor((now + offset) / hourMs) * hourMs - offset;
  const start = currentHour - 56 * 24 * hourMs;
  const cells = new Map<string, { id: string; lat: number; lng: number; zone: string; hour: number; count: number; weeks: Set<number> }>();
  let usable = 0;
  for (const row of rows) {
    const created = milliseconds(row.createdAtMs);
    const pickupTime = milliseconds(row.scheduledForMs) ?? created;
    const loc = object(object(row.pickup).location);
    const cell = areaCell(loc.lat, loc.lng);
    if (!cell || pickupTime === null || pickupTime < start || pickupTime >= currentHour) continue;
    if (row.status === 'cancelled' || row.status === 'expired') continue;
    const date = new Date(pickupTime + offset);
    const target = new Date(currentHour + offset);
    // Only hours in the next 24 hours are relevant to this forecast.
    const weekdayHour = date.getUTCDay() * 24 + date.getUTCHours();
    const targetWeekdayHour = target.getUTCDay() * 24 + target.getUTCHours();
    const hour = (weekdayHour - targetWeekdayHour + 168) % 168;
    if (hour >= 24) continue;
    const key = cell.id + ':' + hour;
    const entry = cells.get(key) ?? { ...cell, zone: string(row.zoneId), hour, count: 0, weeks: new Set<number>() };
    entry.count++;
    entry.weeks.add(Math.floor((pickupTime - start) / (7 * 24 * hourMs)));
    cells.set(key, entry); usable++;
  }
  return { usable, startMs: currentHour, cells: [...cells.values()].map(({ weeks, ...cell }) => ({
    ...cell, expected: Math.round(cell.count / 8 * 10) / 10, observedWeeks: weeks.size,
    windowStartMs: currentHour + cell.hour * hourMs,
  })).sort((a, b) => b.expected - a.expected).slice(0, 40) };
}
