import { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNotifications, type NotificationView } from '../features/customer/queries';
import { mobileTheme } from '../features/mobileTheme';
import { markInboxAlertShown } from '../features/customer/notificationPresentation';
import { notificationRouteForSurface } from '../features/notificationRoutes';

/** Foreground updates remain visible even when device push permission is off. */
export function NotificationLiveAlert({ surface }: { surface: 'customer' | 'driver' }) {
  const { data } = useNotifications(surface);
  const insets = useSafeAreaInsets();
  const seen = useRef(new Set<string>());
  const [opacity] = useState(() => new Animated.Value(0));
  const [alert, setAlert] = useState<NotificationView | null>(null);

  useEffect(() => {
    if (!data) return;
    const now = Date.now();
    const fresh = data.find((item) =>
      !seen.current.has(item.id) &&
      item.readAtMs === null &&
      item.createdAtMs !== null &&
      now - item.createdAtMs >= 0 &&
      now - item.createdAtMs < 60_000,
    );
    for (const item of data) seen.current.add(item.id);
    if (fresh && markInboxAlertShown(fresh.id)) {
      setAlert(fresh);
    }
  }, [data]);

  useEffect(() => {
    if (!alert) return;
    opacity.setValue(0);
    const animation = Animated.timing(opacity, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    });
    animation.start();
    const timer = setTimeout(() => setAlert(null), 12_000);
    return () => {
      clearTimeout(timer);
      animation.stop();
    };
  }, [alert, opacity]);

  if (!alert) return null;
  const { colors } = mobileTheme;

  function openAlert() {
    const route = notificationRouteForSurface(alert?.route, surface);
    setAlert(null);
    if (route) router.push(route as Href);
    else router.push((surface === 'customer' ? '/(customer)/account' : '/(driver)/account') as Href);
  }

  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: 'absolute', top: insets.top + 8, left: 12, right: 12,
        alignItems: 'center', zIndex: 1000, elevation: 16, opacity,
      }}
    >
      <View
        style={{
          width: '100%', maxWidth: 520, flexDirection: 'row', alignItems: 'center',
          backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1,
          borderRadius: 18, padding: 12, gap: 10, shadowColor: '#20242B',
          shadowOpacity: 0.16, shadowRadius: 12, shadowOffset: { width: 0, height: 4 },
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${alert.title ?? 'DrivX update'}. Open update`}
          accessibilityLiveRegion="polite"
          onPress={openAlert}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="notifications-outline" size={20} color={colors.onPrimary} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: colors.text, fontFamily: 'PlusJakartaSans_700Bold', fontSize: 15 }}>
              {alert.title ?? 'DrivX update'}
            </Text>
            <Text numberOfLines={2} style={{ color: colors.textMuted, fontFamily: 'PlusJakartaSans_400Regular', fontSize: 13, lineHeight: 19 }}>
              {alert.body ?? 'There is an update to your trip.'}
            </Text>
          </View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss update" hitSlop={8} onPress={() => setAlert(null)}>
          <Ionicons name="close" size={22} color={colors.textMuted} />
        </Pressable>
      </View>
    </Animated.View>
  );
}
