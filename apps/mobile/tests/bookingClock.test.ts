import { describe, expect, it } from 'vitest';
import { MIN_LEAD_MS, nextBookingClockWakeAt } from '../src/features/customer/bookingClock';

describe('booking clock', () => {
  const quarter = Date.UTC(2026, 11, 18, 10, 0);

  it('wakes when a new quarter-hour slot becomes necessary', () => {
    expect(nextBookingClockWakeAt(quarter + 500, null, null)).toBe(quarter + 1000);
    expect(nextBookingClockWakeAt(quarter + 1000, null, null)).toBe(quarter + 901_000);
  });

  it('wakes at quote expiry and when the selected pickup enters the notice window', () => {
    const now = quarter + 2000;
    const scheduled = now + MIN_LEAD_MS + 5000;
    expect(nextBookingClockWakeAt(now, scheduled, now + 3000)).toBe(now + 3000);
    expect(nextBookingClockWakeAt(now, scheduled, null)).toBe(now + 5001);
  });

  it('does not repeatedly wake for expired deadlines', () => {
    const now = quarter + 2000;
    expect(nextBookingClockWakeAt(now, now, now - 1)).toBe(quarter + 901_000);
  });
});
