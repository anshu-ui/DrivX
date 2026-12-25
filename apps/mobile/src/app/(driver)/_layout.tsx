import { Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ThemeProvider } from '@drivx/ui';
import { theme } from '@drivx/design-tokens';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TabIcon } from '../../components/TabIcon';
import { AppSurfaceGate } from '../../components/AppSurfaceGate';
import { mobileTheme } from '../../features/mobileTheme';
import { DriverLocationProvider } from '../../features/driver/DriverLocationProvider';
import { DailySettlementPrompt } from '../../features/driver/DailySettlementPrompt';

export default function DriverLayout() {
  return (
    <AppSurfaceGate expects="driver">
      <DriverLocationProvider>
        <DriverTabs />
      </DriverLocationProvider>
    </AppSurfaceGate>
  );
}

function DriverTabs() {
  const insets = useSafeAreaInsets();
  return (
      <ThemeProvider theme={mobileTheme}>
      <StatusBar style="dark" />
      <Tabs
        screenOptions={{
          headerShown: false,
          // Keep tab labels legible and consistent with the current brand theme.
          tabBarActiveTintColor: mobileTheme.colors.primaryInk,
          tabBarInactiveTintColor: mobileTheme.colors.textMuted,
          // Match the customer tab label size across phone widths.
          tabBarLabelStyle: {
            fontFamily: 'PlusJakartaSans_600SemiBold',
            fontSize: 11,
            lineHeight: 14,
            fontWeight: 'normal',
            marginTop: 3,
            marginBottom: 2,
            includeFontPadding: false,
          },
          tabBarStyle: {
            backgroundColor: mobileTheme.colors.surface,
            borderColor: mobileTheme.colors.border,
            borderTopWidth: 1,
            borderWidth: 1,
            borderRadius: 24,
            position: 'absolute',
            left: 12,
            right: 12,
            bottom: Math.max(insets.bottom - 16, 8),
            height: theme.sizing.navBarHeight,
            paddingHorizontal: 6,
            paddingBottom: 4,
            paddingTop: 4,
            shadowColor: '#111113',
            shadowOpacity: 0.10,
            shadowRadius: 18,
            shadowOffset: { width: 0, height: 7 },
            elevation: 8,
          },
          tabBarItemStyle: {
            // Share the available row equally across the five destinations.
            flex: 1,
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: 0,
            minWidth: 0,
            paddingHorizontal: 0,
            alignItems: 'center',
            justifyContent: 'center',
          },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Duty',
            tabBarIcon: ({ color, size }) => <TabIcon name="radio-outline" color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="trip"
          // Not a tab: the trip opens from Duty when one is assigned, and a driver
          // with nothing on hand has no reason to see an empty code form. Only the
          // button is hidden — `href: null` would also drop the screen from the
          // linkable route table, and then this push resolves back to Duty.
          options={{ tabBarButton: () => null, tabBarItemStyle: { display: 'none' } }}
        />
        <Tabs.Screen
          name="trips"
          options={{
            title: 'Trips',
            tabBarIcon: ({ color, size }) => <TabIcon name="receipt-outline" color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="earnings"
          options={{
            title: 'Earnings',
            tabBarIcon: ({ color, size }) => <TabIcon name="wallet-outline" color={color} size={size} />,
          }}
        />
        <Tabs.Screen
          name="support"
          options={{ title: 'Support', tabBarIcon: ({ color, size }) => <TabIcon name="chatbubble-ellipses-outline" color={color} size={size} /> }}
        />
        <Tabs.Screen
          name="account"
          options={{
            title: 'Account',
            tabBarIcon: ({ color, size }) => <TabIcon name="person-outline" color={color} size={size} />,
          }}
        />
        <Tabs.Screen name="rewards" options={{ title: 'Rewards', tabBarIcon: ({ color, size }) => <TabIcon name="gift-outline" color={color} size={size} /> }} />
        <Tabs.Screen name="documents" options={{ tabBarButton: () => null, tabBarItemStyle: { display: 'none' } }} />
        <Tabs.Screen name="dues" options={{ tabBarButton: () => null, tabBarItemStyle: { display: 'none' } }} />
      </Tabs>
      <DailySettlementPrompt />
      </ThemeProvider>
  );
}
