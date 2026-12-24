import { router } from 'expo-router';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import { holdsRole } from '@drivx/domain';
import { useSession } from '../features/auth/AuthProvider';

/** Shared, clearly destructive account setting for both customer and driver apps. */
export function AccountDeletionSection() {
  const theme = useTheme();
  const { user, claims } = useSession();
  // The deletion endpoint is available to customer and driver accounts only.
  if (!user || claims.admin || claims.ops || (!holdsRole(claims, 'customer') && !holdsRole(claims, 'driver'))) {
    return null;
  }
  return (
    <Card tone="inset" style={{ gap: theme.spacing.sm }}>
      <Text variant="subheading" tone="danger">Delete account</Text>
      <Text variant="caption" tone="muted">
        Permanently remove your DrivX sign-in, profile, saved data, photos and verification documents.
      </Text>
      <Button
        label="Delete account"
        appearance="danger"
        size="sm"
        onPress={() => router.push('/account-deletion')}
        accessibilityLabel="Open account deletion confirmation"
      />
    </Card>
  );
}
