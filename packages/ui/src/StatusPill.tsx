import { StyleSheet, View } from 'react-native';
import { Text } from './Text';
import { useTheme } from './ThemeProvider';

export type PillTone = 'neutral' | 'brand' | 'info' | 'success' | 'warning' | 'danger';

/**
 * Status pills use DrivX brand blue for emphasized states and white text for
 * contrast. Neutral states stay on the muted surface colour.
 */
export function StatusPill({ label, tone = 'neutral' }: { label: string; tone?: PillTone }) {
  const theme = useTheme();

  const colors = {
    neutral: { bg: theme.colors.surfaceMuted, fg: theme.statusInk.neutral },
    brand: { bg: theme.colors.surfaceBrand, fg: theme.colors.textOnBrand },
    info: { bg: theme.colors.infoSoft, fg: theme.colors.onPrimary },
    success: { bg: theme.colors.successSoft, fg: theme.colors.onPrimary },
    warning: { bg: theme.colors.warningSoft, fg: theme.colors.onPrimary },
    danger: { bg: theme.colors.dangerSoft, fg: theme.colors.onPrimary },
  }[tone];

  return (
    <View
      style={[
        styles.pill,
        {
          backgroundColor: colors.bg,
          borderRadius: theme.radius.pill,
          paddingHorizontal: theme.spacing.sm,
        },
      ]}
    >
      <Text variant="overline" style={{ color: colors.fg }}>
        {label}
      </Text>
    </View>
  );
}

export function Divider({ size = 'lg' }: { size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const theme = useTheme();
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: theme.colors.border,
        marginVertical: theme.spacing[size],
      }}
    />
  );
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
    minHeight: 24,
    justifyContent: 'center',
  },
});
