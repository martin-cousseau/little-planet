import type { DiagonalFacing, PlayerKissVisual, WorldKissEffect } from '@/engine/types';

export type { DiagonalFacing, PlayerKissVisual, WorldKissEffect };

export type KissPhase = 'idle' | 'approaching' | 'kissing' | 'cooldown';

export interface KissInteractionPayload {
  kind: 'kiss';
  id: string;
  fromUserId: string;
  toUserId: string;
  atTileX: number;
  atTileY: number;
  startedAt: number;
  worldId?: string;
}

export type MoodBoostBadge = 'Happy +1' | 'Loved';

export interface CharacterMoodBoost {
  /** Local YYYY-MM-DD calendar date the counters belong to. */
  date: string;
  /** Clamped daily boost counter in [0, MAX_DAILY_MOOD_BOOST]. */
  moodBoost: number;
  kissesReceivedToday: number;
  kissesGivenToday: number;
  /** Unix ms timestamp of the last awarded boost (for rate limiting). */
  lastBoostedAt: number | null;
  badge: MoodBoostBadge | null;
}

export interface MoodToast {
  id: string;
  title: string;
  subtitle?: string;
  createdAt: number;
}
