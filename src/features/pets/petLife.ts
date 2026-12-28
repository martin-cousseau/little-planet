import type { Pet } from '@/lib/supabase/client';

/** Hours without petting before a pet's life drains completely from 100% to 0%. */
export const PET_NEGLECT_LIFETIME_HOURS = 36;
export const PET_NEGLECT_LIFETIME_MS = PET_NEGLECT_LIFETIME_HOURS * 60 * 60 * 1000;

export type PetLifeTimestamps = Pick<Pet, 'last_petted_at' | 'created_at'>;

/** Returns the reference timestamp (ms) used for silent neglect decay. */
export function petReferenceTimestampMs(pet: PetLifeTimestamps): number | null {
  const raw = pet.last_petted_at ?? pet.created_at;
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Computes a pet's current life percentage (0–100) from silent neglect decay.
 * - 100% right after petting (or adoption).
 * - Decays linearly over PET_NEGLECT_LIFETIME_HOURS (36h).
 * - Strictly 0% only once the full threshold has elapsed.
 */
export function computePetLifePct(pet: PetLifeTimestamps, nowMs: number = Date.now()): number {
  const refMs = petReferenceTimestampMs(pet);
  if (refMs === null) return 100;
  const elapsedMs = Math.max(0, nowMs - refMs);
  if (elapsedMs >= PET_NEGLECT_LIFETIME_MS) return 0;
  if (elapsedMs === 0) return 100;
  const rawPct = (1 - elapsedMs / PET_NEGLECT_LIFETIME_MS) * 100;
  return Math.max(1, Math.min(100, Math.round(rawPct)));
}

/** True once silent neglect has drained a pet's life all the way to 0%. */
export function isPetNeglectedToDeath(pet: PetLifeTimestamps, nowMs: number = Date.now()): boolean {
  return computePetLifePct(pet, nowMs) <= 0;
}
