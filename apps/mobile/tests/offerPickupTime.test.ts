import { describe, expect, it } from 'vitest';
import { formatOfferPickupTime } from '../src/features/driver/offerPickupTime';

describe('driver offer pickup time', () => {
  it('shows the requested date and time in IST, including a date rollover', () => {
    const label = formatOfferPickupTime(Date.UTC(2026, 11, 22, 20, 0));
    expect(label).toMatch(/23 Dec 2026/i);
    expect(label).toMatch(/01:30\s*am/i);
    expect(label).toContain('IST');
  });

  it('handles immediate bookings and invalid timestamps', () => {
    expect(formatOfferPickupTime(null)).toBe('As soon as possible');
    expect(formatOfferPickupTime(NaN)).toBe('Pickup time unavailable');
  });
});
