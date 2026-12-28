import { parseEquipped } from '@/lib/outfitAdapter';
import {
  ensurePlayerBootstrap,
  getSpaceWardrobes,
  selectRows,
  type SpaceMember,
  type WardrobeState,
} from '@/lib/supabase/client';
import { DEFAULT_OUTFIT, type CoupleSession } from '@/store/worldStore';

export interface LoadedSession {
  session: CoupleSession;
  /** When the player's own outfit was saved, for ordering live changes. */
  outfitRev: number;
}

async function loadMembers(spaceId: string, userId: string) {
  const [members, wardrobes] = await Promise.all([
    selectRows('space_members', {
      filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
      order: [{ column: 'joined_at', ascending: true }],
    }),
    getSpaceWardrobes(spaceId),
  ]);
  return {
    me: members.find((member) => member.user_id === userId),
    partner: members.find((member) => member.user_id !== userId),
    wardrobes,
  };
}

/**
 * The outfit comes from the player's own `wardrobe_state.equipped` row. A
 * wardrobe that has no look saved yet falls back to the generic neutral
 * placeholder; nothing about a player is decided in code.
 */
function outfitOf(member: SpaceMember | undefined, wardrobes: WardrobeState[]) {
  if (!member) return { ...DEFAULT_OUTFIT };
  const row = wardrobes.find((item) => item.user_id === member.user_id);
  return parseEquipped(row?.equipped, DEFAULT_OUTFIT);
}

function equippedByUser(wardrobes: WardrobeState[]) {
  return Object.fromEntries(wardrobes.map((row) => [row.user_id, row.equipped]));
}

/**
 * The bootstrap RPC only returns ids, so the nickname, worlds and both
 * wardrobes are read right after it.
 */
export async function loadCoupleSession(): Promise<LoadedSession> {
  const { user_id: userId, space_id: spaceId, world_id: worldId } = await ensurePlayerBootstrap();
  const [{ me, partner, wardrobes }, worlds] = await Promise.all([
    loadMembers(spaceId, userId),
    selectRows('worlds', {
      filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
      order: [{ column: 'sort_order', ascending: true }],
    }),
  ]);
  const mine = wardrobes.find((row) => row.user_id === userId);
  return {
    session: {
      spaceId,
      worldId,
      userId,
      partnerUserId: partner?.user_id ?? null,
      partnerNickname: me?.partner_nickname ?? null,
      spawnIndex: me?.role === 'member' ? 1 : 0,
      worlds,
      localOutfit: outfitOf(me, wardrobes),
      partnerOutfit: outfitOf(partner, wardrobes),
      wardrobes: equippedByUser(wardrobes),
    },
    outfitRev: Date.parse(mine?.updated_at ?? '') || 0,
  };
}

/** Looks the partner up again, for one who joined the space after we loaded it. */
export async function loadPartner(spaceId: string, userId: string) {
  const { partner, wardrobes } = await loadMembers(spaceId, userId);
  return {
    partnerUserId: partner?.user_id ?? null,
    partnerOutfit: outfitOf(partner, wardrobes),
    wardrobes: equippedByUser(wardrobes),
  };
}
