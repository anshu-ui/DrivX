import { describe, expect, it } from 'vitest';
import { indiaDailySettlementCutoffReached, isDueCollectible } from '../src/features/driver/duePolicy';

const beforeCutoff = Date.parse('2026-12-25T16:29:59.000Z'); // 21:59:59 IST
const atCutoff = Date.parse('2026-12-25T16:30:00.000Z'); // 22:00 IST

describe('driver due display and gate policy', () => {
  it('shows today’s trip balance as payable at 10 PM India time', () => {
    const due = { status: 'unpaid' as const, kind: 'commission', settlementDay: '2026-12-25', dailySettlementDueId: null };
    expect(indiaDailySettlementCutoffReached(beforeCutoff)).toBe(false);
    expect(isDueCollectible(due, beforeCutoff)).toBe(false);
    expect(isDueCollectible(due, atCutoff)).toBe(true);
  });

  it('shows yesterday’s unpaid ₹69.16 as overdue the next morning', () => {
    const due = { status: 'unpaid' as const, kind: 'commission', settlementDay: '2026-12-24', dailySettlementDueId: null };
    const nextMorning = Date.parse('2026-12-25T04:30:00.000Z'); // 10:00 IST
    expect(isDueCollectible(due, nextMorning)).toBe(true);
  });

  it('does not count a paid row or a child already included in a daily settlement', () => {
    const paid = { status: 'paid' as const, kind: 'commission', settlementDay: '2026-12-24', dailySettlementDueId: null };
    const child = { status: 'unpaid' as const, kind: 'commission', settlementDay: '2026-12-24', dailySettlementDueId: 'daily_settlement_2026-12-24' };
    expect(isDueCollectible(paid, Date.parse('2026-12-25T04:30:00.000Z'))).toBe(false);
    expect(isDueCollectible(child, Date.parse('2026-12-25T04:30:00.000Z'))).toBe(false);
  });
});
