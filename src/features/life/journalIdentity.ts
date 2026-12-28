import { useMemo } from 'react';
import { DEFAULT_PARTNER_NICKNAME } from '@/lib/partnerNickname';
import { useWorldStore, type SpaceMemberSummary } from '@/store/worldStore';

export const FALLBACK_PARTNER_LABEL = 'partner';

const SYNTHETIC_MEMBER_LABEL = /^Member \d+$/;

export interface JournalIdentityInput {
  userId: string | null;
  spaceId: string | null;
  partnerUserId: string | null;
  partnerNickname: string;
  spaceMembers: readonly SpaceMemberSummary[];
}

export interface JournalIdentity {
  viewerId: string | null;
  spaceId: string | null;
  partnerId: string | null;
  partnerNickname: string;
  hasPartner: boolean;
}

function genuineProfileName(member: SpaceMemberSummary): string | null {
  if (member.profileDisplayName !== undefined) {
    const trimmed = member.profileDisplayName?.trim() ?? '';
    return trimmed || null;
  }
  const trimmed = member.displayName.trim();
  if (!trimmed || SYNTHETIC_MEMBER_LABEL.test(trimmed)) return null;
  return trimmed;
}

/**
 * Resolves the signed-in viewer, active space, and dynamic partner target for Journal.
 *
 * Precedence for partner label:
 * 1. Require live `userId` and `spaceId`.
 * 2. Look up `partnerUserId` in `spaceMembers` (reject missing or self).
 * 3. In a two-person space, prefer a customized `partnerNickname`.
 * 4. Otherwise use the selected member's genuine profile display name.
 * 5. Fall back to the literal `'partner'`.
 */
export function resolveJournalIdentity({
  userId,
  spaceId,
  partnerUserId,
  partnerNickname,
  spaceMembers,
}: JournalIdentityInput): JournalIdentity {
  if (!userId || !spaceId) {
    return {
      viewerId: userId,
      spaceId,
      partnerId: null,
      partnerNickname: FALLBACK_PARTNER_LABEL,
      hasPartner: false,
    };
  }

  const eligibleMembers = spaceMembers.filter(
    (member) => Boolean(member.userId) && member.userId !== userId,
  );
  const selected =
    partnerUserId && partnerUserId !== userId
      ? eligibleMembers.find((member) => member.userId === partnerUserId) ?? null
      : null;

  if (!selected) {
    return {
      viewerId: userId,
      spaceId,
      partnerId: null,
      partnerNickname: FALLBACK_PARTNER_LABEL,
      hasPartner: false,
    };
  }

  const trimmedCustom = partnerNickname.trim();
  const customNickname =
    trimmedCustom && trimmedCustom !== DEFAULT_PARTNER_NICKNAME ? trimmedCustom : null;
  const profileName = genuineProfileName(selected);
  const twoPersonSpace = eligibleMembers.length === 1;
  const resolvedNickname =
    (twoPersonSpace ? customNickname : null) || profileName || FALLBACK_PARTNER_LABEL;

  return {
    viewerId: userId,
    spaceId,
    partnerId: selected.userId,
    partnerNickname: resolvedNickname,
    hasPartner: true,
  };
}

/** Subscribes to world-store identity slices so partner/nickname changes update immediately. */
export function useJournalIdentity(): JournalIdentity {
  const userId = useWorldStore((state) => state.userId);
  const spaceId = useWorldStore((state) => state.spaceId);
  const partnerUserId = useWorldStore((state) => state.partnerUserId);
  const partnerNickname = useWorldStore((state) => state.partnerNickname);
  const spaceMembers = useWorldStore((state) => state.spaceMembers);

  return useMemo(
    () =>
      resolveJournalIdentity({
        userId,
        spaceId,
        partnerUserId,
        partnerNickname,
        spaceMembers,
      }),
    [userId, spaceId, partnerUserId, partnerNickname, spaceMembers],
  );
}
