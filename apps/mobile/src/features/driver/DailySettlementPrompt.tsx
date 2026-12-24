import { useState } from 'react';
import { Modal, View } from 'react-native';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import { formatINR } from '@drivx/domain';
import { useDriverTrip } from './trip-control';
import { indiaDailySettlementCutoffReached, useDriverDues } from './profile';
import { payDriverDue, prepareDailyDriverSettlement } from './payments';

/** Full-screen EOD collection prompt, shared by every driver tab. */
export function DailySettlementPrompt() {
  const theme = useTheme();
  const dues = useDriverDues();
  const trip = useDriverTrip();
  const [paying, setPaying] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const visible = trip.isSuccess && !dues.loading && !dues.unreadable && !trip.data &&
    dues.todayAccruedPaise > 0 && indiaDailySettlementCutoffReached();

  async function payToday() {
    if (paying) return;
    setPaying(true);
    setMessage(null);
    const prepared = await prepareDailyDriverSettlement();
    if (!prepared.ok) {
      setMessage(prepared.message);
      setPaying(false);
      return;
    }
    if (prepared.dueIds.length === 0) {
      setMessage('No unpaid DrivX balance was found. Refresh the screen and check your ledger.');
      setPaying(false);
      return;
    }
    // Normally this is the single daily aggregate. If a trip ended after an
    // earlier settlement was already prepared, Cashfree presents the next
    // immutable charge and this prompt stays up for any remaining balance.
    const result = await payDriverDue(prepared.dueIds[0]!);
    if (!result.ok) setMessage(result.message);
    else if (prepared.dueIds.length > 1) setMessage(`Cashfree opened for ${formatINR(result.amountPaise)}. Pay the remaining settlement too; new bookings resume after the full balance is confirmed.`);
    else setMessage(`Cashfree opened for ${formatINR(result.amountPaise)}. New bookings resume after payment is confirmed.`);
    setPaying(false);
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => undefined}
    >
      <View style={{ flex: 1, justifyContent: 'center', padding: theme.spacing.lg, backgroundColor: 'rgba(10, 15, 28, 0.66)' }}>
        <Card style={{ gap: theme.spacing.md }}>
          <Text variant="overline" tone="primary">10 PM IST · DAILY CLOSE</Text>
          <Text variant="heading" tone="brand">DrivX payment due</Text>
          <Text variant="body" tone="muted">
          Your unpaid trip commissions and approved penalties add up to:
          </Text>
          <Text variant="fare" tone="brand">{formatINR(dues.todayAccruedPaise)}</Text>
          <Text variant="caption" tone="muted">
            Pay through Cashfree to receive new bookings again. The amount clears only after Cashfree confirms it.
          </Text>
          <Button
            label={paying ? 'Preparing Cashfree…' : `Pay combined balance · ${formatINR(dues.todayAccruedPaise)}`}
            appearance="primary"
            hoverEffect
            onPress={() => void payToday()}
            loading={paying}
            disabled={paying}
            fullWidth
          />
          {message ? <Text variant="caption" tone="danger" accessibilityRole="alert">{message}</Text> : null}
        </Card>
      </View>
    </Modal>
  );
}
