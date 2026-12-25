import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Button, Card, Divider, Screen, ScreenHeader, StateView, StatusPill, Text, useTheme } from '@drivx/ui';
import { formatINR } from '@drivx/domain';
import {
  indiaDailySettlementCutoffReached,
  isDueCollectible,
  useDriverDues,
  type DriverDueRow,
} from '../../features/driver/profile';
import { payDriverDue, prepareDailyDriverSettlement } from '../../features/driver/payments';

function todayIndia() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

/** A trip-wise ledger: open charges, the 10 PM aggregate and saved payment history. */
export default function DriverDues() {
  const theme = useTheme();
  const dues = useDriverDues();
  const [payingId, setPayingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedSettlementIds, setExpandedSettlementIds] = useState<string[]>([]);
  const cutoffReached = indiaDailySettlementCutoffReached();
  const today = todayIndia();

  const settlements = dues.rows.filter((row) => row.kind === 'daily_settlement');
  const settlementIds = new Set(settlements.map((row) => row.id));
  const linkedWithoutParent = dues.rows.filter((row) => row.dailySettlementDueId && !settlementIds.has(row.dailySettlementDueId));
  const tripUnpaid = [
    ...dues.rows.filter((row) => row.status === 'unpaid' && !row.dailySettlementDueId && row.kind !== 'daily_settlement' && row.kind !== 'onboarding_fee'),
    ...settlements.filter((row) => row.status === 'unpaid' && !row.dailySettlementDueId),
    ...linkedWithoutParent.filter((row) => row.status === 'unpaid'),
  ].sort((a, b) => (b.settlementDay ?? '').localeCompare(a.settlementDay ?? '') || a.id.localeCompare(b.id));
  const otherUnpaid = dues.rows.filter((row) => row.status === 'unpaid' && row.kind === 'onboarding_fee');
  const paymentHistory = [
    ...dues.rows.filter((row) => row.status === 'paid' && !row.dailySettlementDueId),
    ...linkedWithoutParent.filter((row) => row.status === 'paid'),
  ].sort((a, b) => (b.settlementDay ?? '').localeCompare(a.settlementDay ?? '') || b.id.localeCompare(a.id));
  const ledgerBalancePaise = dues.rows.reduce((sum, row) =>
    row.status === 'unpaid' && !row.dailySettlementDueId ? sum + row.totalPaise : sum, 0);

  async function payRow(row: DriverDueRow) {
    if (payingId) return;
    if (row.kind === 'onboarding_fee') {
      router.push('/(driver)/documents');
      return;
    }
    setPayingId(row.id);
    setNotice(null);
    try {
      const result = await payDriverDue(row.id);
      setNotice(result.ok
        ? `Cashfree opened for ${formatINR(result.amountPaise)}. The row changes to Paid after DrivX confirms payment.`
        : result.message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Cashfree could not open. Try again.');
    } finally {
      setPayingId(null);
    }
  }

  async function payCombined() {
    if (payingId) return;
    setPayingId('combined');
    setNotice(null);
    try {
      const prepared = await prepareDailyDriverSettlement();
      if (!prepared.ok) {
        setNotice(prepared.message);
        return;
      }
      if (prepared.dueIds.length === 0) {
        setNotice('No unpaid trip balance was found. Refresh and check the trip list below.');
        return;
      }
      const result = await payDriverDue(prepared.dueIds[0]!);
      setNotice(result.ok
        ? `Cashfree opened for ${formatINR(result.amountPaise)}. ${prepared.dueIds.length > 1 ? 'After this payment, pay the remaining settlement from the list below.' : 'The row changes to Paid after DrivX confirms payment.'}`
        : result.message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Cashfree could not open. Try again.');
    } finally {
      setPayingId(null);
    }
  }

  function renderDue(row: DriverDueRow, section: 'trip' | 'other' | 'history') {
    const paid = row.status === 'paid';
    const isSettlement = row.kind === 'daily_settlement';
    const accruing = !paid && !cutoffReached && row.settlementDay !== null && row.settlementDay <= today && row.kind !== 'onboarding_fee';
    const dueNow = isDueCollectible(row);
    const status = paid
      ? 'Paid'
      : row.dailySettlementDueId
        ? 'In 10 PM settlement'
        : dueNow
          ? 'Pay now'
          : accruing
            ? 'Adds to 10 PM'
            : 'Unpaid';
    const tone = paid ? 'success' : dueNow ? 'warning' : accruing ? 'info' : 'warning';
    const expanded = expandedSettlementIds.includes(row.id);
    const details = row.childBreakdown;

    return (
      <Card key={row.id} style={{ gap: theme.spacing.sm }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: theme.spacing.md }}>
          <View style={{ flex: 1, minWidth: 0, gap: theme.spacing.xxs }}>
            <Text variant="bodyStrong" tone="brand">{row.title}</Text>
            {row.bookingId && !isSettlement ? <Text variant="caption" tone="muted">Booking ID · {row.bookingId}</Text> : null}
            {isSettlement && row.settlementDay ? <Text variant="caption" tone="muted">{row.settlementDay} · daily close at 10 PM IST</Text> : null}
          </View>
          <StatusPill label={status} tone={tone} />
        </View>

        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: theme.spacing.md }}>
          <Text variant="caption" tone="muted">
            {row.kind === 'daily_settlement'
              ? 'Trip commissions and approved penalties in this settlement'
              : row.kind === 'commission'
                ? `Trip commission${row.rate === null ? '' : ` · ${Math.round(row.rate * 100)}%`}`
                : row.kind === 'speed_penalty'
                  ? 'Admin-approved speed penalty'
                  : row.kind === 'late_arrival_penalty'
                    ? 'Late-start penalty'
                    : 'One-time driver onboarding fee'}
          </Text>
          <Text variant="bodyStrong" tone="default">{formatINR(row.totalPaise)}</Text>
        </View>

        {isSettlement && details.length > 0 ? (
          <>
            <Divider />
            <Button
              label={`${expanded ? 'Hide' : 'See'} ${details.length} trip charge${details.length === 1 ? '' : 's'}`}
              appearance="ghost"
              size="sm"
              onPress={() => setExpandedSettlementIds((current) => current.includes(row.id)
                ? current.filter((id) => id !== row.id)
                : [...current, row.id])}
            />
            {expanded ? details.map((item, index) => (
              <View key={`${item.bookingId ?? item.title}-${index}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.spacing.md }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text variant="caption" tone="default">{item.title}</Text>
                  {item.bookingId ? <Text variant="caption" tone="faint">Booking ID · {item.bookingId}</Text> : null}
                </View>
                <Text variant="caption" tone="muted">{formatINR(item.totalPaise)}</Text>
              </View>
            )) : null}
          </>
        ) : null}

        {!paid && row.kind === 'onboarding_fee' ? (
          <Button label="Open document checklist" appearance="secondary" size="sm" onPress={() => router.push('/(driver)/documents')} fullWidth />
        ) : !paid && section !== 'history' ? (
          !row.dailySettlementDueId && !(isSettlement && cutoffReached) ? (
            <Button
              label={payingId === row.id ? 'Opening Cashfree…' : `Pay ${isSettlement ? 'settlement' : 'this trip'} · ${formatINR(row.totalPaise)}`}
              appearance="primary"
              size="sm"
              loading={payingId === row.id}
              disabled={payingId !== null}
              onPress={() => void payRow(row)}
              fullWidth
            />
          ) : !isSettlement && cutoffReached ? (
            <Text variant="caption" tone="warning">10 PM settlement ke saath payment karein. Ek trip ki payment alag se ab band hai.</Text>
          ) : null
        ) : null}
      </Card>
    );
  }

  return (
    <Screen>
      <View style={{ gap: theme.spacing.md }}>
        <ScreenHeader title="DrivX balance" subtitle="Har trip ka hisaab aur payment yahan dekhein." />

        {dues.loading ? <StateView kind="loading" message="Balance check ho raha hai…" /> : null}
        {dues.unreadable ? (
          <StateView kind="error" title="Balance load nahi hua" message="DrivX ledger abhi nahi khul saka. Thodi der baad phir try karein." />
        ) : null}

        {!dues.loading && !dues.unreadable ? (
          <>
            <Card tone={dues.todayAccruedPaise > 0 ? 'brand' : 'flat'} style={{ gap: theme.spacing.sm }}>
              <Text variant="overline" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'primary'}>Daily close · 10 PM IST</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: theme.spacing.md }}>
                <View style={{ flex: 1, minWidth: 0, gap: theme.spacing.xxs }}>
                  <Text variant="subheading" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'default'}>Aaj ka DrivX balance</Text>
                  <Text variant="caption" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'muted'}>
                    {cutoffReached
                      ? '10 PM ho gaye. Baki payment confirm hone tak nayi booking nahi milegi.'
                      : 'Har trip ka commission yahan judta hai. Trip-wise pay karein ya aaj ka total 10 PM tak chukayein.'}
                  </Text>
                </View>
                <Text variant="heading" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'brand'}>{formatINR(dues.todayAccruedPaise)}</Text>
              </View>
              <Text variant="caption" tone={dues.todayAccruedPaise > 0 ? 'onBrand' : 'muted'}>
                Total unpaid DrivX balance: {formatINR(ledgerBalancePaise)}
              </Text>
              {cutoffReached && dues.todayAccruedPaise > 0 ? (
                <Button
                  label={payingId === 'combined' ? 'Cashfree khul raha hai…' : `Aaj ka settlement pay karein · ${formatINR(dues.todayAccruedPaise)}`}
                  appearance="secondary"
                  loading={payingId === 'combined'}
                  disabled={payingId !== null}
                  onPress={() => void payCombined()}
                  fullWidth
                />
              ) : null}
            </Card>

            <View style={{ gap: theme.spacing.sm }}>
              <Text variant="subheading" tone="brand">Trip-wise dues</Text>
              <Text variant="caption" tone="muted">Kaunsi trip ka kitna commission baaki hai, ya 10 PM settlement mein gaya hai, yahan dikhega.</Text>
              {tripUnpaid.length === 0 ? (
                <Card tone="flat"><Text variant="caption" tone="muted">Abhi koi unpaid trip charge nahi hai.</Text></Card>
              ) : tripUnpaid.map((row) => renderDue(row, 'trip'))}
            </View>

            {otherUnpaid.length > 0 ? (
              <View style={{ gap: theme.spacing.sm }}>
                <Text variant="subheading" tone="brand">Other amount due</Text>
                {otherUnpaid.map((row) => renderDue(row, 'other'))}
              </View>
            ) : null}

            {paymentHistory.length > 0 ? (
              <View style={{ gap: theme.spacing.sm }}>
                <Text variant="subheading" tone="brand">Paid · saved record</Text>
                <Text variant="caption" tone="muted">Payment ke baad record yahan rahega; unpaid balance mein dobara nahi jodega.</Text>
                {paymentHistory.map((row) => renderDue(row, 'history'))}
              </View>
            ) : null}

            {notice ? <Text variant="caption" tone="muted" accessibilityRole="alert">{notice}</Text> : null}
          </>
        ) : null}
      </View>
    </Screen>
  );
}
