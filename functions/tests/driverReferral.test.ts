import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock('../src/lib/admin', () => {
  const snapshot = (path: string) => ({ exists: store.has(path), data: () => store.get(path) });
  const ref = (path: string) => ({ path, get: async () => snapshot(path) });
  const transaction = {
    get: async (doc: { path: string }) => snapshot(doc.path),
    create: (doc: { path: string }, value: Record<string, unknown>) => {
      if (store.has(doc.path)) throw new Error('Document already exists');
      store.set(doc.path, value);
    },
    update: (doc: { path: string }, value: Record<string, unknown>) => store.set(doc.path, { ...store.get(doc.path), ...value }),
  };
  return {
    db: () => ({ doc: ref, runTransaction: async (run: (tx: typeof transaction) => Promise<unknown>) => run(transaction) }),
    serverTimestamp: () => 123,
  };
});

import { callerFromVerifiedToken } from '../src/lib/guards';
import { claimDriverReferralCodeForCaller } from '../src/functions/rewards';

const driver = callerFromVerifiedToken('new-driver', { role: 'driver', roles: ['driver'] });

beforeEach(() => {
  store.clear();
  store.set('rewardAccounts/new-driver', { driverReferralCode: 'DRXABCDEF', driverTrips: 0 });
  store.set('rewardCodes/driver_DRXABCDEF', { uid: 'new-driver', role: 'driver' });
  store.set('rewardCodes/driver_DRX234567', { uid: 'inviting-driver', role: 'driver' });
});

describe('driver referral claims', () => {
  it('records the inviting and invited drivers once', async () => {
    await expect(claimDriverReferralCodeForCaller(driver, { code: ' drx-234567 ' })).resolves.toEqual({ ok: true });
    expect(store.get('rewardReferrals/driver_new-driver')).toMatchObject({
      kind: 'driver', referrerUid: 'inviting-driver', referredUid: 'new-driver', code: 'DRX234567', status: 'pending',
    });
    await expect(claimDriverReferralCodeForCaller(driver, { code: 'DRX234567' })).rejects.toThrow('already been applied');
  });

  it('rejects invalid, self, and customer-only codes', async () => {
    store.set('rewardCodes/customer_DRX999999', { uid: 'customer', role: 'customer' });
    await expect(claimDriverReferralCodeForCaller(driver, { code: 'UNKNOWN' })).rejects.toThrow('not found');
    await expect(claimDriverReferralCodeForCaller(driver, { code: 'DRXABCDEF' })).rejects.toThrow('own referral');
    await expect(claimDriverReferralCodeForCaller(driver, { code: 'DRX999999' })).rejects.toThrow('not found');
    expect(store.has('rewardReferrals/driver_new-driver')).toBe(false);
  });

  it('rejects paused referrals, completed trips and non-driver accounts', async () => {
    store.set('appConfig/rewards', { driverReferralEnabled: false });
    await expect(claimDriverReferralCodeForCaller(driver, { code: 'DRX234567' })).rejects.toThrow('paused');
    store.delete('appConfig/rewards');
    store.set('rewardAccounts/new-driver', { driverReferralCode: 'DRXABCDEF', driverTrips: 1 });
    await expect(claimDriverReferralCodeForCaller(driver, { code: 'DRX234567' })).rejects.toThrow('first completed trip');
    const customer = callerFromVerifiedToken('customer', { role: 'customer', roles: ['customer'] });
    await expect(claimDriverReferralCodeForCaller(customer, { code: 'DRX234567' })).rejects.toThrow('Driver role required');
  });
});
