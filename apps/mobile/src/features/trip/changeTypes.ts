import type { FareBreakdown, Place } from '@drivx/domain';

export type TripChange = {
  id: string;
  kind: 'schedule' | 'destination' | 'extension';
  stage: 'preview' | 'awaiting_driver';
  expiresAtMs: number;
  scheduledForMs: number | null;
  destination: Place | null;
  plannedEndAtMs: number | null;
  projectedFare: FareBreakdown;
  previousTotalPaise: number;
};

export function tripChangeOf(value: unknown): TripChange | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<TripChange>;
  if (typeof v.id !== 'string' || !['schedule', 'destination', 'extension'].includes(String(v.kind)) ||
    !['preview', 'awaiting_driver'].includes(String(v.stage)) || typeof v.expiresAtMs !== 'number' ||
    !v.projectedFare || typeof v.projectedFare.totalPaise !== 'number') return null;
  return v as TripChange;
}
