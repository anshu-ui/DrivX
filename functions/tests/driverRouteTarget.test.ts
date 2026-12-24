import { describe, expect, it } from 'vitest';
import { driverRouteTarget } from '../src/lib/driverRouteTarget';

describe('driver route target', () => {
  it.each(['assigned', 'driver_en_route'])('shows the pickup route while %s', (status) => {
    expect(driverRouteTarget(status, 'chauffeur_city')).toBe('pickup');
    expect(driverRouteTarget(status, 'chauffeur_daily')).toBe('pickup');
  });

  it.each(['trip_started', 'in_progress', 'destination_reached'])('uses the destination only for fixed-destination trips while %s', (status) => {
    expect(driverRouteTarget(status, 'chauffeur_city')).toBe('destination');
    expect(driverRouteTarget(status, 'chauffeur_daily')).toBeNull();
  });

  it.each(['driver_arrived', 'completed', 'cancelled', 'searching'])('does not request a new route while %s', (status) => {
    expect(driverRouteTarget(status, 'chauffeur_city')).toBeNull();
  });
});
