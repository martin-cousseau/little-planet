// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GROUND, LOFT, LOUNGE, openHub, playerAt } from '@/engine/__tests__/hubView';
import { screenToWorld, worldToScreen, type CameraState, type WorldPoint } from '@/engine/isoMath';
import { platformKey } from '@/engine/layout/structure';
import { NO_EDITS } from '@/engine/layout/resolve';
import { buildWalkGrid } from '@/engine/pathfinding';
import { loadSunlitHub, resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { audioEngine } from '@/lib/audio';
import { normalizeMapPinnedNoteRow, type MapPinnedNote } from '@/lib/supabase/client';
import { mount } from '@/features/shared/__tests__/dom';
import { mockProxy } from '@/features/shared/__tests__/server';
import type { WorldView } from '@/features/shared/worldView';
import { useWorldStore } from '@/store/worldStore';
import {
  createInitialExpansionSnapshot, MapPinsOverlay, MapPinsRealtimeChannel, PIN_TTL_MS, pinFloorOf, pinGround,
  pinPointAt, type PinsRealtimeClient, stepPinExpansionState, usePinStore,
} from '../index';

/** Notes on two floors that lie above each other, in the default room. */

const { grid } = loadSunlitHub();
const CAMERA: CameraState = { originX: 400, originY: 120, zoom: 1 };
const SPOT = { x: 12.5, y: 13.5 };
const lower = grid.under!.flat().flatMap((tile) =>
  tile?.walkable ? [{ x: tile.x + 0.5, y: tile.y + 0.5, z: tile.elevation }] : []);

function pinRow(id: string, world_z: number | null, spot = SPOT): MapPinnedNote {
  const now = Date.now();
  return {
    id, space_id: 'space-a', user_id: 'user-a', world_x: spot.x, world_y: spot.y, world_z, text: `Note ${id}`,
    created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString(),
    expires_at: new Date(now + PIN_TTL_MS).toISOString(),
  };
}

beforeEach(() => {
  window.localStorage.clear();
  useWorldStore.getState().resetStore();
  usePinStore.getState().reset();
});
afterEach(() => {
  usePinStore.getState().reset();
  useWorldStore.getState().resetStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the floor of a pin', () => {
  it('is the one that was stored, and the highest one without a height', () => {
    expect(pinGround(grid, { ...SPOT, z: GROUND })).toEqual({ ...SPOT, z: GROUND });
    expect(pinGround(grid, { ...SPOT, z: LOFT })).toEqual({ ...SPOT, z: LOFT });
    expect(pinGround(grid, { ...SPOT, z: null })).toEqual({ ...SPOT, z: LOFT });
  });

  it.each([null, undefined, '', 'high', Number.NaN, Infinity])('is the highest one for a stored %s', (world_z) => {
    const pin = normalizeMapPinnedNoteRow({ ...pinRow('a', null), world_z });
    expect(pin.world_z).toBeNull();
    expect(pinGround(grid, { x: pin.world_x, y: pin.world_y, z: pin.world_z }).z).toBe(LOFT);
  });

  it('is followed when the lounge is made smaller', () => {
    const spot = { x: 8.5, y: 22.5, z: LOUNGE };
    expect(pinGround(grid, spot).z).toBe(LOUNGE);
    const smaller = resolveSunlitHub({ ...NO_EDITS, platforms: { [platformKey(8, 22)]: { value: 'ground', revision: 1 } } }).grid;
    expect(pinGround(smaller, spot).z).toBe(GROUND);
  });

  it('is on the loft, covered by it, or in open view', () => {
    expect(pinFloorOf(grid, { ...SPOT, z: LOFT })).toBe('deck');
    // The loft ends before it could hide what is close to its front edges.
    expect(lower.filter((ground) => pinFloorOf(grid, ground) === 'covered')).toHaveLength(110);
    for (const ground of lower) expect(pinFloorOf(grid, ground)).not.toBe('deck');
    // As seen by the player, something in front of the loft is not below it.
    expect(pinFloorOf(grid, { x: 20.5, y: 26.5, z: GROUND })).toBe('open');
    const flat = buildWalkGrid(4, 4, Array.from({ length: 4 }, () => [0, 0, 0, 0]), [], []);
    expect(pinFloorOf(flat, { x: 1.5, y: 1.5, z: 0 })).toBe('open');
  });
});

describe('a tap for a pin', () => {
  it('means the floor that is seen there', async () => {
    const at = async (player: WorldPoint, spot: WorldPoint) => {
      const { renderer } = await openHub([playerAt(player)]);
      try {
        return pinPointAt(renderer, worldToScreen(spot, renderer.camera), grid);
      } finally {
        renderer.destroy();
      }
    };
    const near = ({ x, y, z }: WorldPoint) => ({ x: expect.closeTo(x, 3), y: expect.closeTo(y, 3), z });
    const [below, above] = [{ x: 8.5, y: 8.5, z: GROUND }, { ...SPOT, z: LOFT }];
    expect(await at(below, below)).toEqual(near(below));
    expect(await at(above, above)).toEqual(near(above));
    // From up there, the same point of the screen is on the loft.
    expect((await at(above, below))!.z).toBe(LOFT);
  });

  it('stays close to the room, without a height where there is no floor', () => {
    const view = {
      deckSeeThrough: false, pickTile: () => null, screenToWorld: () => ({ x: -40, y: 900, z: 0 }),
    };
    expect(pinPointAt(view, { x: 0, y: 0 }, { width: 32, height: 36 })).toEqual({ x: -2, y: 38, z: null });
    expect(pinPointAt({ ...view, screenToWorld: () => ({ x: NaN, y: 0, z: 0 }) }, { x: 0, y: 0 }, grid)).toBeNull();
  });
});

describe('unwrapping', () => {
  const pins = [
    { id: 'above', ground: { ...SPOT, z: LOFT } },
    { id: 'below', ground: { ...SPOT, z: GROUND } },
  ];

  it('takes a player on the same floor', () => {
    const seeded = stepPinExpansionState(createInitialExpansionSnapshot(), { pins, playerPos: { x: 30, y: 30, z: 0 } });
    for (const [id, z] of [['above', LOFT], ['below', GROUND]] as const) {
      const { newlyExpandedIds, snapshot } = stepPinExpansionState(seeded.snapshot, { pins, playerPos: { ...SPOT, z } });
      expect(newlyExpandedIds).toEqual([id]);
      expect([...snapshot.expandedIds]).toEqual([id]);
    }
  });

  it('folds a note once on the way up the stairs', () => {
    const foot = [{ id: 'foot', ground: { x: 12.5, y: 22.5, z: GROUND } }];
    let snapshot = createInitialExpansionSnapshot();
    const seen: boolean[] = [];
    let sounds = 0;
    for (let z = 0; z <= LOFT; z += 0.1) {
      const step = stepPinExpansionState(snapshot, { pins: foot, playerPos: { x: 12.5, y: 22.5, z } });
      ({ snapshot } = step);
      sounds += step.newlyExpandedIds.length;
      seen.push(snapshot.expandedIds.has('foot'));
    }
    expect(seen[0]).toBe(true);
    expect(seen.at(-1)).toBe(false);
    expect(seen.filter((open, index) => index > 0 && open !== seen[index - 1])).toHaveLength(1);
    expect(sounds).toBe(0);
  });
});

describe('the height of a pin', () => {
  it('is saved with it, and left alone when the text is edited', async () => {
    const sent: { method?: string; values?: Record<string, unknown> }[] = [];
    mockProxy((call) => {
      if (call.table !== 'map_pinned_notes') return call.action === 'rpc' ? 0 : undefined;
      if (call.method === 'select') return [];
      sent.push({ method: call.method, values: call.values as Record<string, unknown> });
      return [{ ...pinRow('a', GROUND), ...(call.method === 'update' ? usePinStore.getState().pins[0] : {}), ...call.values }];
    });
    await usePinStore.getState().hydrate({ spaceId: 'space-a', userId: 'user-a' });
    const pin = await usePinStore.getState().createPin({ ...SPOT, z: LOFT, text: 'Up here' });
    expect(pin).toMatchObject({ world_x: SPOT.x, world_y: SPOT.y, world_z: LOFT });
    expect(await usePinStore.getState().updatePin(pin!.id, 'Still up here')).toBe(true);
    expect(sent).toEqual([
      { method: 'insert', values: expect.objectContaining({ world_z: LOFT }) },
      { method: 'update', values: { text: 'Still up here' } },
    ]);
    expect(usePinStore.getState().pins[0]).toMatchObject({ text: 'Still up here', world_z: LOFT });
  });

  it('is kept in the local preview', async () => {
    const scope = { spaceId: null, userId: null };
    await usePinStore.getState().hydrate(scope);
    await usePinStore.getState().createPin({ ...SPOT, z: GROUND, text: 'Down here' });
    await usePinStore.getState().createPin({ x: -1, y: 4, z: null, text: 'Next to the room' });
    usePinStore.getState().reset();
    await usePinStore.getState().hydrate(scope);
    expect(usePinStore.getState().pins.map(({ world_z }) => world_z)).toEqual([GROUND, null]);
  });

  it('arrives with Realtime, also from a tab that does not know it', () => {
    let receive: (payload: Record<string, unknown>) => void = () => {};
    const channel = {
      on: (_type: string, _filter: unknown, handler: typeof receive) => { receive = handler; return channel; },
      subscribe: () => channel,
    };
    const onPinEvent = vi.fn();
    const realtime = new MapPinsRealtimeChannel({
      client: { channel: () => channel, removeChannel: () => {} } as unknown as PinsRealtimeClient,
      spaceId: 'space-a', onPinEvent,
    });
    realtime.connect();
    const old: Partial<MapPinnedNote> = pinRow('old', null);
    delete old.world_z;
    receive({ eventType: 'INSERT', new: pinRow('new', GROUND) });
    receive({ eventType: 'INSERT', new: old });
    expect(onPinEvent.mock.calls.map(([, pin]) => pin.world_z)).toEqual([GROUND, null]);
    realtime.disconnect();
  });
});

describe('on the map', () => {
  /** A frame of the overlay at a time. */
  async function show(pins: MapPinnedNote[], player: WorldPoint) {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deck = { alpha: 1 };
    const view = createRef<WorldView | null>();
    view.current = {
      screenToWorld: (screen, z = 0) => screenToWorld(screen, CAMERA, z),
      pickTile: () => null, pickPet: () => null, get deckAlpha() { return deck.alpha; },
    };
    useWorldStore.getState().setLocalPosition(player);
    usePinStore.setState({ pins, hydratedEpoch: 1 });
    const mounted = await mount(createElement(MapPinsOverlay, { view, grid }));
    await act(async () => { vi.runOnlyPendingTimers(); });
    vi.useRealTimers();
    return {
      mounted,
      world: () => document.querySelector<HTMLElement>('[data-testid="map-pins-world"]')!,
      pin: (id: string) => document.querySelector<HTMLElement>(`.lp-pin[data-pin-id="${id}"]`)!,
      async fade(alpha: number) {
        deck.alpha = alpha;
        await act(async () => { for (const frame of frames.splice(0)) frame(0); });
      },
    };
  }

  it('two pins at one spot are drawn on their own floors, and say which it is', async () => {
    const covered = lower.find((ground) => pinFloorOf(grid, ground) === 'covered')!;
    const map = await show([pinRow('below', covered.z, covered), pinRow('above', LOFT, covered)], { x: 30, y: 30, z: 0 });
    try {
      const top = (id: string) => Number.parseFloat(map.pin(id).style.top);
      const height = (z: number) => worldToScreen({ ...covered, z }, { originX: 0, originY: 0, zoom: 1 }).y;
      expect(top('below') - top('above')).toBeCloseTo(height(GROUND) - height(LOFT), 3);
      expect(top('below')).toBeGreaterThan(top('above'));
      expect(map.pin('below').dataset.pinFloor).toBe('covered');
      expect(map.pin('above').dataset.pinFloor).toBe('deck');
    } finally {
      await map.mounted.unmount();
    }
  });

  it('they follow the fade of the loft on every frame, and an open note does not', async () => {
    const map = await show([pinRow('above', LOFT), pinRow('read', GROUND)], { ...SPOT, z: GROUND });
    try {
      expect(map.pin('read').dataset.pinFloor).toBeUndefined();
      expect(map.pin('above').dataset.pinFloor).toBe('deck');
      for (const [alpha, deck] of [[1, 'solid'], [0.6, 'solid'], [0.4, 'see-through'], [0.25, 'see-through']] as const) {
        await map.fade(alpha);
        expect(Number(map.world().style.getPropertyValue('--lp-deck-alpha'))).toBe(alpha);
        expect(map.world().dataset.deck).toBe(deck);
      }
    } finally {
      await map.mounted.unmount();
    }
  });

  it('a note on the other floor stays closed and makes no sound', async () => {
    const play = vi.spyOn(audioEngine, 'play').mockReturnValue(null);
    const map = await show([pinRow('above', LOFT)], { x: 30, y: 30, z: 0 });
    try {
      await act(async () => { useWorldStore.getState().setLocalPosition({ ...SPOT, z: GROUND }); });
      expect(map.pin('above').querySelector('[data-testid="map-pin-expanded"]')).toBeNull();
      expect(play).not.toHaveBeenCalledWith('pin.unwrap');
      await act(async () => { useWorldStore.getState().setLocalPosition({ ...SPOT, z: LOFT }); });
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="above"]')).not.toBeNull();
      expect(play).toHaveBeenCalledWith('pin.unwrap');
    } finally {
      await map.mounted.unmount();
    }
  });

  it('the styles put the pins of the floor that is looked at first', () => {
    const css = readFileSync('src/features/phase23.css', 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('}', start));
    };
    const faded = "[data-deck='see-through'] > ";
    const [deck, covered] = [".lp-pin[data-pin-floor='deck']", ".lp-pin[data-pin-floor='covered']"];
    expect(rule(`\n  ${deck}`)).toContain('opacity: var(--lp-deck-alpha, 1)');
    expect(rule(faded + deck)).toContain('z-index: calc(var(--pin-z) - 50000)');
    expect(rule(`\n  ${covered}`)).toMatch(/z-index: calc\(var\(--pin-z\) - 50000\);\s*opacity: 0\.45/);
    expect(rule(faded + covered)).toMatch(/z-index: var\(--pin-z\);\s*opacity: 1;/);
  });
});
