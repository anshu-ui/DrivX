import type { ReactNode } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from './ThemeProvider';
import { Text } from './Text';

/**
 * The grey field-shaped box that opens in place: a tiny uppercase label, the
 * value already chosen, and a control glyph on the right.
 *
 * It is not a dropdown. The options render underneath, inside the same card,
 * because a native picker on the web build opens a menu this screen cannot
 * style and a customer cannot read the price out of.
 */
export function SelectBox({
  label,
  value,
  icon,
  trailing,
  expanded = false,
  valueNumberOfLines = 1,
  valueSize = 'default',
  outlined = false,
  onPress,
  disabled = false,
  accessibilityLabel,
  style,
}: {
  label: string;
  value: string;
  icon?: ReactNode;
  /** The chevron / dot on the right. Omitted when the box cannot open. */
  trailing?: ReactNode;
  expanded?: boolean;
  valueNumberOfLines?: number;
  valueSize?: 'default' | 'prominent';
  outlined?: boolean;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, expanded }}
      accessibilityLabel={accessibilityLabel ?? `${label}: ${value}`}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.spacing.sm,
          minHeight: 60,
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
          backgroundColor: disabled
            ? theme.colors.disabledSurface
            : pressed
              ? theme.colors.surface
              : theme.colors.surfaceMuted,
          borderColor: expanded ? theme.colors.borderFocus : outlined ? theme.colors.border : 'transparent',
          borderWidth: theme.borderWidth.thin,
          borderRadius: theme.radius.lg,
          transform: pressed && !disabled ? [{ scale: 0.99 }] : undefined,
        },
        style,
      ]}
    >
      {icon ? <View style={{ alignItems: 'center' }}>{icon}</View> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          variant="overline"
          tone={disabled ? 'faint' : 'muted'}
          style={{ fontSize: valueSize === 'prominent' ? theme.fontSize.xs : theme.fontSize.xs - 1, letterSpacing: 0.7 }}
          numberOfLines={1}
        >
          {label.toUpperCase()}
        </Text>
        <Text
          variant="bodyStrong"
          tone="brand"
          numberOfLines={valueNumberOfLines}
          style={valueSize === 'prominent' ? { fontSize: theme.typography.bodyStrong.fontSize + 1 } : undefined}
        >
          {value}
        </Text>
      </View>
      {trailing}
    </Pressable>
  );
}
