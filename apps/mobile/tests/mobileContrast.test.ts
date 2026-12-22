import { describe, expect, it } from 'vitest';
import { contrastRatio } from '@drivx/design-tokens';
import { mobileTheme } from '../src/features/mobileTheme';

describe('mobile text contrast', () => {
  const { colors: c, statusInk: s } = mobileTheme;
  const pairs = [
    ['filled action', c.onPrimary, c.primary],
    ['pressed action', c.onPrimary, c.primaryPressed],
    ['brand card', c.textOnBrand, c.surfaceBrand],
    ['selected label', c.primaryInk, c.primarySoft],
    ['selected secondary text', c.textMuted, c.primarySoft],
    ['info status', s.info, c.infoSoft],
    ['success status', s.success, c.successSoft],
    ['warning status', s.warning, c.warningSoft],
    ['error status', s.danger, c.dangerSoft],
  ] as const;
  it.each(pairs)('%s meets 4.5:1', (_label, foreground, background) => {
    expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
  });
});
