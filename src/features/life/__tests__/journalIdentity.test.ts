import { describe, expect, it } from 'vitest';
import { DEFAULT_PARTNER_NICKNAME } from '@/lib/partnerNickname';
import { DEFAULT_OUTFIT, type SpaceMemberSummary } from '@/store/worldStore';
import { FALLBACK_PARTNER_LABEL, resolveJournalIdentity } from '../journalIdentity';

function makeMember(overrides: Partial<SpaceMemberSummary> = {}): SpaceMemberSummary {
  return {
    userId: crypto.randomUUID(),
    role: 'member',
    joinedAt: '2026-01-01T00:00:00Z',
    displayName: 'Member 1',
    profileDisplayName: null,
    outfit: { ...DEFAULT_OUTFIT },
    outfitRev: 0,
    online: false,
    ...overrides,
  };
}

describe('resolveJournalIdentity', () => {
  it('disables partner access in local preview when viewer or space is missing', () => {
    const partner = makeMember({ displayName: 'Starlight', profileDisplayName: 'Starlight' });
    const identity = resolveJournalIdentity({
      userId: null,
      spaceId: null,
      partnerUserId: partner.userId,
      partnerNickname: 'Starlight',
      spaceMembers: [partner],
    });

    expect(identity).toEqual({
      viewerId: null,
      spaceId: null,
      partnerId: null,
      partnerNickname: FALLBACK_PARTNER_LABEL,
      hasPartner: false,
    });
  });

  it('prefers the custom partnerNickname in a two-person space', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const partner = makeMember({ displayName: 'Sunbeam', profileDisplayName: 'Sunbeam' });

    const identity = resolveJournalIdentity({
      userId: viewerId,
      spaceId,
      partnerUserId: partner.userId,
      partnerNickname: 'Cozy Companion',
      spaceMembers: [partner],
    });

    expect(identity).toEqual({
      viewerId,
      spaceId,
      partnerId: partner.userId,
      partnerNickname: 'Cozy Companion',
      hasPartner: true,
    });
  });

  it('falls back to genuine profile display name when no custom nickname is set', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const partner = makeMember({ displayName: 'Sunbeam', profileDisplayName: 'Sunbeam' });

    const identity = resolveJournalIdentity({
      userId: viewerId,
      spaceId,
      partnerUserId: partner.userId,
      partnerNickname: DEFAULT_PARTNER_NICKNAME,
      spaceMembers: [partner],
    });

    expect(identity.partnerNickname).toBe('Sunbeam');
    expect(identity.hasPartner).toBe(true);
  });

  it('falls back to literal "partner" when neither custom nickname nor genuine profile name exists', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const partner = makeMember({ displayName: 'Member 1', profileDisplayName: null });

    const identity = resolveJournalIdentity({
      userId: viewerId,
      spaceId,
      partnerUserId: partner.userId,
      partnerNickname: DEFAULT_PARTNER_NICKNAME,
      spaceMembers: [partner],
    });

    expect(identity.partnerNickname).toBe('partner');
    expect(identity.hasPartner).toBe(true);
  });

  it('uses the selected member profile name in multi-member spaces rather than a single space nickname', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const first = makeMember({ displayName: 'Meadow', profileDisplayName: 'Meadow' });
    const second = makeMember({ displayName: 'Cloud', profileDisplayName: 'Cloud' });

    const identity = resolveJournalIdentity({
      userId: viewerId,
      spaceId,
      partnerUserId: second.userId,
      partnerNickname: 'Custom One',
      spaceMembers: [first, second],
    });

    expect(identity.partnerId).toBe(second.userId);
    expect(identity.partnerNickname).toBe('Cloud');
  });

  it('rejects missing targets or targets matching the viewer', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const selfMember = makeMember({ userId: viewerId, displayName: 'Self', profileDisplayName: 'Self' });

    const sameUser = resolveJournalIdentity({
      userId: viewerId,
      spaceId,
      partnerUserId: viewerId,
      partnerNickname: 'Self',
      spaceMembers: [selfMember],
    });
    expect(sameUser.hasPartner).toBe(false);
    expect(sameUser.partnerId).toBeNull();

    const unknownTarget = resolveJournalIdentity({
      userId: viewerId,
      spaceId,
      partnerUserId: crypto.randomUUID(),
      partnerNickname: 'Custom',
      spaceMembers: [],
    });
    expect(unknownTarget.hasPartner).toBe(false);
    expect(unknownTarget.partnerId).toBeNull();
  });
});
