export const DEFAULT_PARTNER_NICKNAME = 'Partner';
export const PARTNER_NICKNAME_MAX = 40;

/** Trimmed, at most 40 characters, and never blank. */
export function normalizePartnerNickname(value: string | null | undefined): string {
  let name = '';
  // Whole code points, so the limit cannot cut an emoji in half.
  for (const char of (value ?? '').trim()) {
    if (name.length + char.length > PARTNER_NICKNAME_MAX) break;
    name += char;
  }
  return name.trim() || DEFAULT_PARTNER_NICKNAME;
}
