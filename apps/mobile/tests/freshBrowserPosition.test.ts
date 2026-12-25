import { describe, expect, it } from 'vitest';
import { getFreshBrowserPosition } from '../src/features/driver/freshBrowserPosition';

describe('fresh browser GPS position', () => {
  it('does not accept a cached position for going online', async () => {
    const fix = { timestamp: Date.now(), coords: { latitude: 28.46, longitude: 77.03, accuracy: 12 } } as GeolocationPosition;
    let options: PositionOptions | undefined;
    const geolocation = {
      getCurrentPosition(success: PositionCallback, _error?: PositionErrorCallback, requestOptions?: PositionOptions) {
        options = requestOptions;
        success(fix);
      },
    } as Pick<Geolocation, 'getCurrentPosition'>;

    await expect(getFreshBrowserPosition(geolocation)).resolves.toBe(fix);
    expect(options).toMatchObject({ enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
  });

  it('turns browser GPS timeout into an actionable message', async () => {
    const geolocation = {
      getCurrentPosition(_success: PositionCallback, error?: PositionErrorCallback) {
        error?.({ code: 3, message: 'timeout', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
      },
    } as Pick<Geolocation, 'getCurrentPosition'>;

    await expect(getFreshBrowserPosition(geolocation)).rejects.toThrow('Fresh GPS fix nahi mil raha');
  });
});
