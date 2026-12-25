import { describe, expect, it } from 'vitest';
import {
  blockingDriverDues,
  dueAccruesToSettlement,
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

  it('blocks yesterday’s dated commission immediately, while undated legacy dues retain the cutoff', () => {
    const old = { status: 'unpaid', kind: 'commission', settlementDay: '2026-12-23', totalPaise: 2_000 };
    const legacy = { status: 'unpaid', kind: 'commission', totalPaise: 2_000 };
    expect(dueBlocksNewDriverWork(old, beforeCutoff)).toBe(true);
    expect(dueBlocksNewDriverWork(legacy, beforeCutoff)).toBe(false);
    expect(dueAccruesToSettlement(old, today)).toBe(true);
    expect(dueAccruesToSettlement(legacy, today)).toBe(true);
    expect(dueBlocksNewDriverWork(old, atCutoff)).toBe(true);
    expect(dueBlocksNewDriverWork(legacy, atCutoff)).toBe(true);
    expect(dueAccruesToSettlement({ ...old, settlementDay: '2026-12-25' }, today)).toBe(false);
  });

  it('blocks a previous unpaid daily aggregate as overdue and still carries it into the current close', () => {
    const previous = { status: 'unpaid', kind: 'daily_settlement', settlementDay: '2026-12-23', totalPaise: 14_000 };
    expect(dueBlocksNewDriverWork(previous, beforeCutoff)).toBe(true);
    expect(dueAccruesToSettlement(previous, today)).toBe(true);
    expect(dueBlocksNewDriverWork({ status: 'unpaid', kind: 'daily_settlement', settlementDay: today }, beforeCutoff)).toBe(false);
    expect(dueBlocksNewDriverWork({ status: 'unpaid', kind: 'daily_settlement', settlementDay: today }, atCutoff)).toBe(true);
    expect(dueAccruesToSettlement({ ...previous, dailySettlementDueId: `daily_settlement_${today}` }, today)).toBe(false);
    expect(dueAccruesToSettlement({ status: 'unpaid', kind: 'daily_settlement', settlementDay: today }, today)).toBe(false);
  });

  it('holds a ₹69.16 commission from yesterday when the driver tries Duty the next morning', () => {
    const yesterday = { status: 'unpaid', kind: 'commission', settlementDay: '2026-12-24', totalPaise: 6_916 };
    const nextMorning = Date.parse('2026-12-25T04:30:00.000Z'); // 10:00 IST
    expect(dueBlocksNewDriverWork(yesterday, nextMorning)).toBe(true);
    expect(blockingDriverDues([yesterday], nextMorning)).toEqual([yesterday]);
    expect(dueAccruesToSettlement(yesterday, '2026-12-25')).toBe(true);
  });

  it('lets a driver continue with many legacy rows, then blocks the whole balance at cutoff', () => {
    const legacy = Array.from({ length: 69 }, (_, index) => ({
      status: 'unpaid', kind: 'commission', bookingId: `booking-${index}`, totalPaise: 2_000,
    }));
    expect(blockingDriverDues(legacy, beforeCutoff)).toEqual([]);
    expect(blockingDriverDues(legacy, atCutoff)).toHaveLength(69);
  });

  it('does not block for a settled row', () => {
    expect(dueBlocksNewDriverWork({ status: 'paid', kind: 'daily_settlement', settlementDay: today }, atCutoff)).toBe(false);
  });
});
