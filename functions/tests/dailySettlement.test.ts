import { describe, expect, it } from 'vitest';
import {
  blockingDriverDues,
  dueBlocksNewDriverWork,
  indiaSettlementCutoffReached,
  indiaSettlementDay,
} from '../src/lib/dues';

const beforeCutoff = Date.parse('2026-12-24T16:29:59.000Z'); // 21:59:59 IST
const atCutoff = Date.parse('2026-12-24T16:30:00.000Z'); // 22:00:00 IST
const today = '2026-12-24';

describe('driver EOD dues gate', () => {
  it('uses the India-local 10 PM boundary, including the exact cutoff minute', () => {
    expect(indiaSettlementDay(beforeCutoff)).toBe(today);
    expect(indiaSettlementCutoffReached(beforeCutoff)).toBe(false);
    expect(indiaSettlementCutoffReached(atCutoff)).toBe(true);
  });

  it('lets today’s unpaid trip commission accrue before 10 PM, then blocks new work', () => {
    const due = { status: 'unpaid', kind: 'commission', settlementDay: today, totalPaise: 2_000 };
    expect(dueBlocksNewDriverWork(due, beforeCutoff)).toBe(false);
    expect(dueBlocksNewDriverWork(due, atCutoff)).toBe(true);
  });

  it('holds same-day safety and late-start penalties to the same daily cutoff', () => {
    for (const kind of ['speed_penalty', 'late_arrival_penalty']) {
      const due = { status: 'unpaid', kind, settlementDay: today, totalPaise: 5_000 };
      expect(dueBlocksNewDriverWork(due, beforeCutoff)).toBe(false);
      expect(dueBlocksNewDriverWork(due, atCutoff)).toBe(true);
    }
  });

  it('does not count children again after they are linked to the daily settlement', () => {
    const child = { status: 'unpaid', kind: 'commission', settlementDay: today, dailySettlementDueId: `daily_settlement_${today}` };
    expect(dueBlocksNewDriverWork(child, atCutoff)).toBe(false);
    expect(blockingDriverDues([child], atCutoff)).toEqual([]);
  });

  it('keeps older or undated trip dues blocking, and keeps the EOD parent blocking', () => {
    expect(dueBlocksNewDriverWork({ status: 'unpaid', kind: 'commission', settlementDay: '2026-12-23' }, beforeCutoff)).toBe(true);
    expect(dueBlocksNewDriverWork({ status: 'unpaid', kind: 'commission' }, beforeCutoff)).toBe(true);
    expect(dueBlocksNewDriverWork({ status: 'unpaid', kind: 'daily_settlement', settlementDay: today }, beforeCutoff)).toBe(true);
  });

  it('does not block for a settled row', () => {
    expect(dueBlocksNewDriverWork({ status: 'paid', kind: 'daily_settlement', settlementDay: today }, atCutoff)).toBe(false);
  });
});
