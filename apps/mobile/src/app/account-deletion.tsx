import { useState } from 'react';
import { Alert, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { Button, Card, Field, Screen, ScreenHeader, Text, useTheme } from '@drivx/ui';
import { callFunction } from '@drivx/firebase-client';
import { useSession } from '../features/auth/AuthProvider';
import { firebase } from '../lib/firebase';

export default function AccountDeletionScreen() {
  const theme = useTheme();
  const { user, signOut } = useSession();
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deleteAccount = async () => {
    if (confirmation.trim().toUpperCase() !== 'DELETE') return;
    setBusy(true);
    setError(null);
    try {
      await callFunction(firebase(), 'requestAccountDeletion', { confirmation: 'DELETE' });
      if (user?.uid) {
        await AsyncStorage.multiRemove([
          `drivx.profileDraft.${user.uid}`,
          `drivx.driver.location.${user.uid}`,
          `drivx.push.enabled.${user.uid}`,
          `drivx.push.enabled.customer.${user.uid}`,
          `drivx.push.enabled.driver.${user.uid}`,
        ]).catch(() => undefined);
      }
      await signOut();
      router.replace('/sign-in');
      Alert.alert(
        'Account deletion started',
        'Your sign-in is disabled now. DrivX is removing your profile, uploads and personal data in the background until processing completes. A completion email will be sent if your account has a verified email address. Issued invoices and required billing records may be retained for tax and accounting. Deleted uploads may remain in protected cloud storage for seven days.',
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'We could not start account deletion. Please try again.');
      setBusy(false);
    }
  };

  return (
    <Screen>
      <View style={{ gap: theme.spacing.lg }}>
        <ScreenHeader title="Delete account" />
        <Card style={{ gap: theme.spacing.md }}>
          <Text variant="subheading" tone="danger">This permanently deletes your DrivX account</Text>
          <Text variant="body" tone="muted">
            We remove the profiles and personal data connected to this signed-in account, including saved places, support conversations, photos, verification documents and sign-in. If this account has both customer and driver access, both profiles are removed.
          </Text>
          <Text variant="caption" tone="muted">
            Open bookings must be completed or cancelled first. Trip totals needed for payment, tax or dispute records may remain without your account details.
          </Text>
          <Text variant="caption" tone="muted">
            This action cannot be undone. Type DELETE to confirm.
          </Text>
          <Field
            label="Confirmation"
            value={confirmation}
            onChangeText={setConfirmation}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={!busy}
          />
          {error ? <Text variant="caption" tone="danger" accessibilityRole="alert">{error}</Text> : null}
          <Button
            label="Permanently delete account"
            appearance="danger"
            onPress={() => { void deleteAccount(); }}
            loading={busy}
            disabled={confirmation.trim().toUpperCase() !== 'DELETE'}
            fullWidth
          />
          <Button label="Keep my account" appearance="secondary" onPress={() => router.back()} disabled={busy} fullWidth />
        </Card>
        <Text variant="caption" tone="faint">
          Signed in as {user?.phoneNumber ?? 'your DrivX account'}.
        </Text>
      </View>
    </Screen>
  );
}
