import { describe, expect, it } from 'vitest';
import { isPushOwnerAllowed, pushDeviceId, pushTokenHash, readPushOwner } from '../src/lib/pushOwnership';

describe('push ownership', () => {
  const deviceId = pushDeviceId('driver', 'test-token');
  const owner = { uid: 'driver-one', surface: 'driver' as const, deviceId, active: true };

  it('keeps account and surface ownership separate', () => {
    expect(pushTokenHash('test-token')).toHaveLength(64);
    expect(pushDeviceId('customer', 'test-token')).not.toBe(deviceId);
    expect(isPushOwnerAllowed(owner, 'driver-one', 'driver', deviceId)).toBe(true);
    expect(isPushOwnerAllowed(owner, 'other', 'driver', deviceId)).toBe(false);
    expect(isPushOwnerAllowed(owner, 'driver-one', 'customer', deviceId)).toBe(false);
    expect(isPushOwnerAllowed(owner, 'driver-one', 'all', deviceId)).toBe(true);
    expect(isPushOwnerAllowed({ ...owner, active: false }, 'driver-one', 'driver', deviceId)).toBe(false);
  });

  it('rejects unsafe ownership records', () => {
    expect(readPushOwner(owner)).toEqual(owner);
    expect(readPushOwner({ ...owner, uid: 'other/path' })).toBeNull();
    expect(readPushOwner({ ...owner, deviceId: '../unsafe' })).toBeNull();
  });
});
