export type DriverDuePolicyRow = {
  kind: string;
  status: 'paid' | 'unpaid';
  settlementDay: string | null;
  dailySettlementDueId: string | null;
};

export function todayIndia(nowMs: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(nowMs));
}

export function indiaDailySettlementCutoffReached(nowMs: number = Date.now()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23',
  }).format(new Date(nowMs)));
  return hour >= 22;
}

/** Today's balance is payable at 10 PM IST; a previous day's unpaid balance is overdue. */
export function isDueCollectible(row: DriverDuePolicyRow, nowMs: number = Date.now()): boolean {
  if (row.status !== 'unpaid' || row.dailySettlementDueId) return false;
  if (row.kind === 'commission' || row.kind === 'speed_penalty' || row.kind === 'late_arrival_penalty' || row.kind === 'daily_settlement') {
    const today = todayIndia(nowMs);
    if (row.settlementDay && row.settlementDay > today) return false;
    if (row.settlementDay && row.settlementDay < today) return true;
    return indiaDailySettlementCutoffReached(nowMs);
  }
  return true;
}
