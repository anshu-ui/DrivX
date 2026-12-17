import { useEffect, useState } from 'react';
import { Animated, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Field, Text, useReducedMotion, useTheme } from '@drivx/ui';
import { formatINR } from '@drivx/domain';
import { callFunction } from '@drivx/firebase-client';
import { useSession } from '../auth/AuthProvider';
import { firebase } from '../../lib/firebase';
import type { DriverEarningsSummary } from './trips';

type Goal = { dailyTargetPaise: number };

export function DriverEarningPlanner({ summary }: { summary: DriverEarningsSummary | undefined }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { user } = useSession();
  const client = useQueryClient();
  const key = ['driverEarningGoal', user?.uid ?? 'anon'];
  const goal = useQuery<Goal>({
    queryKey: key, enabled: Boolean(user), staleTime: 60_000,
    queryFn: () => callFunction<Record<string, never>, Goal>(firebase(), 'getEarningGoal', {}),
  });
  const save = useMutation({
    mutationFn: (dailyTargetPaise: number) => callFunction<Goal, Goal>(firebase(), 'setEarningGoal', { dailyTargetPaise }),
    onSuccess: (result) => { client.setQueryData(key, result); setEditing(false); },
  });
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [progress] = useState(() => new Animated.Value(0));
  const target = goal.data?.dailyTargetPaise ?? 0;
  const earned = summary?.today.netPaise ?? 0;
  const ratio = target > 0 && summary ? Math.max(0, Math.min(1, earned / target)) : 0;
  useEffect(() => {
    if (reduced) { progress.setValue(ratio); return; }
    const animation = Animated.timing(progress, { toValue: ratio, duration: 350, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [progress, ratio, reduced]);
  function edit() {
    setInput(target ? String(target / 100) : '');
    setError(null); save.reset(); setEditing(true);
  }
  function submit() {
    const text = input.trim();
    if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(text) || Number(text) > 100_000) {
      setError('Enter an amount from ₹0 to ₹100,000 with up to two decimals.'); return;
    }
    setError(null); save.mutate(Math.round(Number(text) * 100));
  }
  return <Card style={{ gap: theme.spacing.md }}>
    <View style={{ gap: theme.spacing.xxs }}>
      <Text variant="subheading" tone="brand">Daily earning target</Text>
      <Text variant="caption" tone="muted">Track your net earnings from completed trips in India time.</Text>
    </View>
    {goal.isPending && <Text variant="caption" tone="muted">Loading your target…</Text>}
    {goal.isError && <><Text variant="caption" tone="danger">Your target could not load.</Text>
      <Button label="Retry" appearance="secondary" onPress={() => void goal.refetch()} /></>}
    {goal.data && !editing && <>
      {target > 0 ? <>
        <Text variant="bodyStrong">{formatINR(earned)} / {formatINR(target)}</Text>
        {summary ? <>
          <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(ratio * 100) }}
            style={{ height: 10, borderRadius: 999, backgroundColor: theme.colors.surfaceMuted, overflow: 'hidden' }}>
            <Animated.View style={{ height: '100%', borderRadius: 999, backgroundColor: theme.colors.primary,
              width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }} />
          </View>
          <Text variant="caption" tone="muted">{earned >= target ? 'Daily target reached.' : `${formatINR(target - earned)} remaining today.`}</Text>
        </> : <Text variant="caption" tone="muted">Earnings are loading or unavailable.</Text>}
      </> : <Text variant="caption" tone="muted">Set a daily target to see your progress here.</Text>}
      <Button label={target ? 'Edit target' : 'Set daily target'} appearance="secondary" onPress={edit} />
    </>}
    {editing && <>
      <Field label="Daily target (₹)" value={input} onChangeText={setInput} keyboardType="decimal-pad"
        error={error} helper="Enter 0 to remove your target." />
      {save.isError && <Text variant="caption" tone="danger">{save.error instanceof Error ? save.error.message : 'Could not save target.'}</Text>}
      <Button label="Save target" loading={save.isPending} onPress={submit} />
      <Button label="Cancel" appearance="secondary" disabled={save.isPending} onPress={() => setEditing(false)} />
    </>}
    {summary && <View style={{ gap: theme.spacing.xs }}>
      <Text variant="caption" tone="muted">This week · {formatINR(summary.week.netPaise)}</Text>
      <Text variant="caption" tone="muted">This month · {formatINR(summary.month.netPaise)}</Text>
      {summary.limited && <Text variant="caption" tone="warning">Totals use the latest 500 completed trips.</Text>}
    </View>}
  </Card>;
}
