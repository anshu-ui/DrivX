import { useState } from 'react';
import { View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import { useSession } from '../auth/AuthProvider';
import { dateTime } from '../customer/labels';

type Duty = { bookingId: string; reference: string; status: string; startAtMs: number | null;
  estimatedEndAtMs: number | null; plannedEndAtMs: number | null; pickup: string };
type Calendar = { rows: Duty[]; limited: boolean; checkedAtMs: number; bufferMinutes: number };

export function DriverDutyCalendar() {
  const theme = useTheme();
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const calendar = useQuery({
    queryKey: ['driverDutyCalendar', user?.uid ?? 'anon'], enabled: Boolean(user && open),
    queryFn: () => callFunction<unknown, Calendar>(firebase(), 'getDriverDutyCalendar', {}),
    staleTime: 30_000,
  });
  const rows = calendar.data?.rows ?? [];
  const end = (r: Duty) => r.plannedEndAtMs ?? r.estimatedEndAtMs;
  const overlaps = (r: Duty) => rows.some((other) => other.bookingId !== r.bookingId &&
    r.startAtMs !== null && other.startAtMs !== null &&
    r.startAtMs < (end(other) ?? other.startAtMs) + (calendar.data?.bufferMinutes ?? 30) * 60_000 &&
    other.startAtMs < (end(r) ?? r.startAtMs) + (calendar.data?.bufferMinutes ?? 30) * 60_000);
  return <Card style={{ gap: theme.spacing.sm }}>
    <Text variant="subheading" tone="brand">Duty calendar</Text>
    <Button appearance="secondary" label={open ? 'Hide next 7 days' : 'View next 7 days'} onPress={() => setOpen(!open)} />
    {open ? <>
      {calendar.isPending ? <Text variant="caption">Loading duties…</Text> : null}
      {calendar.isError ? <Text variant="caption" accessibilityRole="alert">Could not load the duty calendar.</Text> : null}
      <Button size="sm" appearance="secondary" label="Refresh calendar" disabled={calendar.isFetching} onPress={() => void calendar.refetch()} />
      {calendar.data ? <>
        <Text variant="caption" tone="muted">Assigned duties · Allow a {calendar.data.bufferMinutes}-minute travel buffer. End times are estimates.</Text>
        {!rows.length ? <Text variant="caption" tone="muted">No assigned duties in this period.</Text> : null}
        {rows.map((row) => <View key={row.bookingId} style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingVertical: 10, gap: 4 }}>
          <Text variant="bodyStrong">{dateTime(row.startAtMs)} · {row.reference}</Text>
          <Text variant="caption" tone="muted">{row.pickup} · {row.status.replaceAll('_', ' ')}</Text>
          {end(row) ? <Text variant="caption" tone="muted">Estimated end · {dateTime(end(row))}</Text> : null}
          {overlaps(row) ? <Text variant="caption" tone="danger">Possible overlap or short travel buffer. Contact support.</Text> : null}
        </View>)}
        {calendar.data.limited ? <Text variant="caption" tone="muted">Only the first 100 assigned records were checked.</Text> : null}
      </> : null}
    </> : null}
  </Card>;
}
