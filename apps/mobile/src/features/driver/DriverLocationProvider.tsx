import { createContext, useContext, type ReactNode } from 'react';
import { usePublishDriverLocation, type DriverLocationStatus } from './dispatch';
import { useDriverProfile } from './profile';
import { useDriverTrip } from './trip-control';

type DriverLocationControl = {
  status: DriverLocationStatus;
  retry: () => void;
  enableBackground: () => Promise<void>;
};

const DriverLocationContext = createContext<DriverLocationControl | null>(null);

/** One location publisher for the driver session, independent of the open tab. */
export function DriverLocationProvider({ children }: { children: ReactNode }) {
  const profile = useDriverProfile();
  const trip = useDriverTrip();
  const ready = !profile.loading && !profile.unreadable && trip.data !== undefined;
  const location = usePublishDriverLocation(profile.profile?.availabilityState === 'online', trip.data?.id ?? null, ready);
  return <DriverLocationContext.Provider value={location}>{children}</DriverLocationContext.Provider>;
}

export function useDriverLocationControl() {
  const location = useContext(DriverLocationContext);
  if (!location) throw new Error('DriverLocationProvider is required');
  return location;
}
