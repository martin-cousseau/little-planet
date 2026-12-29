import { afterEach, describe, expect, it } from 'vitest';
import { pickPlayerAtScreenPoint } from '@/features/inspector';
import { deckId, loadSunlitHub } from '../sunlitHubLevel';
import { worldToScreen, type WorldPoint } from '../isoMath';
import { UNDER_DECK_ALPHA } from '../mezzanineFade';
import { findPath } from '../pathfinding';
import type { IsoRenderer } from '../renderer';
import type { WalkTile } from '../types';
import { GROUND, LOFT, LOUNGE, openHub, playerAt } from './hubView';

const { grid, layout } = loadSunlitHub();
const BELOW = { x: 12.5, y: 13.5, z: GROUND };
const ABOVE = { ...BELOW, z: LOFT };

const centerOf = ({ x, y, elevation }: WalkTile): WorldPoint => ({ x: x + 0.5, y: y + 0.5, z: elevation });
/** The open floor below the loft. */
const lower = grid.under!.flat().filter((tile): tile is WalkTile => tile?.walkable === true);
const loft = grid.tiles.flat().filter(({ x, y }) => grid.under![y]![x] !== undefined);

let renderer: IsoRenderer;
afterEach(() => renderer.destroy());
const open = async (...players: Parameters<typeof openHub>[0]) => {
  ({ renderer } = await openHub(players));
};
const screenOf = (point: WorldPoint) => worldToScreen(point, renderer.camera);

describe('picking a tile where one floor lies above another', () => {
  it('finds the higher floor as before, unless it is asked to look through it', async () => {
    await open(playerAt(ABOVE));
    expect(loft).toHaveLength(240);
    for (const tile of loft) {
      expect(renderer.pickTile(screenOf(centerOf(tile)))).toMatchObject({ x: tile.x, y: tile.y, z: LOFT });
    }
  });

  it('finds the floor below, and the loft only where there is nothing behind it', async () => {
    await open(playerAt(ABOVE));
    expect(lower).toHaveLength(233);
    const hidden = lower.map((tile) => {
      const hit = renderer.pickTile(screenOf(centerOf(tile)), { throughDeck: true })!;
      return { tile, hit };
    }).filter(({ tile, hit }) => hit.x !== tile.x || hit.y !== tile.y || hit.z !== tile.elevation);
    // The stairs and the lounge are not looked through. They hide what is behind them.
    const behindStairs = hidden.filter(({ hit }) => grid.tiles[hit.y]![hit.x]!.stairSlope);
    const behindLounge = hidden.filter(({ hit }) => hit.z === LOUNGE);
    expect(behindStairs).toHaveLength(23);
    expect(behindLounge).toHaveLength(5);
    expect(hidden).toHaveLength(28);

    const only = loft.filter((tile) => {
      const hit = renderer.pickTile(screenOf(centerOf(tile)), { throughDeck: true })!;
      return hit.z === LOFT;
    });
    // In front of the back walls, where the ground ends before the loft does.
    expect(only).toHaveLength(130);
    for (const { x, y } of only) expect(Math.min(x, y)).toBeLessThan(6);
  });

  it('changes nothing away from the loft', async () => {
    await open(playerAt(BELOW));
    for (const tile of grid.tiles.flat()) {
      if (tile.x < 20 || tile.y < 20) continue;
      const point = screenOf(centerOf(tile));
      expect(renderer.pickTile(point, { throughDeck: true })).toEqual(renderer.pickTile(point));
    }
  });
});

describe('a tap', () => {
  it('on the floor below the loft stays down there with the player, unless it is on the stairs', async () => {
    await open(playerAt(BELOW));
    expect(renderer.deckAlpha).toBeCloseTo(UNDER_DECK_ALPHA, 6);
    expect(renderer.deckSeeThrough).toBe(true);
    for (const tile of lower) {
      const goal = renderer.pickTile(screenOf(centerOf(tile)), { throughDeck: renderer.deckSeeThrough })!;
      expect(goal.z).toBeLessThan(LOFT);
      if (grid.tiles[goal.y]![goal.x]!.stairSlope) continue;
      const path = findPath(grid, BELOW, goal, { allowNearestReachable: true });
      for (const { z } of path) expect(z).toBeLessThan(1);
      // Nothing is out of reach. Only the player's own tile needs no path.
      expect(path.length > 0 || (goal.x === 12 && goal.y === 13), `${goal.x},${goal.y}`).toBe(true);
    }
  });

  it('still means the loft for whoever is up there, or next to it', async () => {
    for (const spot of [ABOVE, { x: 20.5, y: 26.5, z: GROUND }]) {
      if (renderer) renderer.destroy();
      await open(playerAt(spot));
      expect(renderer.deckSeeThrough).toBe(false);
      const goal = renderer.pickTile(screenOf(ABOVE), { throughDeck: renderer.deckSeeThrough })!;
      expect(goal).toMatchObject({ x: 12, y: 13, z: LOFT });
    }
  });

  it('goes past a partner on a loft that has faded, and not past one on a solid loft', async () => {
    const partner = playerAt({ x: 13.5, y: 9.5, z: LOFT }, false);
    const hit = () => {
      const { x, y } = screenOf(partner.position);
      const players = [partner].filter((player) => !renderer.isLookedThrough(player));
      return pickPlayerAtScreenPoint({ x, y: y - 20 * renderer.camera.zoom }, players, renderer.camera);
    };
    await open(playerAt(BELOW), partner);
    expect(hit()).toBeNull();
    // Next to the player, on the same floor, they do take it.
    expect(renderer.isLookedThrough(playerAt({ x: 10.5, y: 13.5, z: GROUND }, false))).toBe(false);
    renderer.destroy();
    await open(playerAt({ x: 20.5, y: 26.5, z: GROUND }), partner);
    expect(hit()).toBe('partner');
  });
});

it('says how the loft is shown, also when only build mode looks through it', async () => {
  const slab = layout.slabs.find(({ id }) => id === deckId('mezzanine'))!;
  ({ renderer } = await openHub([playerAt(ABOVE)], { faded: new Set([slab.id]) }));
  expect(renderer.deckAlpha).toBeLessThan(0.5);
  // Walking still goes by where the player is.
  expect(renderer.deckSeeThrough).toBe(false);
});
