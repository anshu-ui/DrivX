import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import { appSurface, type AppSurface } from './appSurface';

type ProductSurface = Exclude<AppSurface, null>;
type Gtag = (...args: unknown[]) => void;
const DRIVX_GA4_WEB_ID = 'G-5G5MVS6WR9';
const healthErrorCodes = new Set([
  'auth_invalid_phone',
  'auth_rate_limited',
  'auth_session_expired',
  'auth_invalid_code',
  'auth_app_config',
  'permission_denied',
  'network_unavailable',
  'service_unavailable',
  'request_timeout',
  'failed_precondition',
  'server_error',
  'provider_error_39',
  'map_key_missing',
  'map_library_unavailable',
  'map_load_timeout',
  'push_unsupported',
  'unknown_error',
]);

export type AppHealthFlow = 'otp_send' | 'otp_verify' | 'driver_online' | 'map_load' | 'push_registration' | 'fare_quote' | 'driver_offers' | 'driver_trips' | 'driver_dues';
export type AppHealthOutcome = 'success' | 'failure';

type AnalyticsWindow = Window & {
  dataLayer?: unknown[];
  gtag?: Gtag;
  __drivxAnalyticsConfigured?: Set<string>;
};

const knownScreens = new Set([
  'account',
  'app-access',
  'create-profile',
  'documents',
  'earnings',
  'index',
  'rewards',
  'saved-places',
  'sign-in',
  'support',
  'trip',
  'trips',
]);

function analyticsScreen(pathname: string): string {
  const segments = pathname.toLowerCase().split('/').filter(Boolean);
  return [...segments].reverse().find((segment) => knownScreens.has(segment)) ?? 'other';
}

function webMeasurementId(surface: ProductSurface): string {
  if (surface === 'customer') {
    return process.env.EXPO_PUBLIC_GA4_CUSTOMER_WEB_ID?.trim() || DRIVX_GA4_WEB_ID;
  }
  if (surface === 'driver') {
    return process.env.EXPO_PUBLIC_GA4_DRIVER_WEB_ID?.trim() || DRIVX_GA4_WEB_ID;
  }
  return DRIVX_GA4_WEB_ID;
}

function getGtag(win: AnalyticsWindow): Gtag {
  if (win.gtag) return win.gtag;
  const dataLayer = (win.dataLayer ??= []);
  const gtag: Gtag = (...args) => dataLayer.push(args);
  win.gtag = gtag;
  return gtag;
}

function configureWebAnalytics(surface: ProductSurface): Gtag | null {
  if (typeof window === 'undefined') return null;
  const measurementId = webMeasurementId(surface);
  if (!/^G-[A-Z0-9]+$/i.test(measurementId)) return null;

  const win = window as AnalyticsWindow;
  const gtag = getGtag(win);
  const configured = (win.__drivxAnalyticsConfigured ??= new Set<string>());

  if (!configured.has(measurementId)) {
    configured.add(measurementId);
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
    document.head.appendChild(script);
    gtag('js', new Date());
    gtag('config', measurementId, { send_page_view: false });
  }

  return gtag;
}

function trackWebScreen(surface: ProductSurface, screen: string): void {
  const gtag = configureWebAnalytics(surface);
  if (!gtag || typeof window === 'undefined') return;

  // Use a fixed route label and omit query strings, IDs, and user-provided text.
  const safePath = `/${surface}/${screen}`;
  gtag('event', 'page_view', {
    page_title: `DrivX ${surface} · ${screen}`,
    page_path: safePath,
    page_location: `${window.location.origin}${safePath}`,
  });
}

function safeHealthErrorCode(error: unknown): string {
  if (typeof error === 'string' && healthErrorCodes.has(error)) return error;
  const value = error as { code?: unknown; message?: unknown } | null;
  const code = typeof value?.code === 'string' ? value.code.toLowerCase() : '';
  const message = typeof value?.message === 'string' ? value.message.toLowerCase() : '';
  if (code === 'auth/invalid-phone-number') return 'auth_invalid_phone';
  if (code === 'auth/too-many-requests') return 'auth_rate_limited';
  if (['auth/code-expired', 'auth/session-expired', 'auth/invalid-verification-id'].includes(code)) return 'auth_session_expired';
  if (['auth/invalid-verification-code', 'auth/invalid-credential'].includes(code)) return 'auth_invalid_code';
  if (code === 'auth/invalid-app-credential') return 'auth_app_config';
  if (code === 'functions/permission-denied') return 'permission_denied';
  if (['functions/unavailable', 'functions/not-found'].includes(code)) return 'service_unavailable';
  if (code === 'functions/deadline-exceeded') return 'request_timeout';
  if (code === 'functions/failed-precondition') return 'failed_precondition';
  if (code === 'functions/internal') return 'server_error';
  if (message.includes('error code:39') || message.includes('error code: 39')) return 'provider_error_39';
  if (message.includes('map key')) return 'map_key_missing';
  if (message.includes('map library')) return 'map_library_unavailable';
  if (message.includes('permission') || message.includes('not authorized')) return 'permission_denied';
  if (message.includes('network') || message.includes('fetch')) return 'network_unavailable';
  if (message.includes('timeout') || message.includes('timed out')) return 'request_timeout';
  if (message.includes('unsupported') || message.includes('does not support')) return 'push_unsupported';
  return 'unknown_error';
}

/**
 * Records only fixed workflow names and normalized error categories. It never
 * sends phone numbers, OTPs, account IDs, location, message text, or raw errors.
 */
export function trackAppHealthEvent(flow: AppHealthFlow, outcome: AppHealthOutcome, error?: unknown): void {
  const configuredSurface = appSurface ?? 'combined';
  const eventName = `drivx_${flow}_${outcome}`;
  const params: Record<string, string> = {
    app_surface: configuredSurface,
    app_platform: Platform.OS,
    app_version: nativeApplicationVersion ?? Constants.expoConfig?.version ?? 'unknown',
    app_build: nativeBuildVersion ?? 'web',
  };
  if (outcome === 'failure') params.error_code = safeHealthErrorCode(error);

  if (Platform.OS === 'web') {
    const webSurface: ProductSurface = appSurface ?? 'customer';
    configureWebAnalytics(webSurface)?.('event', eventName, params);
    return;
  }

  // Keep native Analytics out of the web bundle. Native Analytics adds the
  // installed app version and device platform to each event automatically.
  void import('@react-native-firebase/analytics')
    .then(({ getAnalytics, logEvent }) => logEvent(getAnalytics(), eventName, params))
    .catch(() => {
      // Expo Go and unconfigured development builds may not include native Analytics.
    });
}

export function trackAppScreen(pathname: string, sessionSurface: AppSurface): void {
  const screen = analyticsScreen(pathname);
  const surface = appSurface ?? sessionSurface;
  if (!surface) return;

  if (Platform.OS === 'web') {
    trackWebScreen(surface, screen);
    return;
  }

  // Keep the native-only module out of the web bundle. The event contains only
  // a fixed screen label; Firebase Analytics assigns the native app stream.
  void import('@react-native-firebase/analytics')
    .then(({ getAnalytics, logScreenView }) =>
      logScreenView(getAnalytics(), {
        screen_name: `${surface}_${screen}`,
        screen_class: surface,
      }),
    )
    .catch(() => {
      // Expo Go and unconfigured development builds may not include native Analytics.
    });
}
