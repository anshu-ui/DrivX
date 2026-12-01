import { theme, type Theme } from '@drivx/design-tokens';

/** Customer and Driver share the website's cream, graphite and blue identity. */
export const mobileTheme = {
  ...theme,
  radius: {
    ...theme.radius,
    md: 14,
    lg: 18,
    xl: 22,
  },
  spacing: {
    ...theme.spacing,
    lg: 20,
  },
  sizing: {
    ...theme.sizing,
    inputHeight: 52,
    buttonLg: 56,
    screenGutter: 16,
    cardGap: 14,
  },
  colors: {
    ...theme.colors,
    // Cream surfaces, graphite structure and blue actions follow the approved mockup.
    background: '#F3F0EB',
    surface: '#FAF8F4',
    surfaceMuted: '#FFFFFF',
    surfaceBrand: '#25282E',
    disabledSurface: '#FFFFFF',
    skeleton: '#FFFFFF',
    border: '#E1E6EF',
    borderFocus: '#2563EB',
    text: '#20242B',
    textMuted: '#606977',
    textFaint: '#56606E',
    textBrand: '#20242B',
    textOnBrand: '#FFFFFF',
    primary: '#2563EB',
    primaryPressed: '#1D4ED8',
    primaryInk: '#1D4ED8',
    primarySoft: '#FFFFFF',
    infoSoft: '#FFFFFF',
    warningSoft: '#FFFFFF',
    dangerSoft: '#FFFFFF',
    onPrimary: '#FFFFFF',
    neutralAction: '#25282E',
    neutralActionPressed: '#17191D',
    success: '#168A5B',
    successSoft: '#FFFFFF',
  },
  palette: {
    ...theme.palette,
    brand: '#2563EB',
    brandDeep: '#1D4ED8',
    brandBright: '#2563EB',
    brandTint: '#FFFFFF',
    brandTintDeep: '#FFFFFF',
    accentTint: '#FFFFFF',
    ink: '#25282E',
    inkDeep: '#17191D',
    ground: '#F3F0EB',
    white: '#FAF8F4',
    body: '#20242B',
    secondary: '#606977',
    faint: '#56606E',
    border: '#E1E6EF',
    panel: '#FFFFFF',
    disabledSurface: '#FFFFFF',
  },
  elevation: {
    ...theme.elevation,
    card: {
      shadowColor: '#202B3D',
      shadowOpacity: 0.055,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 4 },
      elevation: 2,
    },
    floating: {
      shadowColor: '#17243A',
      shadowOpacity: 0.14,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 7,
    },
  },
  support: {
    ...theme.support,
    brandSoft: '#FFFFFF',
    brandDeep: '#1D4ED8',
    successSoft: '#FFFFFF',
    infoSoft: '#FFFFFF',
    warningSoft: '#FFFFFF',
    errorSoft: '#FFFFFF',
    successDeep: '#0F6C48',
    hairline: 'rgba(32, 36, 43, 0.09)',
    scrim: 'rgba(20, 27, 40, 0.48)',
  },
  fontFamily: {
    ...theme.fontFamily,
    display: 'PlusJakartaSans_800ExtraBold',
    text: 'PlusJakartaSans_400Regular',
    textMedium: 'PlusJakartaSans_500Medium',
    textSemiBold: 'PlusJakartaSans_600SemiBold',
    textBold: 'PlusJakartaSans_700Bold',
    textExtraBold: 'PlusJakartaSans_800ExtraBold',
  },
} as unknown as Theme;

export function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export function firstNameOf(name: string | null | undefined, fallback: string): string {
  const first = name?.trim().split(/\s+/)[0];
  return first || fallback;
}
