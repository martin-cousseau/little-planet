import type { ColorToken } from '@/lib/supabase/client';

/**
 * Curated 7-token cozy palette tuned for WCAG AA contrast on both warm cream
 * surfaces (`#FAF6F0`) and dark espresso glass (`rgba(36, 25, 19, 0.86)`).
 */
export const COLOR_TOKENS = [
  'amber',
  'sage',
  'sky',
  'rose',
  'lavender',
  'terracotta',
  'slate',
] as const satisfies readonly ColorToken[];

export interface ColorTokenSpec {
  readonly token: ColorToken;
  readonly name: string;
  readonly accent: string;
  readonly softBg: string;
  readonly lightText: string;
  readonly darkText: string;
}

export const COLOR_PALETTE: Readonly<Record<ColorToken, ColorTokenSpec>> = {
  amber: {
    token: 'amber',
    name: 'Sunlit Honey',
    accent: '#D98A2B',
    softBg: 'rgba(217, 138, 43, 0.16)',
    lightText: '#8C5311',
    darkText: '#F6C784',
  },
  sage: {
    token: 'sage',
    name: 'Matcha Leaf',
    accent: '#5B8C6A',
    softBg: 'rgba(91, 140, 106, 0.16)',
    lightText: '#355940',
    darkText: '#A8D5B5',
  },
  sky: {
    token: 'sky',
    name: 'Morning Mist',
    accent: '#4F86A6',
    softBg: 'rgba(79, 134, 166, 0.16)',
    lightText: '#2B546D',
    darkText: '#A3CFE8',
  },
  rose: {
    token: 'rose',
    name: 'Blush Petal',
    accent: '#C46D85',
    softBg: 'rgba(196, 109, 133, 0.16)',
    lightText: '#7D3B4E',
    darkText: '#F0B1C2',
  },
  lavender: {
    token: 'lavender',
    name: 'Dusk Wisteria',
    accent: '#836FA9',
    softBg: 'rgba(131, 111, 169, 0.16)',
    lightText: '#504070',
    darkText: '#C9BBE8',
  },
  terracotta: {
    token: 'terracotta',
    name: 'Warm Clay',
    accent: '#C86446',
    softBg: 'rgba(200, 100, 70, 0.16)',
    lightText: '#853B24',
    darkText: '#F2A791',
  },
  slate: {
    token: 'slate',
    name: 'Quiet Slate',
    accent: '#64748B',
    softBg: 'rgba(100, 116, 139, 0.16)',
    lightText: '#334155',
    darkText: '#CBD5E1',
  },
};

export const DEFAULT_GOAL_COLOR_TOKEN: ColorToken = 'amber';
export const DEFAULT_GOAL_EMOJI = '🎯';

/** Curated 1-tap quick-emoji strips (zero picker lag; OS emoji input still accepted). */
export const TASK_EMOJI_PALETTE = ['✨', '🛒', '🏠', '💪', '💼', '💌', '🌱', '📞'] as const;
export const GOAL_EMOJI_PALETTE = ['🎯', '✈️', '🏡', '💰', '🏋️', '📚', '❤️', '🎨'] as const;

export function isColorToken(value: unknown): value is ColorToken {
  return typeof value === 'string' && (COLOR_TOKENS as readonly string[]).includes(value);
}

export function resolveColorToken(
  value: unknown,
  fallback: ColorToken = DEFAULT_GOAL_COLOR_TOKEN,
): ColorToken {
  return isColorToken(value) ? value : fallback;
}
