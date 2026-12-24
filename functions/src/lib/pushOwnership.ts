import { createHash } from 'node:crypto';

export type PushSurface = 'customer' | 'driver' | 'admin';
export type PushOwner = { uid: string; surface: PushSurface; deviceId: string; active: boolean };

export function pushTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function pushDeviceId(surface: PushSurface, token: string): string {
  return createHash('sha256').update(`${surface}:${token}`).digest('hex');
}

/** Only use server-written, well-formed ownership records as document paths. */
export function readPushOwner(value: unknown): PushOwner | null {
  if (!value || typeof value !== 'object') return null;
  const owner = value as Record<string, unknown>;
  if (typeof owner.uid !== 'string' || !owner.uid || owner.uid.includes('/') ||
      typeof owner.surface !== 'string' || !['customer', 'driver', 'admin'].includes(owner.surface) ||
      typeof owner.deviceId !== 'string' || !/^[a-f0-9]{64}$/.test(owner.deviceId) ||
      typeof owner.active !== 'boolean') return null;
  return owner as PushOwner;
}

/** Missing records remain compatible with devices registered before ownership tracking. */
export function isPushOwnerAllowed(owner: PushOwner | null, uid: string, surface: string, deviceId: string | null): boolean {
  if (!owner) return true;
  return owner.active && owner.uid === uid && (surface === 'all' || owner.surface === surface) &&
    (deviceId === null || owner.deviceId === deviceId);
}
