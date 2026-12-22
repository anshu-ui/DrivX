/** Accept pasted codes with spaces or hyphens, including existing legacy codes. */
export function normalizeReferralCode(value: string): string | null {
  const code = value.trim().toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{1,24}$/.test(code) ? code : null;
}
