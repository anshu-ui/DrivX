import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useState } from 'react';
import { useTheme } from './ThemeProvider';
import { Text } from './Text';
import { usePressFeedback } from './PressFeedback';

type Appearance = 'primary' | 'brand' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  appearance?: Appearance;
  size?: Size;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  selected?: boolean;
  /** Keep a branded fill on disabled actions that need to remain prominent. */
  keepBrandWhenDisabled?: boolean;
  /** Add a restrained lift and colour response for desktop/web hover. */
  hoverEffect?: boolean;
  iconLeft?: React.ReactNode;
  iconRight?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Read aloud by screen readers in place of the visible label. */
  accessibilityLabel?: string;
  testID?: string;
};

/**
 * Every appearance resolves four states — rest, pressed, focused and disabled —
 * from colour rather than opacity, so "tap to confirm" and "this cannot be
 * tapped" are legible without guessing.
 */
export function Button({
  label,
  onPress,
  appearance = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  fullWidth = false,
  selected,
  keepBrandWhenDisabled = false,
  hoverEffect = false,
  iconLeft,
  iconRight,
  style,
  accessibilityLabel,
  testID,
}: ButtonProps) {
  const theme = useTheme();
  const inactive = disabled || loading;
  const inactiveBrand = inactive && keepBrandWhenDisabled;
  const pressFeedback = usePressFeedback(!inactive);
  const { colors } = theme;
  // RN's pressable state has no focus flag, and the blue focus ring is what a
  // keyboard or remote user sees instead of a hover state.
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [hoverScale] = useState(() => new Animated.Value(1));

  function updateHover(next: boolean) {
    setHovered(next && hoverEffect && !inactive);
    Animated.spring(hoverScale, {
      toValue: next && hoverEffect && !inactive ? 1.025 : 1,
      speed: 24,
      bounciness: 3,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }

  const paletteFor = (kind: Appearance) => {
    switch (kind) {
      case 'primary':
        return {
          bg: colors.primary,
          bgPressed: colors.primaryPressed,
          fg: colors.onPrimary,
          border: 'transparent',
          borderPressed: 'transparent',
        };
      case 'brand':
        return {
          bg: selected ? colors.primarySoft : colors.neutralAction,
          bgPressed: selected ? colors.primarySoft : colors.neutralActionPressed,
          fg: selected ? colors.primaryInk : colors.textOnBrand,
          border: selected ? colors.primary : 'transparent',
          borderPressed: selected ? colors.primary : 'transparent',
        };
      case 'secondary':
        return {
          bg: selected ? colors.primarySoft : colors.surface,
          bgPressed: selected ? colors.primarySoft : colors.surfaceMuted,
          fg: selected ? colors.primaryInk : colors.textBrand,
          border: selected ? colors.primary : colors.border,
          borderPressed: selected ? colors.primary : colors.border,
        };
      case 'ghost':
        return {
          bg: 'transparent',
          bgPressed: colors.primarySoft,
          fg: colors.primaryInk,
          border: 'transparent',
          borderPressed: 'transparent',
        };
      case 'danger':
        return {
          bg: colors.danger,
          bgPressed: colors.dangerPressed,
          fg: colors.onPrimary,
          border: 'transparent',
          borderPressed: 'transparent',
        };
    }
  };

  const palette = paletteFor(appearance);
  const heights: Record<Size, number> = {
    sm: theme.sizing.buttonSm,
    md: theme.sizing.inputHeight,
    lg: theme.sizing.buttonLg,
  };
  const paddings: Record<Size, number> = { sm: theme.spacing.sm, md: theme.spacing.md, lg: theme.spacing.lg };

  const foreground = inactive && !inactiveBrand ? colors.disabledText : palette.fg;
  const background = inactive
    ? inactiveBrand
      ? palette.bg
      : appearance === 'secondary' || appearance === 'ghost'
        ? 'transparent'
        : colors.disabledSurface
    : palette.bg;

  return (
    <Animated.View
      style={{
        alignSelf: fullWidth ? 'stretch' : 'flex-start',
        width: fullWidth ? '100%' : undefined,
        maxWidth: '100%',
        flexShrink: 1,
        transform: [{ scale: pressFeedback.scale }, { scale: hoverScale }],
        ...(hovered && hoverEffect ? {
          shadowColor: colors.primary,
          shadowOpacity: 0.18,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 5 },
          elevation: 3,
        } : {}),
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled: inactive, selected, busy: loading }}
        onPress={onPress}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onHoverIn={() => updateHover(true)}
        onHoverOut={() => updateHover(false)}
        disabled={inactive}
        onPressIn={pressFeedback.pressIn}
        onPressOut={pressFeedback.pressOut}
        testID={testID}
        style={({ pressed }) => [
          styles.base,
          {
            minHeight: Math.max(heights[size], theme.sizing.touchTarget),
            paddingHorizontal: paddings[size],
            paddingVertical: theme.spacing.xs,
            backgroundColor: background,
            borderColor: focused && !inactive ? colors.borderFocus : palette.border,
            borderWidth: focused && !inactive ? theme.borderWidth.focus : theme.borderWidth.thin,
            borderRadius: theme.radius.md,
            alignSelf: fullWidth ? 'stretch' : 'auto',
            opacity: inactiveBrand ? 0.68 : 1,
          },
          pressed && !inactive && {
            backgroundColor: palette.bgPressed,
            borderColor: palette.borderPressed,
            transform: [{ scale: 0.985 }],
          },
          hovered && hoverEffect && !inactive && {
            backgroundColor: palette.bgPressed,
            borderColor: palette.borderPressed,
          },
          style,
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={inactive && !inactiveBrand ? colors.disabledText : palette.fg} />
        ) : (
          <View style={styles.content}>
            {iconLeft ? <View style={styles.iconGap}>{iconLeft}</View> : null}
            <Text variant="button" style={{ color: foreground, flexShrink: 1, textAlign: 'center' }}>
              {label}
            </Text>
            {iconRight ? <View style={styles.iconGap}>{iconRight}</View> : null}
          </View>
        )}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 0,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 1,
    minWidth: 0,
  },
  iconGap: {
    marginHorizontal: 4,
  },
});
