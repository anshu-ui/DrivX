import { describe, expect, it } from 'vitest';
import { driverSupportsServiceType, DUTY_TERMS, profileRefusalFor, type DispatchProfileFacts } from '../src/dispatch';

describe('Daily Driver eligibility', () => {
  const hourlyDriver: DispatchProfileFacts = {
    uid: 'driver-1',
    fullName: 'Driver',
    verificationStatus: 'approved',
    availabilityState: 'online',
    serviceTypeIds: ['chauffeur_hourly'],
    dutyTermsVersion: DUTY_TERMS.version,
    availabilitySinceMs: null,
  };

  it('routes Daily Driver to drivers who already opt into hourly own-car packages', () => {
    expect(driverSupportsServiceType(hourlyDriver.serviceTypeIds, 'chauffeur_daily')).toBe(true);
    expect(profileRefusalFor(hourlyDriver, { serviceTypeId: 'chauffeur_daily' })).toBeNull();
  });

  it('lets chauffeur drivers receive every customer-car service offer', () => {
    expect(driverSupportsServiceType(['chauffeur_outstation'], 'chauffeur_daily')).toBe(true);
  });

  it('treats an empty service list as unrestricted for approved legacy profiles', () => {
    expect(driverSupportsServiceType([], 'chauffeur_daily')).toBe(true);
    expect(profileRefusalFor({ ...hourlyDriver, serviceTypeIds: [] }, { serviceTypeId: 'chauffeur_daily' })).toBeNull();
  });

  it('keeps fleet cab requests separate from chauffeur eligibility', () => {
    expect(driverSupportsServiceType(['chauffeur_hourly'], 'cab_premium')).toBe(false);
    expect(driverSupportsServiceType(['cab_premium'], 'chauffeur_daily')).toBe(false);
  });
});
