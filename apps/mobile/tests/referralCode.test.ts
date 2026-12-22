import { describe, expect, it } from 'vitest';
import { normalizeReferralCode } from '../src/features/rewards/referralCode';

describe('referral code input', () => {
  it('normalizes copied codes without changing legacy codes', () => {
    expect(normalizeReferralCode(' drx-23ab 456 ')).toBe('DRX23AB456');
    expect(normalizeReferralCode('abcdefghijklmnopqrstuvwx')).toBe('ABCDEFGHIJKLMNOPQRSTUVWX');
  });

  it('rejects empty, malformed and oversized codes', () => {
    expect(normalizeReferralCode(' - ')).toBeNull();
    expect(normalizeReferralCode('DRX!123')).toBeNull();
    expect(normalizeReferralCode('A'.repeat(25))).toBeNull();
  });
});
