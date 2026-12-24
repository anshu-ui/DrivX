import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from './ThemeProvider';

export type ScreenProps = {
  children: React.ReactNode;
  /** `scroll` for forms and content, `fixed` for map-backed layouts. */
  layout?: 'scroll' | 'fixed';
  /** Removes the horizontal gutter for edge-to-edge surfaces such as maps. */
  bleed?: boolean;
  paddedBottom?: boolean;
  /** Keep embedded native views attached while scrolling, e.g. Android maps. */
  keepNativeViewsMounted?: boolean;
  /** Centers long-form screens on web while keeping native layouts full-width. */
  maxContentWidth?: number;
  style?: StyleProp<ViewStyle>;
};

export function Screen({ children, layout = 'scroll', bleed = false, paddedBottom = true, keepNativeViewsMounted = false, maxContentWidth = 920, style }: ScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const gutter = bleed ? 0 : theme.sizing.screenGutter;
  // Floating tab bars must not cover the last control in a scrollable screen.
  const scrollBottomSpace = paddedBottom
    ? Math.max(insets.bottom + theme.spacing.xxxl, theme.sizing.navBarHeight + Math.max(insets.bottom - 16, 8) + theme.spacing.sm)
    : insets.bottom;

  const content = (
    <View style={[styles.content, { paddingVertical: theme.spacing.lg, gap: theme.sizing.cardGap, width: '100%', maxWidth: maxContentWidth, alignSelf: 'center' }]}>
      {children}
    </View>
  );

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { backgroundColor: theme.colors.background, paddingTop: insets.top }]}
    >
      {layout === 'scroll' ? (
        <ScrollView
          style={{ paddingHorizontal: gutter }}
          removeClippedSubviews={keepNativeViewsMounted ? false : undefined}
          contentContainerStyle={{ paddingBottom: scrollBottomSpace }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {content}
        </ScrollView>
      ) : (
        <View style={[styles.flex, { paddingHorizontal: gutter }]}>
          {content}
          <View style={{ height: insets.bottom + (paddedBottom ? theme.spacing.xl : 0) }} />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  content: { flexGrow: 1 },
});
