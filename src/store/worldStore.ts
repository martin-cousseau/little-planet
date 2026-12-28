/**
 * Little Planet v2 — World, Multiplayer, Speech Bubble & Wardrobe Zustand Store
 */

import { create } from 'zustand';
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

export type ActiveSheet = 'none' | 'wardrobe' | 'chat' | 'hub-switcher';

export const BUBBLE_TTL_MS = EPHEMERAL_TTL_MS;
export const CHAT_HISTORY_LIMIT = 50;

export interface HubSummary {
  id: string;
  name: string;
  icon: string;
  subtitle: string;
  available?: boolean;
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

export interface ChatHistoryEntry {
  id: string;
  playerId: string;
  displayName: string;
  text: string;
  createdAt: number;
}

export interface WardrobeSwatchItem {
  id: string;
  label: string;
  hex: string;
  accentHex?: string;
}

export interface WardrobeOutfitPreset {
  id: string;
  label: string;
  description: string;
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
    name: 'University Atrium',
    icon: '☕',
    subtitle: 'Cozy study & espresso hub',
    available: true,
  },
  {
    id: 'our-loft',
    name: 'Our Loft',
    icon: '🪴',
    subtitle: 'Customizable home hub (coming soon)',
    available: false,
  },
];

export const DEFAULT_OUTFIT: OutfitConfig = {
  skinTone: 'warm-ivory',
  hairStyle: 'soft-bob',
  hairColor: 'espresso',
  top: 'sage-knit',
  bottom: 'charcoal-trousers',
  accessory: 'round-glasses',
};

export const DEFAULT_PARTNER_OUTFIT: OutfitConfig = {
  skinTone: 'warm-honey',
  hairStyle: 'messy-crop',
  hairColor: 'chestnut',
  top: 'cream-cardigan',
  bottom: 'indigo-jeans',
  accessory: 'coffee-cup',
};

export const WARDROBE_CATALOG = {
  skinTones: [
    { id: 'porcelain', label: 'Porcelain', hex: '#F6DFCE' },
    { id: 'warm-ivory', label: 'Warm Ivory', hex: '#EFC9AC' },
    { id: 'warm-honey', label: 'Warm Honey', hex: '#D8A377' },
    { id: 'golden-tan', label: 'Golden Tan', hex: '#BD8358' },
    { id: 'rich-caramel', label: 'Caramel', hex: '#945E3E' },
    { id: 'deep-espresso', label: 'Deep Umber', hex: '#633B28' },
  ] satisfies WardrobeSwatchItem[],

  hairStyles: [
    { id: 'soft-bob', label: 'Soft Bob', hex: '#4B322A' },
    { id: 'wavy-long', label: 'Wavy Long', hex: '#5A3D31' },
    { id: 'messy-crop', label: 'Messy Crop', hex: '#3B2822' },
    { id: 'high-bun', label: 'High Bun', hex: '#52382E' },
    { id: 'curly-puff', label: 'Curly Cloud', hex: '#442E27' },
    { id: 'side-part', label: 'Side Part', hex: '#604237' },
  ] satisfies WardrobeSwatchItem[],

  hairColors: [
    { id: 'espresso', label: 'Espresso', hex: '#38251F' },
    { id: 'chestnut', label: 'Chestnut', hex: '#6B422D' },
    { id: 'honey-blonde', label: 'Honey', hex: '#C79B59' },
    { id: 'auburn', label: 'Auburn', hex: '#9A4834' },
    { id: 'midnight', label: 'Midnight', hex: '#262936' },
    { id: 'ash-sage', label: 'Ash Sage', hex: '#71857D' },
  ] satisfies WardrobeSwatchItem[],

  tops: [
    { id: 'sage-knit', label: 'Sage Knit', hex: '#5B9E8D', accentHex: '#467D6F' },
    { id: 'cream-cardigan', label: 'Cream Cardigan', hex: '#EAE0D0', accentHex: '#CBBCA8' },
    { id: 'terracotta-hoodie', label: 'Terracotta Hoodie', hex: '#C46D53', accentHex: '#9C513B' },
    { id: 'espresso-tee', label: 'Espresso Tee', hex: '#44322C', accentHex: '#2F221E' },
    { id: 'denim-overshirt', label: 'Denim Overshirt', hex: '#537391', accentHex: '#3D5770' },
    { id: 'oat-turtleneck', label: 'Oat Turtleneck', hex: '#D89B62', accentHex: '#B67B46' },
  ] satisfies WardrobeSwatchItem[],

  bottoms: [
    { id: 'charcoal-trousers', label: 'Charcoal Trousers', hex: '#3B3635', accentHex: '#2A2524' },
    { id: 'indigo-jeans', label: 'Indigo Jeans', hex: '#41597A', accentHex: '#2F435E' },
    { id: 'camel-chinos', label: 'Camel Chinos', hex: '#B48D63', accentHex: '#8E6D49' },
    { id: 'pleated-skirt', label: 'Pleated Skirt', hex: '#6E4C52', accentHex: '#52363B' },
    { id: 'olive-joggers', label: 'Olive Joggers', hex: '#5B6B52', accentHex: '#45523E' },
  ] satisfies WardrobeSwatchItem[],

  accessories: [
    { id: 'none', label: 'None', hex: '#D8CEC2' },
    { id: 'round-glasses', label: 'Round Glasses', hex: '#D89B62' },
    { id: 'headset', label: 'Studio Cans', hex: '#4A4340' },
    { id: 'beret', label: 'Wool Beret', hex: '#8E4A49' },
    { id: 'coffee-cup', label: 'Espresso Cup', hex: '#EAE0D0', accentHex: '#6F4E37' },
    { id: 'scarf', label: 'Knit Scarf', hex: '#5B9E8D', accentHex: '#D89B62' },
  ] satisfies WardrobeSwatchItem[],

  sets: [
    {
      id: 'atrium-study',
      label: 'Atrium Study',
      description: 'Sage knit, charcoal trousers & round glasses',
      swatches: ['#5B9E8D', '#3B3635', '#D89B62'],
      outfit: {
        skinTone: 'warm-ivory',
        hairStyle: 'soft-bob',
        hairColor: 'espresso',
        top: 'sage-knit',
        bottom: 'charcoal-trousers',
        accessory: 'round-glasses',
      },
    },
    {
      id: 'espresso-barista',
      label: 'Espresso Barista',
      description: 'Cream cardigan, indigo jeans & takeaway cup',
      swatches: ['#EAE0D0', '#41597A', '#6F4E37'],
      outfit: {
        skinTone: 'warm-honey',
        hairStyle: 'messy-crop',
        hairColor: 'chestnut',
        top: 'cream-cardigan',
        bottom: 'indigo-jeans',
        accessory: 'coffee-cup',
      },
    },
    {
      id: 'cozy-rainy-day',
      label: 'Cozy Rainy Day',
      description: 'Terracotta hoodie, olive joggers & studio cans',
      swatches: ['#C46D53', '#5B6B52', '#4A4340'],
      outfit: {
        skinTone: 'golden-tan',
        hairStyle: 'high-bun',
        hairColor: 'midnight',
        top: 'terracotta-hoodie',
        bottom: 'olive-joggers',
        accessory: 'headset',
      },
    },
    {
      id: 'gallery-stroll',
      label: 'Gallery Stroll',
      description: 'Oat turtleneck, pleated skirt & wool beret',
      swatches: ['#D89B62', '#6E4C52', '#8E4A49'],
      outfit: {
        skinTone: 'porcelain',
        hairStyle: 'wavy-long',
        hairColor: 'auburn',
        top: 'oat-turtleneck',
        bottom: 'pleated-skirt',
        accessory: 'beret',
      },
    },
  ] satisfies WardrobeOutfitPreset[],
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

export interface WorldStoreState {
  connectionStatus: ConnectionStatus;
  currentHubId: string;
  hubs: HubSummary[];
  localPlayer: LocalPlayerState;
  partner: PartnerState;
  bubbles: SpeechBubble[];
  chatHistory: ChatHistoryEntry[];
  activeSheet: ActiveSheet;
  emoteWheelOpen: boolean;
}

export interface WorldStoreActions {
  setLocalPosition: (
    pos: Partial<Pick<LocalPlayerState, 'x' | 'y' | 'z' | 'dir' | 'action'>>,
  ) => void;
  setLocalOutfit: (outfit: OutfitConfig) => void;
  updateOutfitPart: <K extends keyof OutfitConfig>(part: K, value: OutfitConfig[K]) => void;
  applyOutfitPreset: (presetId: string) => void;
  setLocalActivity: (activity: PlayerActivity) => void;
  setPartnerPresence: (presence: PartnerPresenceUpdate) => void;
  setPartnerPose: (pose: InterpolatedPose) => void;
  pushChatBubble: (input: PushChatBubbleInput) => SpeechBubble | null;
  pushEmoteBubble: (input: PushEmoteBubbleInput) => SpeechBubble;
  pruneExpiredBubbles: (now?: number) => void;
  setActiveSheet: (sheet: ActiveSheet) => void;
  toggleSheet: (sheet: Exclude<ActiveSheet, 'none'>) => void;
  setEmoteWheelOpen: (open: boolean) => void;
  setCurrentHub: (hubId: string) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  resetStore: () => void;
}

export type WorldStore = WorldStoreState & WorldStoreActions;

let bubbleSeq = 0;

function nextBubbleId(prefix: string, timestamp: number): string {
  bubbleSeq += 1;
  return `${prefix}-${timestamp}-${bubbleSeq}`;
}

function createInitialState(): WorldStoreState {
  return {
    connectionStatus: 'offline-demo',
    currentHubId: 'university-atrium',
    hubs: DEFAULT_HUBS.map((hub) => ({ ...hub })),
    localPlayer: {
      id: 'local-player',
      displayName: 'Player 1',
      x: 5,
      y: 5,
      z: 0,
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
      x: 7,
      y: 5,
      z: 0,
      dir: 'sw',
      action: 'idle',
      activity: 'idle',
      outfit: { ...DEFAULT_PARTNER_OUTFIT },
      lastSeenAt: null,
    },
    bubbles: [],
    chatHistory: [],
    activeSheet: 'none',
    emoteWheelOpen: false,
  };
}

export const useWorldStore = create<WorldStore>()((set, get) => ({
  ...createInitialState(),

  setLocalPosition: (pos) =>
    set((state) => ({
      localPlayer: {
        ...state.localPlayer,
        ...pos,
      },
    })),

  setLocalOutfit: (outfit) =>
    set((state) => ({
      localPlayer: {
        ...state.localPlayer,
        outfit: { ...outfit },
      },
    })),

  updateOutfitPart: (part, value) =>
    set((state) => ({
      localPlayer: {
        ...state.localPlayer,
        outfit: {
          ...state.localPlayer.outfit,
          [part]: value,
        },
      },
    })),

  applyOutfitPreset: (presetId) => {
    const preset = WARDROBE_CATALOG.sets.find((item) => item.id === presetId);
    if (!preset) return;
    set((state) => ({
      localPlayer: {
        ...state.localPlayer,
        outfit: { ...preset.outfit },
      },
    }));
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
        return {
          partner: {
            ...state.partner,
            online: false,
          },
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

    const current = get();
    const resolvedName =
      input.displayName ??
      (input.playerId === current.localPlayer.id
        ? current.localPlayer.displayName
        : current.partner.displayName);

    const historyEntry: ChatHistoryEntry = {
      id,
      playerId: input.playerId,
      displayName: resolvedName,
      text,
      createdAt,
    };

    set((state) => {
      const liveBubbles = state.bubbles.filter((item) => item.expiresAt > createdAt);
      const nextHistory = [...state.chatHistory, historyEntry].slice(-CHAT_HISTORY_LIMIT);
      return {
        bubbles: [...liveBubbles, bubble],
        chatHistory: nextHistory,
      };
    });

    return bubble;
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

    set((state) => {
      const liveBubbles = state.bubbles.filter((item) => item.expiresAt > createdAt);
      return {
        bubbles: [...liveBubbles, bubble],
      };
    });

    return bubble;
  },

  pruneExpiredBubbles: (now = Date.now()) =>
    set((state) => {
      const liveBubbles = state.bubbles.filter((bubble) => bubble.expiresAt > now);
      if (liveBubbles.length === state.bubbles.length) {
        return state;
      }
      return { bubbles: liveBubbles };
    }),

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
      activeSheet: open ? 'none' : state.activeSheet,
    })),

  setCurrentHub: (hubId) =>
    set((state) => {
      const exists = state.hubs.some((hub) => hub.id === hubId);
      if (!exists) return state;
      return { currentHubId: hubId };
    }),

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  resetStore: () => set(createInitialState()),
}));
