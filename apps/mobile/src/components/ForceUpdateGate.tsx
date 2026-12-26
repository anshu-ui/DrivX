import { useEffect, useState, type ReactNode } from 'react';
import { Linking, Platform, View } from 'react-native';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import Constants from 'expo-constants';
import { doc, onSnapshot } from 'firebase/firestore';
import { Button, Card, Text, useTheme } from '@drivx/ui';
import { appSurface } from '../lib/appSurface';
import { firebase } from '../lib/firebase';

type MobileSurface = 'customer' | 'driver';
type StorePlatform = 'ios' | 'android';
type VersionPolicy = Partial<
  Record<MobileSurface, Partial<Record<StorePlatform, { minimumVersion?: string; minimumBuildVersion?: string }>>>
>;

const storeUrls: Record<MobileSurface, { ios: string; android: string }> = {
  customer: {
    ios: 'https://apps.apple.com/in/app/drivx-book-a-driver/id6837783176',
    android: 'https://play.google.com/store/apps/details?id=in.drivx.customer',
  },
  driver: {
    // The driver iOS build is not listed publicly yet, so the website is the
    // safe route for that surface until its App Store listing is available.
    ios: 'https://drivx.in/download-apps.html',
    android: 'https://play.google.com/store/apps/details?id=in.drivx.driver',
  },
};

function versionParts(value: string | null | undefined): number[] | null {
  if (!value) return null;
  const parts = value.trim().match(/\d+/g);
  return parts?.length ? parts.map((part) => Number(part)) : null;
}

function isBelowMinimum(current: string | null | undefined, minimum: string): boolean {
  const currentParts = versionParts(current);
  const minimumParts = versionParts(minimum);
  if (!minimumParts) return false;
  if (!currentParts) return true;

  for (let index = 0; index < Math.max(currentParts.length, minimumParts.length); index += 1) {
    const installed = currentParts[index] ?? 0;
    const required = minimumParts[index] ?? 0;
    if (installed !== required) return installed < required;
  }
  return false;
}

/**
 * Checks the public Firestore policy before a customer or driver uses the app.
 * When the console minimum is raised, old native builds are held on the update
 * screen. A config/network read failure is fail-open so a Firebase outage does
 * not lock every installed app out of active trips.
 */
export function ForceUpdateGate({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const [requiredVersion, setRequiredVersion] = useState<string | null>(null);
  const [requiredBuildVersion, setRequiredBuildVersion] = useState<string | null>(null);
  const [policyReady, setPolicyReady] = useState(false);
  const surface = appSurface === 'customer' || appSurface === 'driver' ? appSurface : null;
  const installedVersion = nativeApplicationVersion ?? Constants.expoConfig?.version ?? null;
  const platform: StorePlatform = Platform.OS === 'ios' ? 'ios' : 'android';

  useEffect(() => {
    let active = true;
    if (!surface || Platform.OS === 'web') {
      return () => { active = false; };
    }

    const unsubscribe = onSnapshot(
      doc(firebase().firestore, 'appConfig', 'requiredVersion'),
      (snapshot) => {
        if (!active) return;
        setRequiredVersion(null);
        setRequiredBuildVersion(null);
        if (!snapshot.exists()) {
          setPolicyReady(true);
          return;
        }
        const policy = snapshot.data() as VersionPolicy;
        const platformPolicy = policy[surface]?.[platform];
        const minimum = platformPolicy?.minimumVersion;
        const minimumBuild = platformPolicy?.minimumBuildVersion;
        if (typeof minimum === 'string' && versionParts(minimum)) setRequiredVersion(minimum);
        if (typeof minimumBuild === 'string' && versionParts(minimumBuild)) setRequiredBuildVersion(minimumBuild);
        setPolicyReady(true);
      },
      () => {
        // Do not turn temporary Firestore/network failures into an app outage.
        if (!active) return;
        setRequiredVersion(null);
        setRequiredBuildVersion(null);
        setPolicyReady(true);
      },
    );

    return () => { active = false; unsubscribe(); };
  }, [platform, surface]);

  const blocked = Boolean(
    policyReady && surface && (
      (requiredVersion && isBelowMinimum(installedVersion, requiredVersion)) ||
      (requiredBuildVersion && isBelowMinimum(nativeBuildVersion, requiredBuildVersion))
    ),
  );

  if (!blocked || !surface) return <>{children}</>;

  const updateUrl = storeUrls[surface][platform];
  const storeLabel = platform === 'ios' ? 'Open App Store' : 'Open Google Play';

  return (
    <View
      accessibilityViewIsModal
      style={{
        flex: 1,
        justifyContent: 'center',
        padding: theme.spacing.lg,
        backgroundColor: theme.colors.background,
      }}
    >
      <Card style={{ gap: theme.spacing.md }}>
        <View
          style={{
            alignSelf: 'flex-start',
            borderRadius: 999,
            paddingHorizontal: theme.spacing.sm,
            paddingVertical: theme.spacing.xs,
            backgroundColor: theme.colors.primarySoft,
          }}
        >
          <Text variant="caption" tone="brand">DrivX update required</Text>
        </View>
        <Text variant="heading">Update DrivX to continue</Text>
        <Text variant="body" tone="muted">
          This version is no longer supported. Install the latest {surface === 'driver' ? 'Driver' : 'Customer'} app to keep using DrivX.
        </Text>
        <Text variant="caption" tone="muted">
          Required {requiredVersion ?? 'version unchanged'}{requiredBuildVersion ? ` · build ${requiredBuildVersion}` : ''}
          {' · Installed '}{installedVersion ?? 'unknown'}{nativeBuildVersion ? ` · build ${nativeBuildVersion}` : ''}
        </Text>
        <Button
          label={storeLabel}
          appearance="brand"
          size="lg"
          fullWidth
          onPress={() => { void Linking.openURL(updateUrl).catch(() => undefined); }}
        />
        <Text variant="caption" tone="faint" style={{ textAlign: 'center' }}>
          Update DrivX from the official store, then reopen the app.
        </Text>
      </Card>
    </View>
  );
}
