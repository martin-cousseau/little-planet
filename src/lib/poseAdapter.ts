/** Realtime uses lowercase directions and its own action names. The engine has more poses. */
import type { CharacterAction, Direction8 } from '@/engine/types';
import type { Direction, PlayerAction } from '@/lib/realtime/interpolation';

const ACTIONS: Record<PlayerAction, CharacterAction> = {
  idle: 'idle',
  walk: 'walk',
  sit: 'sit',
  type: 'study',
  sip: 'coffee',
  emote: 'wave',
};
const DIRECTIONS: Record<Direction, Direction8> = {
  n: 'N', ne: 'NE', e: 'E', se: 'SE', s: 'S', sw: 'SW', w: 'W', nw: 'NW',
};

// Both values can arrive from the network, hence the fallbacks.
export function toEngineAction(action: PlayerAction): CharacterAction {
  return ACTIONS[action] ?? 'idle';
}

export function toEngineFacing(dir: Direction): Direction8 {
  return DIRECTIONS[dir] ?? 'S';
}

export function toRealtimeDirection(facing: Direction8): Direction {
  return facing.toLowerCase() as Direction;
}
