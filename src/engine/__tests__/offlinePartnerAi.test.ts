import { describe, expect, it } from 'vitest';
import { ATRIUM_SPAWNS, createAtriumWorld } from '../atriumWorld';
import { OfflinePartnerAi } from '../offlinePartnerAi';
import { isWalkable } from '../pathfinding';

function seededRng(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('OfflinePartnerAi', () => {
  it('independently wanders walkable tiles, pauses, and sleeps over time', () => {
    const world = createAtriumWorld();
    const spawn = ATRIUM_SPAWNS[1];
    const ai = new OfflinePartnerAi({
      position: { x: spawn.x, y: spawn.y, z: spawn.z },
      facing: 'SW',
      rng: seededRng(1337),
      stations: world.stations,
    });

    const seenModes = new Set<string>();
    const seenActions = new Set<string>();
    let maxDisplacement = 0;

    // Simulate 120 seconds at 10 Hz.
    for (let i = 0; i < 1200; i++) {
      const pose = ai.step(0.1, world.grid);
      seenModes.add(pose.mode);
      seenActions.add(pose.action);
      const dist = Math.hypot(pose.position.x - spawn.x, pose.position.y - spawn.y);
      if (dist > maxDisplacement) maxDisplacement = dist;

      // Partner must always stay on valid walkable tiles.
      expect(isWalkable(world.grid, Math.floor(pose.position.x), Math.floor(pose.position.y))).toBe(true);
    }

    expect(seenModes.has('pause')).toBe(true);
    expect(seenModes.has('wander')).toBe(true);
    expect(seenModes.has('sleep')).toBe(true);
    expect(seenActions.has('idle')).toBe(true);
    expect(seenActions.has('walk')).toBe(true);
    expect(seenActions.has('sleep')).toBe(true);
    expect(maxDisplacement).toBeGreaterThan(2);
  });

  it('hands off seamlessly from live multiplayer pose when partner disconnects', () => {
    const world = createAtriumWorld();
    const ai = new OfflinePartnerAi({
      position: { x: 22.5, y: 21.5, z: 0 },
      facing: 'SW',
      rng: seededRng(7),
      stations: world.stations,
    });

    ai.syncFromOnline({ position: { x: 18.5, y: 24.5, z: 0 }, facing: 'NE' });
    const immediate = ai.pose;
    expect(immediate.position).toEqual({ x: 18.5, y: 24.5, z: 0 });
    expect(immediate.facing).toBe('NE');
    expect(immediate.mode).toBe('pause');
    expect(immediate.action).toBe('idle');

    // After stepping past initial pause, AI resumes autonomous movement from the handoff spot.
    let moved = false;
    for (let i = 0; i < 60; i++) {
      const next = ai.step(0.1, world.grid);
      if (next.position.x !== 18.5 || next.position.y !== 24.5) {
        moved = true;
        break;
      }
    }
    expect(moved).toBe(true);
  });
});
