/** Matches the minimum advance booking window enforced by the server. */
export const MIN_LEAD_MS = 30 * 60 * 1000;

const SLOT_MS = 15 * 60 * 1000;

/**
 * Wake only when a displayed booking decision can change. The slot formatter
 * treats the first second of a quarter hour as the boundary itself.
 */
export function nextBookingClockWakeAt(
  nowMs: number,
  scheduledForMs: number | null,
  quoteExpiresAtMs: number | null,
): number {
  const nextSlot = (Math.floor((nowMs - 1_000) / SLOT_MS) + 1) * SLOT_MS + 1_000;
  const noticeEnds = scheduledForMs === null ? null : scheduledForMs - MIN_LEAD_MS + 1;
  return Math.min(
    nextSlot,
    noticeEnds !== null && noticeEnds > nowMs ? noticeEnds : Infinity,
    quoteExpiresAtMs !== null && quoteExpiresAtMs > nowMs ? quoteExpiresAtMs : Infinity,
  );
}
