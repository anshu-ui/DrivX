import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import { callFunction } from '@drivx/firebase-client';
import { firebase } from '../../lib/firebase';
import { useSession } from '../auth/AuthProvider';

type Template = { bookingId: string; name: string };

export function QuickTripTemplates() {
  const theme = useTheme();
  const { user } = useSession();
  const client = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const templates = useQuery({
    queryKey: ['tripTemplates', user?.uid ?? 'anon'], enabled: Boolean(user),
    queryFn: () => callFunction<unknown, { rows: Template[] }>(firebase(), 'getTripTemplates', {}),
  });
  async function remove(bookingId: string) {
    setRemoving(bookingId); setNotice(null);
    try {
      await callFunction(firebase(), 'manageTripTemplate', { action: 'delete', bookingId });
      await client.invalidateQueries({ queryKey: ['tripTemplates'] });
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not remove the template.'); }
    finally { setRemoving(null); }
  }
  if (!user || (!templates.data?.rows.length && !templates.isError && !notice)) return null;
  return <Card style={{ gap: theme.spacing.sm }}>
    <Text variant="subheading" tone="brand">Quick bookings</Text>
    <Text variant="caption" tone="muted">Open a saved trip to review the route and get a fresh fare.</Text>
    {templates.data?.rows.map((row) => <View key={row.bookingId} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={'Book ' + row.name}
        onPress={() => router.push({ pathname: '/(customer)', params: { rebookBookingId: row.bookingId } })}
        style={{ flex: 1, paddingVertical: 10 }}>
        <Text variant="bodyStrong" tone="brand">{row.name}  ›</Text>
      </Pressable>
      <Button size="sm" appearance="secondary" label="Remove" disabled={removing !== null} onPress={() => void remove(row.bookingId)} />
    </View>)}
    {templates.isError ? <Button size="sm" appearance="secondary" label="Retry loading" onPress={() => void templates.refetch()} /> : null}
    {notice ? <Text variant="caption" accessibilityRole="alert">{notice}</Text> : null}
  </Card>;
}

export function SaveTripTemplate({ bookingId }: { bookingId: string }) {
  const theme = useTheme();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  async function save() {
    setBusy(true); setNotice(null);
    try {
      await callFunction(firebase(), 'manageTripTemplate', { action: 'save', bookingId, name: name.trim() });
      await client.invalidateQueries({ queryKey: ['tripTemplates'] });
      setOpen(false); setNotice('Saved to Quick bookings.');
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not save this trip.'); }
    finally { setBusy(false); }
  }
  return <View style={{ gap: theme.spacing.xs }}>
    <Button label={open ? 'Cancel saving' : 'Save as quick booking'} appearance="secondary" onPress={() => { setOpen(!open); setNotice(null); }} />
    {open ? <>
      <Text variant="caption" tone="muted">Give this route a name, such as Office or Airport.</Text>
      <TextInput value={name} onChangeText={setName} maxLength={32} placeholder="Route name" placeholderTextColor={theme.colors.textFaint}
        style={{ borderWidth: 1, borderColor: theme.colors.border, color: theme.colors.text, borderRadius: 10, paddingHorizontal: 12, minHeight: 46 }} />
      <Button label="Save route" loading={busy} disabled={busy || name.trim().length < 2} onPress={() => void save()} />
    </> : null}
    {notice ? <Text variant="caption" accessibilityRole="status">{notice}</Text> : null}
  </View>;
}
