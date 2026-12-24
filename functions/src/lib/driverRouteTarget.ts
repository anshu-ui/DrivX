/** The route a driver should see at each stage of an assigned booking. */
export function driverRouteTarget(status: string, serviceTypeId: unknown): 'pickup' | 'destination' | null {
  if (status === 'assigned' || status === 'driver_en_route') return 'pickup';
  if (serviceTypeId !== 'chauffeur_daily' && ['trip_started', 'in_progress', 'destination_reached'].includes(status)) {
    return 'destination';
  }
  return null;
}
