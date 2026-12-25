import type { AppSurface } from '../lib/appSurface';

/** Validate notification links before handing them to the app router. */
export function notificationRouteForSurface(route: unknown, surface: Exclude<AppSurface, null>): string | null {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) return null;
  if (surface === 'driver' && route === '/driver/dues') return '/dues';
  return route;
}
