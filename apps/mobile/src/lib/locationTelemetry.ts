/**
 * Location providers may use negative speed as an "unknown" sentinel. Keep
 * that provider value out of API payloads; the server stores unknown as null.
 */
export function safeSpeedMps(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 200
    ? value
    : null;
}

/** Providers use null, -1, and 0 when a compass heading is unavailable. */
export function safeHeadingDegrees(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 360
    ? value
    : null;
}
