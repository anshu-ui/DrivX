import { theme, type Theme } from '@drivx/design-tokens';

/** Customer and Driver share the website's white, graphite and blue identity. */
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
    // White surfaces, graphite structure and blue actions follow the approved mockup.
    background: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceMuted: '#FFFFFF',
    surfaceBrand: '#25282E',
    disabledSurface: '#FFFFFF',
    skeleton: '#F1F3F5',
    border: '#B9BEC7',
    borderFocus: '#2563EB',
    text: '#20242B',
    textMuted: '#606977',
    textFaint: '#56606E',
    textBrand: '#20242B',
    textOnBrand: '#FFFFFF',
    primary: '#2563EB',
    primaryPressed: '#1D4ED8',
    primaryInk: '#1D4ED8',
    primarySoft: '#EFF6FF',
    infoSoft: '#F0F9FF',
    warningSoft: '#FEF3C7',
    dangerSoft: '#FEE2E2',
    onPrimary: '#FFFFFF',
    neutralAction: '#25282E',
    neutralActionPressed: '#17191D',
    success: '#0F6C48',
    successSoft: '#EAF3EA',
  },
  palette: {
    ...theme.palette,
    brand: '#2563EB',
    brandDeep: '#1D4ED8',
    brandBright: '#2563EB',
    brandTint: '#EFF6FF',
    brandTintDeep: '#DBEAFE',
    accentTint: '#F0F9FF',
    ink: '#25282E',
    inkDeep: '#17191D',
    ground: '#FFFFFF',
    white: '#FFFFFF',
    body: '#20242B',
    secondary: '#606977',
    faint: '#56606E',
    border: '#B9BEC7',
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
    brandSoft: '#EFF6FF',
    brandDeep: '#1D4ED8',
    successSoft: '#EAF3EA',
    infoSoft: '#F0F9FF',
    warningSoft: '#FEF3C7',
    errorSoft: '#FEE2E2',
    successDeep: '#0F6C48',
    hairline: 'rgba(32, 36, 43, 0.09)',
    scrim: 'rgba(20, 27, 40, 0.48)',
  },
  statusInk: { ...theme.statusInk, success: '#0F6C48' },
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
