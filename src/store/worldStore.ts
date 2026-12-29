/**
 * Little Planet v2 — World, Multiplayer, Speech Bubble & Wardrobe Zustand Store
 */

import { create } from 'zustand';
import {
  getCatalogItem,
  getCatalogItemAccentHex,
  getCatalogItemsBySlot,
  getCatalogSets,
  type WardrobeGroup,
  type WardrobeSlot,
} from '@/data/wardrobeCatalog';
import { ATRIUM_SPAWNS } from '@/engine/atriumWorld';
import type {
  CharacterMoodBoost,
  MoodBoostBadge,
  MoodToast,
} from '@/features/interactions/kissTypes';
import { parseLastSeenTimestamp } from '@/lib/lastConnected';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import { DEFAULT_PARTNER_NICKNAME, normalizePartnerNickname } from '@/lib/partnerNickname';
import type {
  Direction,
  EmoteId,
  InterpolatedPose,
  OutfitConfig,
  PlayerAction,
  PlayerActivity,
} from '@/lib/realtime/interpolation';
import {
  CHAT_MAX_LENGTH,
  EPHEMERAL_TTL_MS,
  type ConnectionStatus,
} from '@/lib/realtime/presence';
import type { WardrobeState, World } from '@/lib/supabase/client';

export type ActiveSheet =
  | 'none'
  | 'wardrobe'
  | 'chat'
  | 'hub-switcher'
  | 'settings'
  | 'rewards'
  | 'mood-picker';

/** Whose avatar the wardrobe is dressing. */
export type AvatarTarget = 'me' | 'partner';

/** What the local player is called in their own HUD. */
export const LOCAL_PLAYER_LABEL = 'Me';

export const BUBBLE_TTL_MS = EPHEMERAL_TTL_MS;

/** Maximum daily mood boost steps awarded from kisses. */
export const MAX_DAILY_MOOD_BOOST = 5;
/** Minimum interval between mood boost increments (visual kiss stays replayable). */
export const MOOD_BOOST_COOLDOWN_MS = 15_000;

export type { CharacterMoodBoost, MoodBoostBadge, MoodToast };

export interface RecordKissMoodBoostInput {
  recipient: 'self' | 'partner';
  nowMs?: number;
  today?: string;
}

export interface RecordKissMoodBoostResult {
  boosted: boolean;
  rateLimited: boolean;
  recipientBoost: CharacterMoodBoost;
  giverBoost: CharacterMoodBoost;
}

export interface HubSummary {
  id: string;
  name: string;
  icon: string;
  subtitle: string;
  available?: boolean;
  href?: '/travel';
}

export interface LocalPlayerState {
  id: string;
  displayName: string;
  x: number;
  y: number;
  z: number;
  dir: Direction;
  action: PlayerAction;
  activity: PlayerActivity;
  outfit: OutfitConfig;
}

export interface PartnerState {
  online: boolean;
  id: string;
  displayName: string;
  worldId: string;
  x: number;
  y: number;
  z: number;
  dir: Direction;
  action: PlayerAction;
  activity: PlayerActivity;
  outfit: OutfitConfig;
  lastSeenAt: number | null;
}

export interface SpeechBubble {
  id: string;
  playerId: string;
  kind: 'chat' | 'emote';
  text?: string;
  emote?: EmoteId;
  createdAt: number;
  expiresAt: number;
}

export interface WardrobeSwatchItem {
  id: string;
  label: string;
  hex: string;
  accentHex?: string;
  group?: WardrobeGroup;
}

export interface WardrobeOutfitPreset {
  id: string;
  label: string;
  description: string;
  group: WardrobeGroup;
  swatches: [string, string, string];
  outfit: OutfitConfig;
}

export interface EmoteMeta {
  id: EmoteId;
  emoji: string;
  label: string;
  accent: string;
}

export const DEFAULT_HUBS: HubSummary[] = [
  {
    id: 'university-atrium',
    name: 'Sunlit Conservatory',
    icon: '☕',
    subtitle: 'Cozy study & espresso hub',
    available: true,
  },
  {
    id: 'travel-planet',
    name: 'Travel Planet',
    icon: '/assets/travel/ui/travel-planet.png',
    subtitle: 'Your journeys around Earth',
    available: true,
    href: '/travel',
  },
  {
    id: 'our-loft',
    name: 'Our Loft',
    icon: '🪴',
    subtitle: 'Customizable home hub (coming soon)',
    available: false,
  },
];

/**
 * Generic neutral placeholder look. Used by the unconfigured local preview and
 * to fill slots a saved `wardrobe_state.equipped` row does not set. Every
 * player's real look is loaded from Supabase.
 */
export const DEFAULT_OUTFIT: OutfitConfig = {
  skinTone: 'warm-ivory',
  hairStyle: 'soft-bob',
  hairColor: 'espresso',
  top: 'cream-cardigan',
  bottom: 'charcoal-trousers',
  accessory: 'none',
};

interface SetPresetExtras {
  description: string;
  swatches: [string, string, string];
  skinTone?: string;
  hairStyle?: string;
  hairColor?: string;
}

const SET_PRESET_EXTRAS: Readonly<Record<string, SetPresetExtras>> = {
  'atrium-study': {
    description: 'Sage knit, charcoal trousers & round glasses',
    swatches: ['#5B9E8D', '#3B3635', '#D89B62'],
    skinTone: 'warm-ivory',
    hairStyle: 'soft-bob',
    hairColor: 'espresso',
  },
  'espresso-barista': {
    description: 'Cream cardigan, indigo jeans & takeaway cup',
    swatches: ['#EAE0D0', '#41597A', '#6F4E37'],
    skinTone: 'warm-honey',
    hairStyle: 'messy-crop',
    hairColor: 'chestnut',
  },
  'cozy-rainy-day': {
    description: 'Terracotta hoodie, olive joggers & studio cans',
    swatches: ['#C46D53', '#5B6B52', '#4A4340'],
    skinTone: 'golden-tan',
    hairStyle: 'high-bun',
    hairColor: 'midnight',
  },
  'gallery-stroll': {
    description: 'Oat turtleneck, pleated skirt & wool beret',
    swatches: ['#D89B62', '#6E4C52', '#8E4A49'],
    skinTone: 'porcelain',
    hairStyle: 'wavy-long',
    hairColor: 'auburn',
  },
};

function catalogSlotToSwatches(slot: WardrobeSlot): WardrobeSwatchItem[] {
  return getCatalogItemsBySlot(slot).map((item) => {
    const accentHex = getCatalogItemAccentHex(slot, item.id);
    return {
      id: item.id,
      label: item.label,
      hex: item.paletteHint,
      ...(accentHex ? { accentHex } : {}),
      group: item.group,
    };
  });
}

function catalogSetsToPresets(): WardrobeOutfitPreset[] {
  return getCatalogSets().map((set) => {
    const extras = SET_PRESET_EXTRAS[set.id];
    const topItem = getCatalogItem('top', set.top);
    const bottomItem = getCatalogItem('bottom', set.bottom);
    const accessoryItem = getCatalogItem('accessory', set.accessory);
    const defaultDesc =
      set.accessory !== 'none' && accessoryItem
        ? `${topItem?.label ?? set.top}, ${bottomItem?.label ?? set.bottom} & ${accessoryItem.label}`
        : `${topItem?.label ?? set.top} & ${bottomItem?.label ?? set.bottom}`;
    const swatches: [string, string, string] = extras?.swatches ?? [
      topItem?.paletteHint ?? '#EAE0D0',
      bottomItem?.paletteHint ?? '#3B3635',
      accessoryItem?.paletteHint ?? '#D8CEC2',
    ];
    return {
      id: set.id,
      label: set.label,
      description: extras?.description ?? defaultDesc,
      group: set.group,
      swatches,
      outfit: {
        skinTone: extras?.skinTone ?? DEFAULT_OUTFIT.skinTone,
        hairStyle: extras?.hairStyle ?? DEFAULT_OUTFIT.hairStyle,
        hairColor: extras?.hairColor ?? DEFAULT_OUTFIT.hairColor,
        top: set.top,
        bottom: set.bottom,
        accessory: set.accessory,
      },
    };
  });
}

export const WARDROBE_CATALOG = {
  skinTones: [
    { id: 'porcelain', label: 'Porcelain', hex: '#F6DFCE' },
    { id: 'warm-ivory', label: 'Warm Ivory', hex: '#EFC9AC' },
    { id: 'warm-honey', label: 'Warm Honey', hex: '#D8A377' },
    { id: 'golden-tan', label: 'Golden Tan', hex: '#BD8358' },
    { id: 'rich-caramel', label: 'Caramel', hex: '#945E3E' },
    { id: 'deep-espresso', label: 'Deep Umber', hex: '#633B28' },
  ] satisfies WardrobeSwatchItem[],

  hairStyles: catalogSlotToSwatches('hair'),

  hairColors: [
    { id: 'espresso', label: 'Espresso', hex: '#38251F' },
    { id: 'chestnut', label: 'Chestnut', hex: '#6B422D' },
    { id: 'honey-blonde', label: 'Honey', hex: '#C79B59' },
    { id: 'auburn', label: 'Auburn', hex: '#9A4834' },
    { id: 'midnight', label: 'Midnight', hex: '#262936' },
    { id: 'ash-sage', label: 'Ash Sage', hex: '#71857D' },
  ] satisfies WardrobeSwatchItem[],

  tops: catalogSlotToSwatches('top'),

  bottoms: catalogSlotToSwatches('bottom'),

  accessories: catalogSlotToSwatches('accessory'),

  shoes: catalogSlotToSwatches('shoes'),

  sets: catalogSetsToPresets(),
};

export const EMOTE_META: Record<EmoteId, EmoteMeta> = {
  wave: { id: 'wave', emoji: '👋', label: 'Wave', accent: '#D89B62' },
  heart: { id: 'heart', emoji: '💛', label: 'Heart', accent: '#E09A5C' },
  coffee: { id: 'coffee', emoji: '☕', label: 'Coffee', accent: '#B98052' },
  cheer: { id: 'cheer', emoji: '✨', label: 'Cheer', accent: '#5B9E8D' },
  clap: { id: 'clap', emoji: '👏', label: 'Clap', accent: '#C48A64' },
};

export const EMOTE_ORDER: EmoteId[] = ['wave', 'heart', 'coffee', 'cheer', 'clap'];

export interface PushChatBubbleInput {
  id?: string;
  playerId: string;
  displayName?: string;
  text: string;
  createdAt?: number;
  ttlMs?: number;
}

export interface PushEmoteBubbleInput {
  id?: string;
  playerId: string;
  emote: EmoteId;
  createdAt?: number;
  ttlMs?: number;
}

export type PartnerPresenceUpdate =
  | (Partial<Omit<PartnerState, 'online'>> & { online: boolean })
  | null;

/** Summary of another member in the same space (supports 2+ member spaces). */
export interface SpaceMemberSummary {
  userId: string;
  role: 'owner' | 'member';
  joinedAt: string;
  displayName: string;
  /** Genuine profile display name from Supabase, or null when unset (distinct from fallback labels). */
  profileDisplayName?: string | null;
  outfit: OutfitConfig;
  outfitRev: number;
  online: boolean;
  /** Persisted or observed last-connected Unix ms timestamp, or null when never recorded. */
  lastSeenAt?: number | null;
}

/** Everything a signed-in player needs, loaded once per sign-in. */
export interface CoupleSession {
  spaceId: string;
  worldId: string;
  userId: string;
  /** Null until the partner has joined the space. */
  partnerUserId: string | null;
  partnerNickname: string | null;
  /** Persisted last-connected timestamp (Unix ms) for the active partner, or null. */
  partnerLastSeenAt?: number | null;
  /** 0 for the space owner, 1 for the member. Both clients agree on it. */
  spawnIndex: 0 | 1;
  /** The local member's role in the space from Supabase `space_members.role`. */
  localRole?: 'owner' | 'member' | null;
  worlds: World[];
  localOutfit: OutfitConfig;
  partnerOutfit: OutfitConfig;
  /** Stored `equipped` JSON by user id, so that saving keeps unknown keys. */
  wardrobes: Record<string, WardrobeState['equipped']>;
  /** All other members of the space in deterministic order (joined_at asc, user_id asc). */
  spaceMembers?: SpaceMemberSummary[];
  /** Persisted outfit revision timestamps (Unix ms) keyed by user id. */
  outfitRevs?: Record<string, number>;
}

export interface WorldStoreState {
  /** The four ids are null in the local preview. */
  spaceId: string | null;
  worldId: string | null;
  userId: string | null;
  partnerUserId: string | null;
  /** The local member's role in the active space, or null in offline preview. */
  spaceRole: 'owner' | 'member' | null;
  /** What this player calls their partner. Never blank, never sent to them. */
  partnerNickname: string;
  worlds: World[];
  wardrobes: Record<string, WardrobeState['equipped']>;
  /** Other members in the space, ordered deterministically by joined_at asc, user_id asc. */
  spaceMembers: SpaceMemberSummary[];
  /** Newest known outfit revision (Unix ms) by user id. */
  outfitRevs: Record<string, number>;
  connectionStatus: ConnectionStatus;
  currentHubId: string;
  hubs: HubSummary[];
  localPlayer: LocalPlayerState;
  partner: PartnerState;
  bubbles: SpeechBubble[];
  activeSheet: ActiveSheet;
  emoteWheelOpen: boolean;
  moodBoosts: Record<'self' | 'partner', CharacterMoodBoost>;
  moodToast: MoodToast | null;
}

export interface WorldStoreActions {
  setLocalPosition: (
    pos: Partial<Pick<LocalPlayerState, 'x' | 'y' | 'z' | 'dir' | 'action'>>,
  ) => void;
  hydrateSession: (session: CoupleSession) => void;
  /** The partner joined after this player loaded the space. */
  linkPartner: (
    partner: Pick<CoupleSession, 'partnerUserId' | 'partnerOutfit' | 'wardrobes'> & {
      partnerLastSeenAt?: number | null;
      spaceMembers?: SpaceMemberSummary[];
      outfitRevs?: Record<string, number>;
    },
  ) => void;
  /** Switches the active partner target in spaces with more than 2 members. */
  selectPartner: (userId: string) => void;
  /** Updates online indicators across `spaceMembers`. */
  setOnlineMembers: (onlineUserIds: readonly string[]) => void;
  /** Merges persisted `last_seen_at` timestamps (Unix ms) monotonically for space members and partner. */
  syncMembersLastSeen: (lastSeenByUserId: Readonly<Record<string, number | null>>) => void;
  /** Applies an incoming outfit update (broadcast or DB) to caches, members, and active avatars. */
  applyMemberOutfit: (
    userId: string,
    outfit: OutfitConfig,
    equipped?: WardrobeState['equipped'],
    rev?: number,
  ) => void;
  /** Blank resets to 'Partner'. */
  setPartnerNickname: (name: string | null) => void;
  setLocalOutfit: (outfit: OutfitConfig) => void;
  setPartnerOutfit: (outfit: OutfitConfig) => void;
  setWardrobeEquipped: (userId: string, equipped: WardrobeState['equipped']) => void;
  updateOutfitPart: <K extends keyof OutfitConfig>(
    part: K,
    value: OutfitConfig[K],
    target?: AvatarTarget,
  ) => void;
  applyOutfitPreset: (presetId: string, target?: AvatarTarget) => void;
  setLocalActivity: (activity: PlayerActivity) => void;
  setPartnerPresence: (presence: PartnerPresenceUpdate) => void;
  setPartnerPose: (pose: InterpolatedPose) => void;
  pushChatBubble: (input: PushChatBubbleInput) => SpeechBubble | null;
  pushEmoteBubble: (input: PushEmoteBubbleInput) => SpeechBubble;
  pruneExpiredBubbles: (now?: number) => void;
  clearBubbles: () => void;
  setActiveSheet: (sheet: ActiveSheet) => void;
  toggleSheet: (sheet: Exclude<ActiveSheet, 'none'>) => void;
  setEmoteWheelOpen: (open: boolean) => void;
  setCurrentHub: (hubId: string) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  recordKissMoodBoost: (input: RecordKissMoodBoostInput) => RecordKissMoodBoostResult;
  dismissMoodToast: () => void;
  resetStore: () => void;
}

export type WorldStore = WorldStoreState & WorldStoreActions;

let bubbleSeq = 0;
let bubbleExpiryTimer: ReturnType<typeof setTimeout> | null = null;

function nextBubbleId(prefix: string, timestamp: number): string {
  bubbleSeq += 1;
  return `${prefix}-${timestamp}-${bubbleSeq}`;
}

function clearBubbleExpiryTimer(): void {
  if (bubbleExpiryTimer !== null) {
    clearTimeout(bubbleExpiryTimer);
    bubbleExpiryTimer = null;
  }
}

/**
 * Schedules a single store-level timer for the earliest bubble expiry so chat
 * bubbles are always removed from memory after their TTL, even if the overlay
 * unmounts or is not rendered.
 */
function scheduleBubblePrune(bubbles: SpeechBubble[], now: number): void {
  clearBubbleExpiryTimer();
  if (bubbles.length === 0) return;

  let earliestExpiresAt = Infinity;
  for (const bubble of bubbles) {
    if (bubble.expiresAt < earliestExpiresAt) {
      earliestExpiresAt = bubble.expiresAt;
    }
  }

  const delayMs = Math.max(1, earliestExpiresAt - now);
  bubbleExpiryTimer = setTimeout(() => {
    bubbleExpiryTimer = null;
    useWorldStore.getState().pruneExpiredBubbles(Date.now());
  }, delayMs);

  if (typeof bubbleExpiryTimer === 'object' && bubbleExpiryTimer !== null && 'unref' in bubbleExpiryTimer) {
    (bubbleExpiryTimer as { unref: () => void }).unref();
  }
}

/** Merges an `OutfitConfig`'s known slots onto an existing `equipped` JSON record. */
function mergeEquipped(
  previous: WardrobeState['equipped'] | undefined,
  outfit: OutfitConfig,
): WardrobeState['equipped'] {
  return {
    ...(previous ?? {}),
    skinTone: outfit.skinTone,
    hairStyle: outfit.hairStyle,
    hairColor: outfit.hairColor,
    top: outfit.top,
    bottom: outfit.bottom,
    accessory: outfit.accessory,
    ...(outfit.shoes !== undefined ? { shoes: outfit.shoes } : {}),
    ...(outfit.presentation ? { presentation: outfit.presentation } : {}),
  };
}

/** The slice of state that holds the outfit of `target`, keeping `spaceMembers` aligned. */
function withOutfit(state: WorldStoreState, target: AvatarTarget, outfit: OutfitConfig) {
  const copy = { ...outfit };
  if (target === 'me') {
    return { localPlayer: { ...state.localPlayer, outfit: copy } };
  }
  const partnerId = state.partnerUserId;
  const spaceMembers =
    partnerId && state.spaceMembers.some((member) => member.userId === partnerId)
      ? state.spaceMembers.map((member) =>
          member.userId === partnerId ? { ...member, outfit: { ...copy } } : member,
        )
      : state.spaceMembers;
  return {
    partner: { ...state.partner, outfit: copy },
    spaceMembers,
  };
}

function outfitOf(state: WorldStoreState, target: AvatarTarget): OutfitConfig {
  return target === 'me' ? state.localPlayer.outfit : state.partner.outfit;
}

function emptyMoodBoost(date: string): CharacterMoodBoost {
  return {
    date,
    moodBoost: 0,
    kissesReceivedToday: 0,
    kissesGivenToday: 0,
    lastBoostedAt: null,
    badge: null,
  };
}

function moodBadgeFor(moodBoost: number): MoodBoostBadge | null {
  if (moodBoost >= 2) return 'Loved';
  if (moodBoost === 1) return 'Happy +1';
  return null;
}

function createInitialState(): WorldStoreState {
  const today = localDateInTimeZone(deviceTimeZone());
  return {
    spaceId: null,
    worldId: null,
    userId: null,
    partnerUserId: null,
    spaceRole: null,
    partnerNickname: DEFAULT_PARTNER_NICKNAME,
    worlds: [],
    wardrobes: {},
    spaceMembers: [],
    outfitRevs: {},
    connectionStatus: 'offline-demo',
    currentHubId: 'university-atrium',
    hubs: DEFAULT_HUBS.map((hub) => ({ ...hub })),
    localPlayer: {
      id: 'local-player',
      displayName: 'Player 1',
      ...ATRIUM_SPAWNS[0],
      dir: 'se',
      action: 'idle',
      activity: 'idle',
      outfit: { ...DEFAULT_OUTFIT },
    },
    partner: {
      online: false,
      id: 'partner',
      displayName: 'Partner',
      worldId: 'university-atrium',
      ...ATRIUM_SPAWNS[1],
      dir: 'sw',
      action: 'idle',
      activity: 'idle',
      outfit: { ...DEFAULT_OUTFIT },
      lastSeenAt: null,
    },
    bubbles: [],
    activeSheet: 'none',
    emoteWheelOpen: false,
    moodBoosts: {
      self: emptyMoodBoost(today),
      partner: emptyMoodBoost(today),
    },
    moodToast: null,
  };
}

export const useWorldStore = create<WorldStore>()((set) => ({
  ...createInitialState(),

  setLocalPosition: (pos) =>
    set((state) => ({
      localPlayer: {
        ...state.localPlayer,
        ...pos,
      },
    })),

  hydrateSession: ({
    spawnIndex,
    localRole,
    localOutfit,
    partnerOutfit,
    partnerLastSeenAt,
    spaceMembers,
    outfitRevs,
    ...session
  }) => {
    clearBubbleExpiryTimer();
    set(() => {
      // Start clean so that nothing of a previous player survives.
      const initial = createInitialState();
      const hydratedMembers = (spaceMembers ?? []).map((member) => ({
        ...member,
        outfit: { ...member.outfit },
        lastSeenAt: parseLastSeenTimestamp(member.lastSeenAt),
      }));
      const resolvedPartnerLastSeen = session.partnerUserId
        ? parseLastSeenTimestamp(
            partnerLastSeenAt ??
              hydratedMembers.find((member) => member.userId === session.partnerUserId)?.lastSeenAt,
          )
        : null;
      return {
        ...initial,
        ...session,
        spaceRole: localRole ?? null,
        spaceMembers: hydratedMembers,
        outfitRevs: { ...(outfitRevs ?? {}) },
        partnerNickname: normalizePartnerNickname(session.partnerNickname),
        localPlayer: {
          ...initial.localPlayer,
          ...ATRIUM_SPAWNS[spawnIndex],
          id: session.userId,
          outfit: { ...localOutfit },
        },
        partner: {
          ...initial.partner,
          ...ATRIUM_SPAWNS[spawnIndex === 0 ? 1 : 0],
          id: session.partnerUserId ?? initial.partner.id,
          worldId: session.worldId,
          outfit: { ...partnerOutfit },
          lastSeenAt: resolvedPartnerLastSeen,
        },
      };
    });
  },

  linkPartner: ({
    partnerUserId,
    partnerLastSeenAt,
    partnerOutfit,
    wardrobes,
    spaceMembers,
    outfitRevs,
  }) =>
    set((state) => {
      const incomingPartnerLastSeen = parseLastSeenTimestamp(
        partnerLastSeenAt ??
          spaceMembers?.find((member) => member.userId === partnerUserId)?.lastSeenAt,
      );
      const nextPartnerLastSeen =
        partnerUserId !== state.partnerUserId
          ? incomingPartnerLastSeen
          : incomingPartnerLastSeen !== null
            ? Math.max(state.partner.lastSeenAt ?? 0, incomingPartnerLastSeen)
            : state.partner.lastSeenAt;
      return {
        partnerUserId,
        wardrobes,
        spaceMembers: spaceMembers
          ? spaceMembers.map((member) => {
              const prev = state.spaceMembers.find((item) => item.userId === member.userId);
              const incoming = parseLastSeenTimestamp(member.lastSeenAt);
              const mergedLastSeen =
                incoming !== null
                  ? Math.max(prev?.lastSeenAt ?? 0, incoming)
                  : (prev?.lastSeenAt ?? null);
              return {
                ...member,
                outfit: { ...member.outfit },
                lastSeenAt: mergedLastSeen,
              };
            })
          : state.spaceMembers,
        outfitRevs: outfitRevs ? { ...state.outfitRevs, ...outfitRevs } : state.outfitRevs,
        partner: {
          ...state.partner,
          id: partnerUserId ?? state.partner.id,
          outfit: { ...partnerOutfit },
          lastSeenAt: nextPartnerLastSeen,
        },
      };
    }),

  selectPartner: (userId) =>
    set((state) => {
      const target = state.spaceMembers.find((member) => member.userId === userId);
      if (!target || state.partnerUserId === userId) return state;
      return {
        partnerUserId: target.userId,
        partner: {
          ...state.partner,
          id: target.userId,
          online: target.online,
          outfit: { ...target.outfit },
          lastSeenAt: parseLastSeenTimestamp(target.lastSeenAt),
        },
      };
    }),

  setOnlineMembers: (onlineUserIds) =>
    set((state) => {
      if (state.spaceMembers.length === 0) return state;
      const onlineSet = new Set(onlineUserIds);
      const now = Date.now();
      let changed = false;
      const next = state.spaceMembers.map((member) => {
        const online = onlineSet.has(member.userId);
        if (online === member.online) return member;
        changed = true;
        return {
          ...member,
          online,
          // When a member transitions from online -> offline, stamp the leave time immediately.
          lastSeenAt: !online && member.online ? now : member.lastSeenAt,
        };
      });
      return changed ? { spaceMembers: next } : state;
    }),

  syncMembersLastSeen: (lastSeenByUserId) =>
    set((state) => {
      let membersChanged = false;
      const nextSpaceMembers = state.spaceMembers.map((member) => {
        if (!Object.hasOwn(lastSeenByUserId, member.userId)) return member;
        const incoming = parseLastSeenTimestamp(lastSeenByUserId[member.userId]);
        if (incoming === null) return member;
        const current = parseLastSeenTimestamp(member.lastSeenAt);
        if (current !== null && incoming <= current) return member;
        membersChanged = true;
        return { ...member, lastSeenAt: incoming };
      });

      let nextPartner = state.partner;
      if (state.partnerUserId && Object.hasOwn(lastSeenByUserId, state.partnerUserId)) {
        const incoming = parseLastSeenTimestamp(lastSeenByUserId[state.partnerUserId]);
        const current = parseLastSeenTimestamp(state.partner.lastSeenAt);
        if (incoming !== null && (current === null || incoming > current)) {
          nextPartner = { ...state.partner, lastSeenAt: incoming };
        }
      }

      if (!membersChanged && nextPartner === state.partner) return state;
      return {
        ...(membersChanged ? { spaceMembers: nextSpaceMembers } : {}),
        ...(nextPartner !== state.partner ? { partner: nextPartner } : {}),
      };
    }),

  applyMemberOutfit: (userId, outfit, equipped, rev) =>
    set((state) => {
      const copy = { ...outfit };
      const nextWardrobes = {
        ...state.wardrobes,
        [userId]: equipped ?? mergeEquipped(state.wardrobes[userId], copy),
      };
      const nextRev =
        typeof rev === 'number' && Number.isFinite(rev)
          ? Math.max(state.outfitRevs[userId] ?? 0, rev)
          : state.outfitRevs[userId];
      const nextOutfitRevs =
        nextRev !== undefined
          ? { ...state.outfitRevs, [userId]: nextRev }
          : state.outfitRevs;

      const isLocal = userId === state.userId || userId === state.localPlayer.id;
      const isPartner =
        userId === state.partnerUserId ||
        (state.partnerUserId === null && userId === state.partner.id);

      const nextSpaceMembers = state.spaceMembers.some((member) => member.userId === userId)
        ? state.spaceMembers.map((member) =>
            member.userId === userId
              ? {
                  ...member,
                  outfit: { ...copy },
                  outfitRev: nextRev ?? member.outfitRev,
                }
              : member,
          )
        : state.spaceMembers;

      return {
        wardrobes: nextWardrobes,
        outfitRevs: nextOutfitRevs,
        spaceMembers: nextSpaceMembers,
        ...(isLocal ? { localPlayer: { ...state.localPlayer, outfit: copy } } : {}),
        ...(isPartner ? { partner: { ...state.partner, outfit: copy } } : {}),
      };
    }),

  setPartnerNickname: (name) => set({ partnerNickname: normalizePartnerNickname(name) }),

  setLocalOutfit: (outfit) => set((state) => withOutfit(state, 'me', outfit)),

  setPartnerOutfit: (outfit) => set((state) => withOutfit(state, 'partner', outfit)),

  setWardrobeEquipped: (userId, equipped) =>
    set((state) => ({
      wardrobes: { ...state.wardrobes, [userId]: equipped },
    })),

  updateOutfitPart: (part, value, target = 'me') =>
    set((state) => withOutfit(state, target, { ...outfitOf(state, target), [part]: value })),

  applyOutfitPreset: (presetId, target = 'me') => {
    const preset = WARDROBE_CATALOG.sets.find((item) => item.id === presetId);
    if (!preset) return;
    const hasFullExtras = Object.hasOwn(SET_PRESET_EXTRAS, presetId);
    set((state) => {
      const existing = outfitOf(state, target);
      const baseNext: OutfitConfig = hasFullExtras
        ? { ...preset.outfit }
        : {
            ...existing,
            top: preset.outfit.top,
            bottom: preset.outfit.bottom,
            accessory: preset.outfit.accessory,
          };
      const next: OutfitConfig = existing.presentation
        ? { ...baseNext, presentation: existing.presentation }
        : baseNext;
      return withOutfit(state, target, next);
    });
  },

  setLocalActivity: (activity) =>
    set((state) => ({
      localPlayer: {
        ...state.localPlayer,
        activity,
      },
    })),

  setPartnerPresence: (presence) =>
    set((state) => {
      if (presence === null) {
        // Only stamp the departure moment when transitioning online -> offline;
        // an initial offline sync must preserve the persisted DB timestamp (or null).
        const leftAt = state.partner.online ? Date.now() : state.partner.lastSeenAt;
        const nextSpaceMembers =
          state.partner.online && state.partnerUserId
            ? state.spaceMembers.map((member) =>
                member.userId === state.partnerUserId
                  ? { ...member, online: false, lastSeenAt: leftAt }
                  : member,
              )
            : state.spaceMembers;
        return {
          partner: {
            ...state.partner,
            online: false,
            lastSeenAt: leftAt,
          },
          ...(nextSpaceMembers !== state.spaceMembers ? { spaceMembers: nextSpaceMembers } : {}),
        };
      }

      const now = Date.now();
      return {
        partner: {
          ...state.partner,
          ...presence,
          outfit: presence.outfit ? { ...presence.outfit } : state.partner.outfit,
          lastSeenAt: presence.online ? (presence.lastSeenAt ?? now) : state.partner.lastSeenAt,
        },
      };
    }),

  setPartnerPose: (pose) =>
    set((state) => ({
      partner: {
        ...state.partner,
        x: pose.x,
        y: pose.y,
        z: pose.z,
        dir: pose.dir,
        action: pose.action,
        lastSeenAt: Date.now(),
      },
    })),

  pushChatBubble: (input) => {
    const trimmed = input.text.trim();
    if (trimmed.length === 0) return null;

    const createdAt = input.createdAt ?? Date.now();
    const ttlMs = input.ttlMs ?? BUBBLE_TTL_MS;
    const text = trimmed.slice(0, CHAT_MAX_LENGTH);
    const id = input.id ?? nextBubbleId('chat', createdAt);

    const bubble: SpeechBubble = {
      id,
      playerId: input.playerId,
      kind: 'chat',
      text,
      createdAt,
      expiresAt: createdAt + ttlMs,
    };

    let duplicate = false;
    let nextBubbles: SpeechBubble[] = [];

    set((state) => {
      const liveBubbles = state.bubbles.filter((item) => item.expiresAt > createdAt);
      if (liveBubbles.some((item) => item.id === id)) {
        duplicate = true;
        nextBubbles = liveBubbles;
        if (liveBubbles.length === state.bubbles.length) return state;
        return { bubbles: liveBubbles };
      }
      nextBubbles = [...liveBubbles, bubble];
      return {
        bubbles: nextBubbles,
      };
    });

    scheduleBubblePrune(nextBubbles, createdAt);
    return duplicate ? null : bubble;
  },

  pushEmoteBubble: (input) => {
    const createdAt = input.createdAt ?? Date.now();
    const ttlMs = input.ttlMs ?? BUBBLE_TTL_MS;
    const id = input.id ?? nextBubbleId('emote', createdAt);

    const bubble: SpeechBubble = {
      id,
      playerId: input.playerId,
      kind: 'emote',
      emote: input.emote,
      createdAt,
      expiresAt: createdAt + ttlMs,
    };

    let nextBubbles: SpeechBubble[] = [];
    set((state) => {
      const liveBubbles = state.bubbles.filter((item) => item.expiresAt > createdAt);
      nextBubbles = [...liveBubbles, bubble];
      return {
        bubbles: nextBubbles,
      };
    });

    scheduleBubblePrune(nextBubbles, createdAt);
    return bubble;
  },

  pruneExpiredBubbles: (now = Date.now()) => {
    let remaining: SpeechBubble[] = [];
    set((state) => {
      const liveBubbles = state.bubbles.filter((bubble) => bubble.expiresAt > now);
      remaining = liveBubbles;
      if (liveBubbles.length === state.bubbles.length) {
        return state;
      }
      return { bubbles: liveBubbles };
    });
    scheduleBubblePrune(remaining, now);
  },

  clearBubbles: () => {
    clearBubbleExpiryTimer();
    set((state) => (state.bubbles.length === 0 ? state : { bubbles: [] }));
  },

  setActiveSheet: (sheet) =>
    set((state) => ({
      activeSheet: sheet,
      emoteWheelOpen: sheet !== 'none' ? false : state.emoteWheelOpen,
    })),

  toggleSheet: (sheet) =>
    set((state) => {
      const next: ActiveSheet = state.activeSheet === sheet ? 'none' : sheet;
      return {
        activeSheet: next,
        emoteWheelOpen: next !== 'none' ? false : state.emoteWheelOpen,
      };
    }),

  setEmoteWheelOpen: (open) =>
    set((state) => ({
      emoteWheelOpen: open,
      // The emote picker lives inside the open chat bar, so opening it keeps chat.
      // Any other sheet still yields, as before.
      activeSheet:
        open && state.activeSheet !== 'chat' ? 'none' : state.activeSheet,
    })),

  setCurrentHub: (hubId) =>
    set((state) => {
      const target = state.hubs.find((hub) => hub.id === hubId);
      if (!target || target.href !== undefined || state.currentHubId === hubId) return state;
      clearBubbleExpiryTimer();
      return { currentHubId: hubId, bubbles: [] };
    }),

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  recordKissMoodBoost: (input) => {
    const nowMs = input.nowMs ?? Date.now();
    const today = input.today ?? localDateInTimeZone(deviceTimeZone(), new Date(nowMs));
    const recipientKey = input.recipient;
    const giverKey = recipientKey === 'self' ? 'partner' : 'self';

    let result!: RecordKissMoodBoostResult;

    set((state) => {
      const prevRecipient =
        state.moodBoosts[recipientKey].date === today
          ? state.moodBoosts[recipientKey]
          : emptyMoodBoost(today);
      const prevGiver =
        state.moodBoosts[giverKey].date === today
          ? state.moodBoosts[giverKey]
          : emptyMoodBoost(today);

      const lastBoostAt = Math.max(
        prevRecipient.lastBoostedAt ?? -Infinity,
        prevGiver.lastBoostedAt ?? -Infinity,
      );
      const rateLimited =
        Number.isFinite(lastBoostAt) && nowMs - lastBoostAt < MOOD_BOOST_COOLDOWN_MS;

      const nextRecipientMood = rateLimited
        ? prevRecipient.moodBoost
        : Math.min(MAX_DAILY_MOOD_BOOST, prevRecipient.moodBoost + 1);
      const nextGiverMood = rateLimited
        ? prevGiver.moodBoost
        : Math.min(MAX_DAILY_MOOD_BOOST, prevGiver.moodBoost + 1);

      const boosted =
        !rateLimited &&
        (nextRecipientMood > prevRecipient.moodBoost || nextGiverMood > prevGiver.moodBoost);

      const recipientBoost: CharacterMoodBoost = {
        date: today,
        moodBoost: nextRecipientMood,
        kissesReceivedToday: prevRecipient.kissesReceivedToday + 1,
        kissesGivenToday: prevRecipient.kissesGivenToday,
        lastBoostedAt: rateLimited ? prevRecipient.lastBoostedAt : nowMs,
        badge: moodBadgeFor(nextRecipientMood),
      };

      const giverBoost: CharacterMoodBoost = {
        date: today,
        moodBoost: nextGiverMood,
        kissesReceivedToday: prevGiver.kissesReceivedToday,
        kissesGivenToday: prevGiver.kissesGivenToday + 1,
        lastBoostedAt: rateLimited ? prevGiver.lastBoostedAt : nowMs,
        badge: moodBadgeFor(nextGiverMood),
      };

      result = { boosted, rateLimited, recipientBoost, giverBoost };

      const nextToast: MoodToast | null = rateLimited
        ? state.moodToast
        : {
            id: nextBubbleId('mood', nowMs),
            title: boosted ? '+Mood' : 'Mood boosted',
            subtitle:
              recipientBoost.badge === 'Loved'
                ? 'Loved · Mood boosted'
                : 'Happy +1 · Mood boosted',
            createdAt: nowMs,
          };

      return {
        moodBoosts: {
          ...state.moodBoosts,
          [recipientKey]: recipientBoost,
          [giverKey]: giverBoost,
        },
        moodToast: nextToast,
      };
    });

    return result;
  },

  dismissMoodToast: () => set((state) => (state.moodToast ? { moodToast: null } : state)),

  resetStore: () => {
    clearBubbleExpiryTimer();
    set(createInitialState());
  },
}));
