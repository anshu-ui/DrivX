import { createContext, useContext } from 'react';
import type { useDriverDuesLive, useDriverProfileLive } from './profile';
import type { useDriverTripLive } from './trip-control';

export type DriverSessionData = {
  profile: ReturnType<typeof useDriverProfileLive>;
  dues: ReturnType<typeof useDriverDuesLive>;
  trip: ReturnType<typeof useDriverTripLive>;
};

export const DriverSessionContext = createContext<DriverSessionData | null>(null);

export function useDriverSessionData(): DriverSessionData {
  const value = useContext(DriverSessionContext);
  if (!value) throw new Error('DriverSessionContext is required inside the driver app.');
  return value;
}
