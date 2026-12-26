import { createContext, useContext, type ReactNode } from 'react';
import { usePublishDriverLocation, type DriverLocationStatus } from './dispatch';
import { useDriverDuesLive, useDriverProfileLive } from './profile';
import { useDriverTripLive } from './trip-control';
import { DriverSessionContext } from './DriverSessionContext';

type DriverLocationControl = {
  status: DriverLocationStatus;
  retry: () => void;
  enableBackground: () => Promise<void>;
};

const DriverLocationContext = createContext<DriverLocationControl | null>(null);

/** One location publisher for the driver session, independent of the open tab. */
export function DriverLocationProvider({ children }: { children: ReactNode }) {
  const profile = useDriverProfileLive();
  const dues = useDriverDuesLive();
  const approved = profile.profile?.verificationStatus === 'approved';
  const trip = useDriverTripLive(approved);
  const ready = !profile.loading && !profile.unreadable && (!approved || trip.data !== undefined);
  const location = usePublishDriverLocation(profile.profile?.availabilityState === 'online', trip.data?.id ?? null, ready);
  return (
    <DriverSessionContext.Provider value={{ profile, dues, trip }}>
      <DriverLocationContext.Provider value={location}>{children}</DriverLocationContext.Provider>
    </DriverSessionContext.Provider>
  );
}

export function useDriverLocationControl() {
  const location = useContext(DriverLocationContext);
  if (!location) throw new Error('DriverLocationProvider is required');
  return location;
}
