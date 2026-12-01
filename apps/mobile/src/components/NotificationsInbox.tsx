import { useState, type ComponentProps } from 'react';
import { Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Text, useTheme } from '@drivx/ui';
import type { NotificationView } from '../features/customer/queries';
import { dateTime } from '../features/customer/labels';

type IconName = ComponentProps<typeof Ionicons>['name'];

const iconForType = (type: string | null): IconName => {
  const normalized = type?.toLowerCase() ?? '';
  if (normalized.includes('cancel')) return 'close-circle-outline';
  if (normalized.includes('complete') || normalized.includes('success')) return 'checkmark-circle-outline';
  if (normalized.includes('payment') || normalized.includes('earning') || normalized.includes('due')) return 'wallet-outline';
  if (normalized.includes('offer') || normalized.includes('booking') || normalized.includes('assigned')) return 'car-sport-outline';
  if (normalized.includes('announcement')) return 'megaphone-outline';
  if (normalized.includes('trip') || normalized.includes('driver')) return 'navigate-outline';
  return 'notifications-outline';
};

export function NotificationsInbox({
  items,
  isLoading,
  error,
  pendingId,
  onMarkRead,
}: {
  items: NotificationView[];
  isLoading: boolean;
  error?: string | null;
  pendingId?: string | null;
  onMarkRead: (ids: string[]) => void;
}) {
  const theme = useTheme();
  const { height } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const unreadCount = items.filter((item) => item.readAtMs === null).length;
  const dropdownMaxHeight = Math.min(580, Math.max(300, height * 0.72));

  function toggleNotifications() {
    const opening = !expanded;
    setExpanded(opening);
    if (opening && unreadCount) {
      // Opening the inbox marks the displayed updates as seen in one batch,
      // so the account badge/count clears without a separate tap per item.
      onMarkRead(items.filter((item) => item.readAtMs === null).map((item) => item.id));
    }
  }

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
        onPress={toggleNotifications}
        style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 }}
      >
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 14,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.colors.primarySoft,
          }}
        >
          <Ionicons name="notifications-outline" size={21} color={theme.colors.onPrimary} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="subheading" tone="brand">Notifications</Text>
          <Text variant="caption" tone="muted">
            {unreadCount ? `${unreadCount} new update${unreadCount === 1 ? '' : 's'}` : 'Your DrivX trip updates'}
          </Text>
        </View>
        {unreadCount > 0 ? (
          <View style={{ minWidth: 27, height: 27, borderRadius: 14, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.primary }}>
            <Text variant="caption" style={{ color: theme.colors.onPrimary, fontWeight: '700' }}>{unreadCount}</Text>
          </View>
        ) : null}
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={19} color={theme.colors.textMuted} />
      </Pressable>

      <Modal
        visible={expanded}
        transparent
        animationType="fade"
        onRequestClose={() => setExpanded(false)}
        statusBarTranslucent
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(14, 24, 42, 0.38)', paddingTop: Math.max(36, height * 0.08), paddingHorizontal: 16 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close notifications"
            onPress={() => setExpanded(false)}
            style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
          />
          <View
            accessibilityViewIsModal
            style={{
              width: '100%',
              maxWidth: 620,
              maxHeight: dropdownMaxHeight,
              alignSelf: 'center',
              overflow: 'hidden',
              borderRadius: 22,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface,
              elevation: 16,
              shadowColor: '#12203A',
              shadowOffset: { width: 0, height: 12 },
              shadowOpacity: 0.2,
              shadowRadius: 24,
            }}
          >
            <View style={{ minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
              <View style={{ width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.primarySoft }}>
                <Ionicons name="notifications-outline" size={20} color={theme.colors.onPrimary} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="bodyStrong" tone="brand">Notifications</Text>
                <Text variant="caption" tone="muted">Recent booking and trip updates</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close notifications"
                hitSlop={10}
                onPress={() => setExpanded(false)}
                style={{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surfaceMuted }}
              >
                <Ionicons name="close" size={21} color={theme.colors.textMuted} />
              </Pressable>
            </View>

            {error ? (
              <View style={{ margin: 16, borderRadius: theme.radius.md, padding: theme.spacing.md, backgroundColor: theme.colors.dangerSoft }}>
                <Text variant="caption" style={{ color: theme.colors.onPrimary }}>{error}</Text>
              </View>
            ) : null}

            {!error && !isLoading && items.length === 0 ? (
              <View style={{ alignItems: 'center', gap: 7, paddingHorizontal: 20, paddingVertical: 36 }}>
                <Ionicons name="notifications-off-outline" size={26} color={theme.colors.textMuted} />
                <Text variant="bodyStrong" tone="brand">You’re all caught up</Text>
                <Text variant="caption" tone="muted">Booking and trip alerts will appear here.</Text>
              </View>
            ) : null}

            {isLoading && items.length === 0 ? (
              <Text variant="caption" tone="muted" style={{ padding: 20 }}>Loading your latest updates…</Text>
            ) : null}

            {!error && items.length > 0 ? (
              <ScrollView
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ gap: 9, padding: 14 }}
              >
                {items.map((item) => {
                  const unread = item.readAtMs === null;
                  return (
                    <View
                      key={item.id}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 11,
                        padding: 13,
                        borderRadius: theme.radius.md,
                        borderWidth: 1,
                        borderColor: unread ? '#D5E2FF' : theme.colors.border,
                        backgroundColor: unread ? theme.colors.primary : theme.colors.surface,
                      }}
                    >
                      <View
                        style={{
                          width: 36,
                          height: 36,
                          flexShrink: 0,
                          borderRadius: 12,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: unread ? theme.colors.primary : theme.colors.surfaceMuted,
                        }}
                      >
                        <Ionicons name={iconForType(item.type)} size={18} color={unread ? theme.colors.onPrimary : theme.colors.textMuted} />
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 7 }}>
                          <Text variant="bodyStrong" tone="brand" style={{ flex: 1, color: unread ? theme.colors.onPrimary : theme.colors.textBrand }}>
                            {item.title ?? item.type ?? 'DrivX update'}
                          </Text>
                          {unread ? <View style={{ width: 7, height: 7, marginTop: 6, borderRadius: 4, backgroundColor: theme.colors.onPrimary }} /> : null}
                        </View>
                        <Text variant="caption" tone="muted" style={unread ? { color: theme.colors.onPrimary } : undefined}>{item.body ?? 'There is an update to your booking.'}</Text>
                        <Text variant="overline" tone="faint" style={{ marginTop: 2, color: unread ? theme.colors.onPrimary : theme.colors.textFaint }}>{dateTime(item.createdAtMs)}</Text>
                        {unread ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Mark ${item.title ?? 'notification'} as read`}
                            disabled={pendingId === item.id}
                            onPress={() => onMarkRead([item.id])}
                            style={{ alignSelf: 'flex-start', marginTop: 3, paddingVertical: 3, paddingRight: 8 }}
                          >
                            <Text variant="label" tone={unread ? 'default' : 'primary'} style={unread ? { color: theme.colors.onPrimary } : undefined}>
                              {pendingId === item.id ? 'Saving…' : 'Mark as read'}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}
