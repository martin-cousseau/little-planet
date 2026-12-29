import { parseLastSeenTimestamp } from '@/lib/lastConnected';
import { parseEquipped } from '@/lib/outfitAdapter';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import {
  ensurePlayerBootstrap,
  getSpaceWardrobes,
  RequestError,
  selectRows,
  type Profile,
  type SpaceMember,
  type WardrobeState,
} from '@/lib/supabase/client';
import {
  DEFAULT_OUTFIT,
  type CoupleSession,
  type SpaceMemberSummary,
} from '@/store/worldStore';

export interface LoadedSession {
  session: CoupleSession;
  /** When the player's own outfit was saved, for ordering live changes. */
  outfitRev: number;
  /** Persisted outfit revisions (Unix ms) for every hydrated space member. */
  outfitRevs: Record<string, number>;
}

/** Deterministic ordering across all clients: `joined_at asc, user_id asc`. */
export function sortSpaceMembers(members: readonly SpaceMember[]): SpaceMember[] {
  return [...members].sort(
    (a, b) =>
      (a.joined_at ?? '').localeCompare(b.joined_at ?? '') ||
      a.user_id.localeCompare(b.user_id),
  );
}

function profilePresentation(profile: Profile | undefined): 'male' | 'female' | undefined {
  const raw = profile?.avatar_config?.presentation;
  return raw === 'female' || raw === 'male' ? raw : undefined;
}

/**
 * The outfit comes from the player's own `wardrobe_state.equipped` row, with
 * `profiles.avatar_config.presentation` used only as a fallback when `equipped`
 * omits `presentation`. Nothing user-specific is hardcoded in code.
 */
function hydrateMemberOutfit(
  member: SpaceMember | undefined,
  wardrobes: readonly WardrobeState[],
  profiles: readonly Profile[],
): OutfitConfig {
  if (!member) return { ...DEFAULT_OUTFIT };
  const row = wardrobes.find((item) => item.user_id === member.user_id);
  const profile = profiles.find((item) => item.id === member.user_id);
  const pres = profilePresentation(profile);
  const fallback: OutfitConfig = pres ? { ...DEFAULT_OUTFIT, presentation: pres } : DEFAULT_OUTFIT;
  return parseEquipped(row?.equipped, fallback);
}

function equippedByUser(wardrobes: readonly WardrobeState[]) {
  return Object.fromEntries(wardrobes.map((row) => [row.user_id, row.equipped]));
}

function revOf(userId: string, wardrobes: readonly WardrobeState[]): number {
  const row = wardrobes.find((item) => item.user_id === userId);
  return Date.parse(row?.updated_at ?? '') || 0;
}

async function loadProfiles(userIds: readonly string[]): Promise<Profile[]> {
  if (userIds.length === 0) return [];
  try {
    const rows = await selectRows('profiles', {
      filters: [{ column: 'id', op: 'in', value: [...userIds] }],
    });
    if (!Array.isArray(rows)) return [];
    const allowed = new Set(userIds);
    return rows.filter((row): row is Profile => typeof row?.id === 'string' && allowed.has(row.id));
  } catch {
    return [];
  }
}

const SPACE_MEMBER_COLUMNS = [
  'space_id',
  'user_id',
  'role',
  'joined_at',
  'partner_nickname',
  'last_seen_at',
] as const;

const LEGACY_SPACE_MEMBER_COLUMNS = [
  'space_id',
  'user_id',
  'role',
  'joined_at',
  'partner_nickname',
] as const;

async function selectSpaceMembers(spaceId: string): Promise<SpaceMember[]> {
  const query = {
    filters: [{ column: 'space_id' as const, op: 'eq' as const, value: spaceId }],
    order: [
      { column: 'joined_at' as const, ascending: true },
      { column: 'user_id' as const, ascending: true },
    ],
  };
  try {
    return await selectRows('space_members', {
      columns: SPACE_MEMBER_COLUMNS,
      ...query,
    });
  } catch (error) {
    if (
      error instanceof RequestError &&
      (error.status === 400 || error.code === '42703' || error.code === 'PGRST204')
    ) {
      return selectRows('space_members', {
        columns: LEGACY_SPACE_MEMBER_COLUMNS,
        ...query,
      });
    }
    throw error;
  }
}

async function loadMembers(spaceId: string, userId: string, preferredPartnerUserId?: string | null) {
  const [rawMembers, wardrobes] = await Promise.all([
    selectSpaceMembers(spaceId),
    getSpaceWardrobes(spaceId),
  ]);
  const members = sortSpaceMembers(rawMembers);
  const profiles = await loadProfiles(members.map((member) => member.user_id));

  const me = members.find((member) => member.user_id === userId);
  const others = members.filter((member) => member.user_id !== userId);

  const outfitRevs: Record<string, number> = {};
  for (const member of members) {
    outfitRevs[member.user_id] = revOf(member.user_id, wardrobes);
  }

  const spaceMembers: SpaceMemberSummary[] = others.map((member, index) => {
    const profile = profiles.find((item) => item.id === member.user_id);
    const profileDisplayName = profile?.display_name?.trim() || null;
    const displayName = profileDisplayName || `Member ${index + 1}`;
    return {
      userId: member.user_id,
      role: member.role,
      joinedAt: member.joined_at ?? '',
      displayName,
      profileDisplayName,
      outfit: hydrateMemberOutfit(member, wardrobes, profiles),
      outfitRev: outfitRevs[member.user_id] ?? 0,
      online: false,
      lastSeenAt: parseLastSeenTimestamp(member.last_seen_at),
    };
  });

  const preferred = preferredPartnerUserId
    ? others.find((member) => member.user_id === preferredPartnerUserId)
    : undefined;
  const partner = preferred ?? others[0];

  return {
    me,
    partner,
    wardrobes,
    profiles,
    spaceMembers,
    outfitRevs,
  };
}

/**
 * The bootstrap RPC only returns ids, so the nickname, worlds and every
 * member's wardrobe are read right after it.
 */
export async function loadCoupleSession(): Promise<LoadedSession> {
  const { user_id: userId, space_id: spaceId, world_id: worldId } = await ensurePlayerBootstrap();
  const [{ me, partner, wardrobes, profiles, spaceMembers, outfitRevs }, worlds] = await Promise.all([
    loadMembers(spaceId, userId),
    selectRows('worlds', {
      filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
      order: [{ column: 'sort_order', ascending: true }],
    }),
  ]);
  const outfitRev = outfitRevs[userId] ?? 0;
  return {
    session: {
      spaceId,
      worldId,
      userId,
      partnerUserId: partner?.user_id ?? null,
      partnerNickname: me?.partner_nickname ?? null,
      partnerLastSeenAt: parseLastSeenTimestamp(partner?.last_seen_at),
      spawnIndex: me?.role === 'member' ? 1 : 0,
      localRole: me?.role ?? null,
      worlds,
      localOutfit: hydrateMemberOutfit(me, wardrobes, profiles),
      partnerOutfit: hydrateMemberOutfit(partner, wardrobes, profiles),
      wardrobes: equippedByUser(wardrobes),
      spaceMembers,
      outfitRevs,
    },
    outfitRev,
    outfitRevs,
  };
}

/** Looks the space members up again, e.g. when a partner joins after initial load. */
export async function loadPartner(
  spaceId: string,
  userId: string,
  preferredPartnerUserId?: string | null,
) {
  const { partner, wardrobes, profiles, spaceMembers, outfitRevs } = await loadMembers(
    spaceId,
    userId,
    preferredPartnerUserId,
  );
  return {
    partnerUserId: partner?.user_id ?? null,
    partnerLastSeenAt: parseLastSeenTimestamp(partner?.last_seen_at),
    partnerOutfit: hydrateMemberOutfit(partner, wardrobes, profiles),
    wardrobes: equippedByUser(wardrobes),
    spaceMembers,
    outfitRevs,
  };
}
