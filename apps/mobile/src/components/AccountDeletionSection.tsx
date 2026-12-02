import { router } from 'expo-router';
import { Button, Card, Text, useTheme } from '@drivx/ui';

/** Shared, clearly destructive account setting for both customer and driver apps. */
export function AccountDeletionSection() {
  const theme = useTheme();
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
