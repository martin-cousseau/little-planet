// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import {
  MAX_STRIDE_STEP_TILES,
  PLAYER_WALK_SPEED_TILES_PER_SEC,
  WALK_STRIDE_TILES_PER_FRAME,
} from '@/engine/pathfinding';
import { PetSimulationController, type PetSoundEvent } from '@/engine/petSimController';
import { useBuildStore } from '@/features/build/buildStore';
import { CATALOG_CATEGORIES, type CatalogCategory } from '@/features/build/catalog';
import type { Placed } from '@/features/build/placement';
import { PetsDrawer } from '@/features/pets/PetsDrawer';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { LOCAL_OWNER } from '@/features/shared/sync';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
import { usePetStore } from '@/features/pets/petStore';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import { SettingsSheet } from '@/hud/SettingsSheet';
import { useWorldStore } from '@/store/worldStore';
import {
  AMBIENCE_FADE_SECONDS,
  AudioEngine,
  audioEngine,
  computeSpatialGainPan,
  DEFAULT_AUDIO_PREFS,
  FOOTSTEP_MIN_INTERVAL_MS,
  FOOTSTEP_STRIDE_TILES,
  FootstepDriver,
  GYM_FANFARE_AMBIENCE_DUCK_LEVEL,
  GYM_FANFARE_DUCK_HOLD_MS,
  loadPrefs,
  MAX_CONCURRENT_PET_VOICES,
  PET_AMBIENT_GAIN,
  PET_AMBIENT_GLOBAL_COOLDOWN_MS,
  PET_AMBIENT_MAX_COOLDOWN_MS,
  PET_AMBIENT_MIN_COOLDOWN_MS,
  PET_SOUND_SPECIES,
  PetSoundController,
  petSoundIdForSpecies,
  REAPER_AMBIENCE_DUCK_LEVEL,
  savePrefs,
  SPATIAL_DEFAULTS,
  type PetSoundSpecies,
} from '../index';
import { renderSound } from '../synthSfx';
import {
  installMockAudioContext,
  MockAudioContext,
  type InstalledMockAudio,
  type MockAudioContextConfig,
} from './mockAudioContext';

const { grid, petAnchors } = createAtriumWorld();

const flushMicrotasks = async (turns = 4) => {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
};

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

let unhandledRejections: unknown[] = [];
const onUnhandledRejection = (reason: unknown) => {
  unhandledRejections.push(reason);
};

let installedMock: InstalledMockAudio | null = null;
let engine: AudioEngine | null = null;

function setupAudio(
  factory: () => MockAudioContextConfig = () => ({}),
  engineOpts: ConstructorParameters<typeof AudioEngine>[0] = { random: () => 0.5 },
) {
  installedMock?.restore();
  installedMock = installMockAudioContext(factory);
  engine?.dispose();
  engine = new AudioEngine(engineOpts);
  return { mock: installedMock, engine };
}

beforeEach(() => {
  unhandledRejections = [];
  process.on('unhandledRejection', onUnhandledRejection);
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
  try {
    window.localStorage.clear();
  } catch {
    // Some tests stub localStorage.
  }
  useBuildStore.getState().reset();
  usePetStore.getState().reset();
  useWorldStore.getState().resetStore();
});

afterEach(async () => {
  await flushMicrotasks(6);
  engine?.dispose();
  engine = null;
  audioEngine.dispose();
  installedMock?.restore();
  installedMock = null;
  useBuildStore.getState().reset();
  usePetStore.getState().reset();
  useWorldStore.getState().resetStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.off('unhandledRejection', onUnhandledRejection);
  expect(unhandledRejections).toEqual([]);
});

// ---------------------------------------------------------------------------
// 1. Phase 2 — Unified wooden footsteps & stride-synced spatialization
// ---------------------------------------------------------------------------

describe('Phase 2: unified wooden footsteps across all surfaces', () => {
  const placedRugs: Placed[] = [
    // Round rug (4x4, layer: 'floor') on ground honey-oak wood at (16, 20) -> covers x:16..19, y:20..23
    { id: 'rug-round', catalog_item_id: 'lp2_round_rug', tile_x: 16, tile_y: 20, elevation: 0, rotation: 0 },
    // Striped rug (5x3 rotated 90 deg -> 3x5) on stone at (20, 24) -> covers x:20..22, y:24..28
    { id: 'rug-striped', catalog_item_id: 'lp2_striped_rug', tile_x: 20, tile_y: 24, elevation: 0.05, rotation: 1 },
  ];

  const surfaceCases: ReadonlyArray<{
    label: string;
    position: { x: number; y: number; z: number };
    placements?: readonly Placed[];
  }> = [
    { label: 'main floor', position: { x: 17.5, y: 22.5, z: 0 } },
    { label: 'raised lounge deck', position: { x: 4.5, y: 24.5, z: 0.686 } },
    { label: 'mezzanine', position: { x: 8.5, y: 5.5, z: 4.899 } },
    { label: 'stairs', position: { x: 12.5, y: 19.5, z: 2.7 } },
    { label: 'stone inlay (south)', position: { x: 20.5, y: 22.5, z: 0.049 } },
    { label: 'stone inlay (north)', position: { x: 23.5, y: 3.5, z: 0.059 } },
    { label: 'built-in lounge rug', position: { x: 8.5, y: 26.5, z: 0.772 } },
    { label: 'placed round floor rug', position: { x: 17.5, y: 22.5, z: 0 }, placements: placedRugs },
    { label: 'placed rotated striped floor rug', position: { x: 21.5, y: 27.5, z: 0.049 }, placements: placedRugs },
  ];

  it('plays step.wood with alternating L/R feet on every surface and placed rug for local actors', async () => {
    const { engine: eng } = setupAudio();
    await eng.unlock();
    const playSpy = vi.spyOn(eng, 'play');
    const spatialSpy = vi.spyOn(eng, 'playSpatial');
    const driver = new FootstepDriver(eng);

    let nowMs = 0;
    surfaceCases.forEach(({ position, placements = [] }, index) => {
      const expectedFoot = index % 2 === 0 ? 'left' : 'right';
      const startPos = { x: position.x - 1.5, y: position.y, z: position.z };

      // Reposition idle (resets stride distance while preserving L/R alternation counter).
      driver.update({
        grid,
        placements,
        actors: [{ id: 'local', isLocal: true, position: startPos, action: 'idle' }],
        nowMs,
      });
      nowMs += 250;

      const emitted = driver.update({
        grid,
        placements,
        actors: [{ id: 'local', isLocal: true, position, action: 'walk' }],
        nowMs,
      });
      nowMs += 250;

      expect(emitted).toHaveLength(1);
      expect(emitted[0]!.soundId).toBe('step.wood');
      expect(emitted[0]!.foot).toBe(expectedFoot);
      expect(playSpy).toHaveBeenLastCalledWith('step.wood', { foot: expectedFoot });
    });

    expect(playSpy).toHaveBeenCalledTimes(surfaceCases.length);
    expect(spatialSpy).not.toHaveBeenCalled();
  });

  it('plays spatialized step.wood with alternating L/R feet on every surface and placed rug for partner actors', async () => {
    const { engine: eng } = setupAudio();
    await eng.unlock();
    const playSpy = vi.spyOn(eng, 'play');
    const spatialSpy = vi.spyOn(eng, 'playSpatial');
    const driver = new FootstepDriver(eng);
    const listener = { x: 17.5, y: 22.5, z: 0 };

    let nowMs = 0;
    surfaceCases.forEach(({ position, placements = [] }, index) => {
      const expectedFoot = index % 2 === 0 ? 'left' : 'right';
      const startPos = { x: position.x - 1.5, y: position.y, z: position.z };

      driver.update({
        grid,
        placements,
        actors: [
          { id: 'local', isLocal: true, position: listener, action: 'idle' },
          { id: 'partner', isLocal: false, position: startPos, action: 'idle' },
        ],
        nowMs,
      });
      nowMs += 250;

      const emitted = driver.update({
        grid,
        placements,
        actors: [
          { id: 'local', isLocal: true, position: listener, action: 'idle' },
          { id: 'partner', isLocal: false, position, action: 'walk' },
        ],
        nowMs,
      });
      nowMs += 250;

      expect(emitted).toHaveLength(1);
      expect(emitted[0]!.soundId).toBe('step.wood');
      expect(emitted[0]!.foot).toBe(expectedFoot);
      expect(spatialSpy).toHaveBeenLastCalledWith('step.wood', position, listener, {
        foot: expectedFoot,
        zoom: 1,
      });
    });

    expect(spatialSpy).toHaveBeenCalledTimes(surfaceCases.length);
    expect(playSpy).not.toHaveBeenCalled();
  });
});

describe('Phase 2: FootstepDriver stride tracking, alternation & cross-floor spatialization', () => {
  it('emits footsteps every WALK_STRIDE_TILES_PER_FRAME * 2 tiles, alternates L/R, and emits none on idle or teleport', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    const playSpy = vi.spyOn(eng, 'play');
    const spatialSpy = vi.spyOn(eng, 'playSpatial');
    const driver = new FootstepDriver(eng);

    expect(FOOTSTEP_STRIDE_TILES).toBeCloseTo(WALK_STRIDE_TILES_PER_FRAME * 2, 10);

    // Seed initial position on open wood floor (x=17, y=22).
    let x = 16.2;
    const y = 22.5;
    let nowMs = 0;
    expect(
      driver.update({
        grid,
        actors: [{ id: 'local', isLocal: true, position: { x, y, z: 0 }, action: 'walk' }],
        nowMs,
      }),
    ).toEqual([]);

    // Walk steadily at PLAYER_WALK_SPEED_TILES_PER_SEC for 1 second (6.5 tiles -> 5 strides of 1.3 tiles).
    const events = [];
    const dt = 0.05; // 50 ms per frame -> 0.325 tiles/frame -> 1.3 tiles every 4 frames (200 ms > 140 ms).
    for (let step = 0; step < 20; step += 1) {
      x += PLAYER_WALK_SPEED_TILES_PER_SEC * dt;
      nowMs += dt * 1000;
      events.push(
        ...driver.update({
          grid,
          actors: [{ id: 'local', isLocal: true, position: { x, y, z: 0 }, action: 'walk' }],
          nowMs,
        }),
      );
    }

    expect(events.length).toBe(5);
    expect(events.map((e) => e.foot)).toEqual(['left', 'right', 'left', 'right', 'left']);
    // Local footsteps are centered via play(), never playSpatial().
    expect(playSpy).toHaveBeenCalledTimes(5);
    expect(spatialSpy).not.toHaveBeenCalled();
    expect(ctx.panners).toHaveLength(0);

    // Idle frames emit zero footsteps and reset distance.
    playSpy.mockClear();
    for (let i = 0; i < 10; i += 1) {
      nowMs += 50;
      const idleEvents = driver.update({
        grid,
        actors: [{ id: 'local', isLocal: true, position: { x, y, z: 0 }, action: 'idle' }],
        nowMs,
      });
      expect(idleEvents).toEqual([]);
    }
    expect(playSpy).not.toHaveBeenCalled();

    // Teleport (> MAX_STRIDE_STEP_TILES) while action === 'walk' emits zero footsteps.
    nowMs += 200;
    const teleportEvents = driver.update({
      grid,
      actors: [
        {
          id: 'local',
          isLocal: true,
          position: { x: x + MAX_STRIDE_STEP_TILES + 1.5, y, z: 0 },
          action: 'walk',
        },
      ],
      nowMs,
    });
    expect(teleportEvents).toEqual([]);
    expect(playSpy).not.toHaveBeenCalled();

    // Respects 140 ms minimum interval even if two large valid steps arrive quickly.
    let rapidX = 28.0;
    driver.reset();
    driver.update({
      grid,
      actors: [{ id: 'local', isLocal: true, position: { x: rapidX, y: 22.5, z: 0 }, action: 'walk' }],
      nowMs: 5000,
    });
    rapidX += 1.5;
    const first = driver.update({
      grid,
      actors: [{ id: 'local', isLocal: true, position: { x: rapidX, y: 22.5, z: 0 }, action: 'walk' }],
      nowMs: 5050,
    });
    expect(first).toHaveLength(1);
    rapidX += 1.5;
    const suppressed = driver.update({
      grid,
      actors: [{ id: 'local', isLocal: true, position: { x: rapidX, y: 22.5, z: 0 }, action: 'walk' }],
      nowMs: 5050 + FOOTSTEP_MIN_INTERVAL_MS - 10,
    });
    expect(suppressed).toEqual([]);
  });

  it('spatializes partner footsteps with cross-floor attenuation and stronger low-pass muffle on mezzanine', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();
    const driver = new FootstepDriver(eng);

    const listener = { x: 8.5, y: 5.5, z: 0 };

    // Case A: Partner walking upstairs on the mezzanine (z = 4.899) right above listener.
    driver.update({
      grid,
      actors: [
        { id: 'local', isLocal: true, position: listener, action: 'idle' },
        { id: 'partner', isLocal: false, position: { x: 7.0, y: 5.5, z: 4.899 }, action: 'walk' },
      ],
      nowMs: 0,
    });
    const gainsBeforeUpstairs = ctx.gains.length;
    const filtersBeforeUpstairs = ctx.filters.length;
    const upstairsEvents = driver.update({
      grid,
      actors: [
        { id: 'local', isLocal: true, position: listener, action: 'idle' },
        { id: 'partner', isLocal: false, position: { x: 8.5, y: 5.5, z: 4.899 }, action: 'walk' },
      ],
      nowMs: 250,
    });
    expect(upstairsEvents).toHaveLength(1);
    expect(upstairsEvents[0]!.soundId).toBe('step.wood');
    expect(upstairsEvents[0]!.foot).toBe('left');

    const expectedUpstairs = computeSpatialGainPan({ x: 8.5, y: 5.5, z: 4.899 }, listener);
    // First gain & first filter allocated by startVoice for spatial playback are level + lowpass.
    const upstairsSpatialGain = ctx.gains[gainsBeforeUpstairs]!;
    const upstairsSpatialLp = ctx.filters[filtersBeforeUpstairs]!;
    expect(upstairsSpatialGain.gain.value).toBeCloseTo(expectedUpstairs.gain, 5);
    expect(upstairsSpatialLp.type).toBe('lowpass');
    expect(upstairsSpatialLp.frequency.value).toBeCloseTo(expectedUpstairs.lowpassHz, 2);

    // Case B: Partner on the SAME floor at the exact same 3D distance -> louder and brighter.
    driver.reset();
    const sameFloorPos = { x: listener.x + expectedUpstairs.distance, y: listener.y, z: 0 };
    driver.update({
      grid,
      actors: [
        { id: 'local', isLocal: true, position: listener, action: 'idle' },
        { id: 'partner', isLocal: false, position: { x: sameFloorPos.x - 1.5, y: sameFloorPos.y, z: 0 }, action: 'walk' },
      ],
      nowMs: 1000,
    });
    const gainsBeforeSame = ctx.gains.length;
    const filtersBeforeSame = ctx.filters.length;
    const sameFloorEvents = driver.update({
      grid,
      actors: [
        { id: 'local', isLocal: true, position: listener, action: 'idle' },
        { id: 'partner', isLocal: false, position: sameFloorPos, action: 'walk' },
      ],
      nowMs: 1250,
    });
    expect(sameFloorEvents).toHaveLength(1);
    expect(sameFloorEvents[0]!.soundId).toBe('step.wood');
    expect(sameFloorEvents[0]!.foot).toBe('left');

    const sameFloorGain = ctx.gains[gainsBeforeSame]!;
    const sameFloorLp = ctx.filters[filtersBeforeSame]!;
    expect(upstairsSpatialGain.gain.value).toBeCloseTo(
      sameFloorGain.gain.value * SPATIAL_DEFAULTS.verticalMuffleGain,
      5,
    );
    expect(upstairsSpatialLp.frequency.value).toBeLessThan(sameFloorLp.frequency.value);
  });

  it('plays unified step.wood with alternating feet when descending and ascending stairs', async () => {
    const { engine: eng } = setupAudio();
    await eng.unlock();
    const playSpy = vi.spyOn(eng, 'play');
    const driver = new FootstepDriver(eng);

    // Descending stairs (y increases from 18 -> 19.5, z drops from 3.6 -> 2.7).
    driver.update({
      grid,
      actors: [{ id: 'local', isLocal: true, position: { x: 12.5, y: 18.0, z: 3.6 }, action: 'walk' }],
      nowMs: 0,
    });
    const down = driver.update({
      grid,
      actors: [{ id: 'local', isLocal: true, position: { x: 12.5, y: 19.5, z: 2.7 }, action: 'walk' }],
      nowMs: 250,
    });
    expect(down).toHaveLength(1);
    expect(down[0]!.soundId).toBe('step.wood');
    expect(down[0]!.foot).toBe('left');
    expect(playSpy).toHaveBeenLastCalledWith('step.wood', { foot: 'left' });

    // Ascending stairs (y decreases 19.5 -> 18.0, z rises 2.7 -> 3.6).
    const up = driver.update({
      grid,
      actors: [{ id: 'local', isLocal: true, position: { x: 12.5, y: 18.0, z: 3.6 }, action: 'walk' }],
      nowMs: 500,
    });
    expect(up).toHaveLength(1);
    expect(up[0]!.soundId).toBe('step.wood');
    expect(up[0]!.foot).toBe('right');
    expect(playSpy).toHaveBeenLastCalledWith('step.wood', { foot: 'right' });
  });
});

// ---------------------------------------------------------------------------
// 2. Phase 2 — 6-species pet micro-sounds & cooldown throttling
// ---------------------------------------------------------------------------

describe('Phase 2: 6-species pet micro-sounds and cooldown throttling', () => {
  it('triggers spatialized sounds for all 6 species on pet and call-over via PetSimulationController', async () => {
    const { engine: eng } = setupAudio();
    await eng.unlock();
    const spatialSpy = vi.spyOn(eng, 'playSpatial');
    const petSounds = new PetSoundController(eng, { random: () => 0.5 });

    const observedEvents: PetSoundEvent[] = [];
    const listener = { x: 20.5, y: 22.5, z: 0 };
    eng.setListener(listener, 1);

    const sim = new PetSimulationController({
      baseGrid: grid,
      anchors: petAnchors,
      onRemovePet: (id) => usePetStore.getState().removePet(id),
      onSyncVitals: (id, vitals) => usePetStore.getState().setVitals(id, vitals),
      onPetSound: (event) => {
        observedEvents.push(event);
        petSounds.handleCareEvent(event, listener, 1);
      },
    });

    const adopted = [];
    for (const species of PET_SOUND_SPECIES) {
      const id = `pet-audio-${species}`;
      const nowIso = new Date().toISOString();
      const pet = {
        id,
        space_id: 'local',
        species_id: species,
        species,
        variant: 'classic',
        name: species,
        appearance: {},
        home_world_id: null,
        world_id: null,
        following_user_id: null,
        affection: 50,
        last_cared_at: null,
        created_at: nowIso,
        x: 21.5,
        y: 22.5,
        mood: 'happy' as const,
        energy: 80,
        last_petted_at: null,
        created_by: null,
        dying_at: null,
        death_reason: null,
        killed_by: null,
        death_x: null,
        death_y: null,
        death_seq: null,
      };
      adopted.push(pet);
    }
    usePetStore.setState({ pets: adopted });

    const baseWall = Date.now();
    // Initial frame registers runtimes without emitting spurious pat sounds.
    sim.step({
      dtSeconds: 0.05,
      nowMs: 0,
      wallNowMs: baseWall,
      players: [{ id: 'local', position: listener, isLocal: true }],
      placements: [],
      pets: usePetStore.getState().pets,
      call: null,
      reaperTrigger: null,
    });
    expect(observedEvents).toEqual([]);

    // Pat every species one by one and confirm all 6 species sound IDs fire.
    let nowMs = 100;
    for (const pet of adopted) {
      usePetStore.getState().petInteraction(pet.id, sim.getPetPosition(pet.id) ?? undefined);
      sim.step({
        dtSeconds: 0.05,
        nowMs,
        wallNowMs: baseWall + nowMs,
        players: [{ id: 'local', position: listener, isLocal: true }],
        placements: [],
        pets: usePetStore.getState().pets,
        call: usePetStore.getState().call,
        reaperTrigger: null,
      });
      nowMs += 500;
    }

    expect(observedEvents.filter((e) => e.kind === 'pet').map((e) => e.species)).toEqual(PET_SOUND_SPECIES);
    const playedIds = spatialSpy.mock.calls.map(([id]) => id);
    for (const species of PET_SOUND_SPECIES) {
      expect(playedIds).toContain(petSoundIdForSpecies(species));
    }

    // Call-over triggers attention sound.
    spatialSpy.mockClear();
    const owl = adopted.find((p) => p.species === 'owl')!;
    usePetStore.getState().callPet(owl.id, { x: 20.5, y: 22.5 });
    sim.step({
      dtSeconds: 0.05,
      nowMs: nowMs + 500,
      wallNowMs: baseWall + nowMs + 500,
      players: [{ id: 'local', position: listener, isLocal: true }],
      placements: [],
      pets: usePetStore.getState().pets,
      call: usePetStore.getState().call,
      reaperTrigger: null,
    });
    expect(spatialSpy).toHaveBeenCalledWith(
      'pet.owl',
      expect.any(Object),
      listener,
      expect.objectContaining({ excitement: 'attention' }),
    );

    sim.destroy();
    petSounds.reset();
  });

  it('plays pet.adopt with the adopted species from PetsDrawer', async () => {
    usePlanetRewardsStore.setState({
      spaceId: null,
      userId: null,
      mode: 'local',
      hasBalance: true,
      balanceError: false,
      balanceStale: false,
      balance: 100,
      localGymBalance: 0,
      localLedger: [
        { spaceId: LOCAL_OWNER, userId: LOCAL_OWNER, delta: 100, reason: 'seed', sourceRef: 'seed:100' },
      ],
    });
    const playSpy = vi.spyOn(audioEngine, 'play');
    const view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    try {
      await click(button('Fox'));
      await click(button(`Adopt Maple · ${PET_ADOPTION_COST} Sunlit Coins`));
      await flushMicrotasks();
      expect(playSpy).toHaveBeenCalledWith('pet.adopt', { species: 'fox' });
    } finally {
      await view.unmount();
      usePlanetRewardsStore.getState().reset();
    }
  });

  it('schedules valid finite synthesis for pet.adopt across every species', () => {
    for (const species of PET_SOUND_SPECIES) {
      const ctx = new MockAudioContext({ initialState: 'running' });
      const voice = renderSound(
        ctx as unknown as BaseAudioContext,
        ctx.destination as unknown as AudioNode,
        'pet.adopt',
        0.05,
        { species },
        () => 0.5,
      );
      expect(ctx.allSources().length).toBeGreaterThan(4);
      for (const osc of ctx.oscillators) {
        expect(osc.frequency.value).toBeGreaterThan(0);
        expect(Number.isFinite(osc.frequency.value)).toBe(true);
      }
      voice.dispose();
    }
  });

  it('throttles ambient vocalizations by per-pet cooldown, global cooldown, distance, resting/dying, and voice cap', async () => {
    const { engine: eng } = setupAudio();
    await eng.unlock();
    const spatialSpy = vi.spyOn(eng, 'playSpatial');

    // Deterministic roll = 0 -> exact minimum cooldown (28_000 ms).
    const petSounds = new PetSoundController(eng, { random: () => 0 });
    const listener = { x: 20, y: 20, z: 0 };

    const makePet = (id: string, species: PetSoundSpecies, overrides: Record<string, unknown> = {}) => ({
      id,
      species,
      position: { x: 22, y: 20, z: 0 },
      routineState: 'idle',
      action: 'idle',
      ...overrides,
    });

    const pets = [
      makePet('cat-1', 'cat'),
      makePet('dog-1', 'dog'),
      makePet('sleepy-1', 'bunny', { routineState: 'nap', action: 'sleep' }),
      makePet('dying-1', 'fox', { deathStage: 'lightning' }),
      makePet('far-1', 'owl', { position: { x: 40, y: 20, z: 0 } }),
    ];

    // Frame 0 seeds per-pet cooldowns -> zero chirps immediately.
    expect(petSounds.updateAmbient({ pets, listener, nowMs: 0 })).toBeNull();
    expect(spatialSpy).not.toHaveBeenCalled();

    // Before 28 s -> still silent.
    expect(petSounds.updateAmbient({ pets, listener, nowMs: PET_AMBIENT_MIN_COOLDOWN_MS - 100 })).toBeNull();
    expect(spatialSpy).not.toHaveBeenCalled();

    // At 28 s -> cat-1 vocalizes quietly at 0.45 gain.
    const first = petSounds.updateAmbient({ pets, listener, nowMs: PET_AMBIENT_MIN_COOLDOWN_MS });
    expect(first).toBe('cat-1');
    expect(spatialSpy).toHaveBeenCalledTimes(1);
    expect(spatialSpy).toHaveBeenCalledWith(
      'pet.cat',
      pets[0]!.position,
      listener,
      expect.objectContaining({ excitement: 'ambient', gain: PET_AMBIENT_GAIN }),
    );

    // 1 s later, dog-1 is also past 28 s, but blocked by the 4 s global cooldown!
    expect(petSounds.updateAmbient({ pets, listener, nowMs: PET_AMBIENT_MIN_COOLDOWN_MS + 1000 })).toBeNull();
    expect(spatialSpy).toHaveBeenCalledTimes(1);

    // After 4 s global cooldown -> dog-1 vocalizes.
    const second = petSounds.updateAmbient({
      pets,
      listener,
      nowMs: PET_AMBIENT_MIN_COOLDOWN_MS + PET_AMBIENT_GLOBAL_COOLDOWN_MS,
    });
    expect(second).toBe('dog-1');
    expect(spatialSpy).toHaveBeenCalledTimes(2);

    // Resting, dying, and distant pets never vocalize even after max cooldown passes.
    expect(
      petSounds.updateAmbient({
        pets: pets.slice(2),
        listener,
        nowMs: PET_AMBIENT_MIN_COOLDOWN_MS + PET_AMBIENT_MAX_COOLDOWN_MS,
      }),
    ).toBeNull();
    expect(spatialSpy).toHaveBeenCalledTimes(2);

    // Concurrent pet voice cap (max 2): when 2 voices are active, ambient chirps are skipped.
    const capController = new PetSoundController(eng, { random: () => 0, globalCooldownMs: 0 });
    capController.handleCareEvent({ petId: 'a', species: 'cat', kind: 'pet', position: listener, nowMs: 0 }, listener);
    capController.handleCareEvent({ petId: 'b', species: 'dog', kind: 'pet', position: listener, nowMs: 0 }, listener);
    expect(capController.activePetVoiceCount).toBe(MAX_CONCURRENT_PET_VOICES);

    const thirdPet = [makePet('shiba-1', 'shiba')];
    capController.updateAmbient({ pets: thirdPet, listener, nowMs: 0 });
    expect(capController.updateAmbient({ pets: thirdPet, listener, nowMs: PET_AMBIENT_MIN_COOLDOWN_MS })).toBeNull();

    // A care event while at cap evicts one voice cleanly and stays <= MAX_CONCURRENT_PET_VOICES.
    capController.handleCareEvent({ petId: 'c', species: 'shiba', kind: 'pet', position: listener, nowMs: 100 }, listener);
    expect(capController.activePetVoiceCount).toBeLessThanOrEqual(MAX_CONCURRENT_PET_VOICES);
  });
});

// ---------------------------------------------------------------------------
// 3. Phase 2 — Build Mode foley triggers
// ---------------------------------------------------------------------------

describe('Phase 2: Build Mode foley', () => {
  it('plays spatial build.place, build.rotate, build.remove, undo pop only on success, and build.refuse on failure', async () => {
    installedMock = installMockAudioContext();
    await audioEngine.unlock();
    audioEngine.setListener({ x: 20.5, y: 24.5, z: 0 }, 1);

    const playSpy = vi.spyOn(audioEngine, 'play');
    const spatialSpy = vi.spyOn(audioEngine, 'playSpatial');

    const store = useBuildStore.getState();
    store.setGrid(grid);
    store.enter();

    // Failed placement on blocked planter tile (22, 12) -> refuse knock, NO build.place.
    store.selectCatalogItem('lp2_round_coffee_table');
    expect(store.placeAt(22, 12)).toBeNull();
    expect(spatialSpy).not.toHaveBeenCalledWith('build.place', expect.anything(), expect.anything(), expect.anything());
    expect(playSpy).toHaveBeenCalledWith('build.refuse');

    playSpy.mockClear();
    spatialSpy.mockClear();

    // Successful placement of a table -> build.place with category: 'tables'.
    const table = store.placeAt(20, 24);
    expect(table).not.toBeNull();
    expect(spatialSpy).toHaveBeenCalledWith(
      'build.place',
      expect.objectContaining({ x: 21, y: 25 }),
      undefined,
      { category: 'tables' },
    );

    // Successful rotate -> build.rotate.
    spatialSpy.mockClear();
    expect(store.rotate()).toBe(true);
    expect(spatialSpy).toHaveBeenCalledWith('build.rotate', expect.any(Object));

    // Successful move -> build.place.
    spatialSpy.mockClear();
    expect(store.moveSelectedTo(21, 24)).toBe(true);
    expect(spatialSpy).toHaveBeenCalledWith(
      'build.place',
      expect.objectContaining({ x: 22, y: 25 }),
      undefined,
      { category: 'tables' },
    );

    // Failed move onto blocked planter -> build.refuse, NO build.place.
    playSpy.mockClear();
    spatialSpy.mockClear();
    expect(store.moveSelectedTo(22, 12)).toBe(false);
    expect(spatialSpy).not.toHaveBeenCalled();
    expect(playSpy).toHaveBeenCalledWith('build.refuse');

    // Successful remove -> build.remove.
    spatialSpy.mockClear();
    expect(store.removeSelected()).toBe(true);
    expect(spatialSpy).toHaveBeenCalledWith('build.remove', expect.any(Object));

    // Removing when nothing is selected returns false -> silent.
    spatialSpy.mockClear();
    playSpy.mockClear();
    expect(store.removeSelected()).toBe(false);
    expect(spatialSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();

    // Successful undo -> gentle build.remove pop.
    expect(store.undo()).toBe(true);
    expect(spatialSpy).toHaveBeenCalledWith('build.remove', expect.any(Object), undefined, { gain: 0.85 });

    // Cancel with multiple remaining undo steps plays at most ONE build.remove (never a burst).
    spatialSpy.mockClear();
    playSpy.mockClear();
    store.cancel();
    expect(playSpy.mock.calls.filter(([id]) => id === 'build.remove')).toHaveLength(1);

    // Empty undo returns false -> silent.
    spatialSpy.mockClear();
    playSpy.mockClear();
    expect(store.undo()).toBe(false);
    expect(spatialSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it('schedules valid finite synthesis for build.place across all 5 catalog categories', () => {
    for (const { id: category } of CATALOG_CATEGORIES) {
      const ctx = new MockAudioContext({ initialState: 'running' });
      const voice = renderSound(
        ctx as unknown as BaseAudioContext,
        ctx.destination as unknown as AudioNode,
        'build.place',
        0.1,
        { category: category as CatalogCategory },
        () => 0.5,
      );
      expect(ctx.allSources().length).toBeGreaterThan(0);
      for (const { param } of ctx.allParams()) {
        expect(Number.isFinite(param.value)).toBe(true);
      }
      voice.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Phase 3 — Opt-in Conservatory ambience, lifecycle, ducking & Settings UI
// ---------------------------------------------------------------------------

describe('Phase 3: opt-in conservatory ambience', () => {
  it('defaults ambienceEnabled to false (opt-in) and starts only after enabling or unlocking persisted prefs', async () => {
    expect(DEFAULT_AUDIO_PREFS.ambienceEnabled).toBe(false);

    // Fresh unlock with default prefs -> ambience stays off, zero bed created.
    const { engine: eng } = setupAudio();
    await eng.unlock();
    expect(eng.getPrefs().ambienceEnabled).toBe(false);
    expect(eng.ambience.getState().running).toBe(false);
    expect(eng.ambience.bedCreationCount).toBe(0);
    eng.dispose();

    // Persisted ambienceEnabled: true -> stays lazy until first gesture unlock, then starts with 800 ms fade-in.
    savePrefs({ ...DEFAULT_AUDIO_PREFS, ambienceEnabled: true });
    expect(loadPrefs().ambienceEnabled).toBe(true);

    const { mock, engine: persisted } = setupAudio();
    expect(mock.instances).toHaveLength(0);
    expect(persisted.ambience.getState().running).toBe(false);

    await persisted.unlock();
    const ctx = mock.latest();
    expect(persisted.ambience.getState().running).toBe(true);
    expect(persisted.ambience.bedCreationCount).toBe(1);

    // Bed fade gain is ctx.gains[6] (after master, duck, ambience, sfx, ui, ambienceDuck).
    const bedGain = ctx.gains[6]!;
    const rampIn = bedGain.gain.events.find((e) => e.type === 'linearRampToValueAtTime');
    expect(rampIn).toBeDefined();
    expect(rampIn!.value).toBe(1);
    expect(rampIn!.time).toBeCloseTo(ctx.currentTime + AMBIENCE_FADE_SECONDS, 5);
  });

  it('fades out cleanly over 800 ms on disable, disconnects nodes, and never duplicates nodes on rapid toggles', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    eng.setPrefs({ ambienceEnabled: true });
    expect(eng.ambience.getState().running).toBe(true);
    expect(eng.ambience.bedCreationCount).toBe(1);
    const bedGain = ctx.gains[6]!;

    // Toggle OFF then immediately back ON mid fade-out -> reuses existing bed without duplicating!
    eng.setPrefs({ ambienceEnabled: false });
    expect(eng.ambience.getState().stopping).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    eng.setPrefs({ ambienceEnabled: true });
    expect(eng.ambience.getState().running).toBe(true);
    expect(eng.ambience.getState().stopping).toBe(false);
    expect(eng.ambience.bedCreationCount).toBe(1);

    // Now disable and allow full 800 ms fade-out + teardown to finish.
    eng.setPrefs({ ambienceEnabled: false });
    const fadeOut = bedGain.gain.events.at(-1);
    expect(fadeOut?.type).toBe('linearRampToValueAtTime');
    if (fadeOut?.type === 'linearRampToValueAtTime') {
      expect(fadeOut.value).toBe(0);
    }

    await vi.advanceTimersByTimeAsync(900);
    expect(eng.ambience.getState().running).toBe(false);
    expect(eng.ambience.getState().bedCount).toBe(0);
    expect(bedGain.disconnected).toBe(true);
  });

  it('pauses birdsong timers on visibilitychange hidden / interrupted and resumes cleanly without bursts or node duplication', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio(() => ({}), {
      random: () => 0.5,
      ambience: { chirpMinMs: 1000, chirpMaxMs: 1000 },
    });
    await eng.unlock();
    const ctx = mock.latest();

    eng.setPrefs({ ambienceEnabled: true });
    expect(eng.ambience.hasPendingChirpTimer).toBe(true);
    const oscCountAfterStart = ctx.oscillators.length;

    // One birdsong chirp fires after 1 s while visible.
    await vi.advanceTimersByTimeAsync(1050);
    const oscCountAfterChirp = ctx.oscillators.length;
    expect(oscCountAfterChirp).toBeGreaterThan(oscCountAfterStart);

    // Hide page -> chirp timer is cleared immediately, zero chirps fire while hidden.
    setVisibility('hidden');
    expect(eng.ambience.getState().paused).toBe(true);
    expect(eng.ambience.hasPendingChirpTimer).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.oscillators.length).toBe(oscCountAfterChirp);
    expect(ctx.state).toBe('suspended');

    // Return to visible -> resumes without immediate burst and without duplicating bed nodes!
    setVisibility('visible');
    await flushMicrotasks();
    expect(ctx.state).toBe('running');
    expect(eng.ambience.getState().running).toBe(true);
    expect(eng.ambience.getState().paused).toBe(false);
    expect(eng.ambience.bedCreationCount).toBe(1);
    expect(eng.ambience.hasPendingChirpTimer).toBe(true);
    // No burst fired synchronously on resume:
    expect(ctx.oscillators.length).toBe(oscCountAfterChirp);

    // Safari 'interrupted' pauses chirp timer and recovers on running.
    ctx.simulateStateChange('interrupted');
    expect(eng.ambience.getState().paused).toBe(true);
    expect(eng.ambience.hasPendingChirpTimer).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ctx.oscillators.length).toBe(oscCountAfterChirp);

    ctx.simulateStateChange('running');
    expect(eng.ambience.getState().paused).toBe(false);
    expect(eng.ambience.hasPendingChirpTimer).toBe(true);
    expect(eng.ambience.bedCreationCount).toBe(1);
  });

  it('respects mute compliance and restarts ambience smoothly on unmute', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    eng.setPrefs({ ambienceEnabled: true });
    expect(eng.ambience.getState().running).toBe(true);

    // Mute stops ambience and sets master gain target to 0.
    eng.setPrefs({ muted: true });
    expect(ctx.gains[0]!.gain.lastTarget()).toBe(0);
    expect(eng.ambience.hasPendingChirpTimer).toBe(false);
    await vi.advanceTimersByTimeAsync(900);
    expect(eng.ambience.getState().running).toBe(false);
    expect(eng.ambience.getState().bedCount).toBe(0);

    // Unmute restarts ambience cleanly because ambienceEnabled is still true.
    eng.setPrefs({ muted: false });
    expect(eng.ambience.getState().running).toBe(true);
    expect(eng.ambience.getState().bedCount).toBe(1);
  });

  it('ducks ONLY the ambience bus during Reaper death sequence (0.25) and gym workout fanfare (0.35), restoring smoothly', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    eng.setPrefs({ ambienceEnabled: true });
    // Mixer gains order: [0] master, [1] duck, [2] ambience, [3] sfx, [4] ui, [5] ambienceDuck.
    const mainDuck = ctx.gains[1]!;
    const sfxGain = ctx.gains[3]!;
    const ambienceDuck = ctx.gains[5]!;
    const initialSfxTarget = sfxGain.gain.lastTarget();

    expect(ambienceDuck.gain.lastTarget()).toBe(1);
    expect(mainDuck.gain.lastTarget()).toBe(1);

    // Reaper starts -> ducks ONLY ambienceDuck to 0.25; mainDuck and sfxGain remain untouched!
    eng.reaper.sync({ 'pet-1': 'lightning' });
    expect(eng.getAmbienceDuckLevel()).toBeCloseTo(REAPER_AMBIENCE_DUCK_LEVEL, 5);
    expect(ambienceDuck.gain.lastTarget()).toBeCloseTo(0.25, 5);
    expect(mainDuck.gain.lastTarget()).toBe(1);
    expect(sfxGain.gain.lastTarget()).toBeCloseTo(initialSfxTarget, 6);

    // Overlapping workout fanfare (0.35) keeps lowest level (0.25).
    eng.play('gym.workoutFanfare');
    expect(eng.getAmbienceDuckLevel()).toBeCloseTo(0.25, 5);
    expect(ambienceDuck.gain.lastTarget()).toBeCloseTo(0.25, 5);

    // Reaper finishes -> steps smoothly up to gym fanfare duck level (0.35).
    eng.reaper.sync({});
    expect(eng.getAmbienceDuckLevel()).toBeCloseTo(GYM_FANFARE_AMBIENCE_DUCK_LEVEL, 5);
    expect(ambienceDuck.gain.lastTarget()).toBeCloseTo(0.35, 5);

    // After celebration hold window -> restores smoothly to 1.0 with ~1.2 s time constant (1.2 / 3 = 0.4).
    await vi.advanceTimersByTimeAsync(GYM_FANFARE_DUCK_HOLD_MS + 50);
    expect(eng.getAmbienceDuckLevel()).toBe(1);
    expect(ambienceDuck.gain.lastTarget()).toBe(1);
    const restoreEvent = ambienceDuck.gain.events.at(-1);
    expect(restoreEvent?.type).toBe('setTargetAtTime');
    if (restoreEvent?.type === 'setTargetAtTime') {
      expect(restoreEvent.timeConstant).toBeCloseTo(0.4, 3);
    }
  });

  it('supports no-op-safe setAmbiencePreset and setWeatherLayer hooks before and after unlock', async () => {
    const { engine: eng } = setupAudio();
    // Safe before unlock.
    expect(() => eng.setAmbiencePreset('cozy_loft')).not.toThrow();
    expect(() => eng.setWeatherLayer('rain', 0.7)).not.toThrow();
    expect(eng.ambience.getState()).toMatchObject({ preset: 'cozy_loft', weather: 'rain', weatherIntensity: 0.7 });

    await eng.unlock();
    eng.setPrefs({ ambienceEnabled: true });
    expect(() => eng.setAmbiencePreset('evening_garden')).not.toThrow();
    expect(() => eng.setWeatherLayer('none')).not.toThrow();
    expect(eng.ambience.getState()).toMatchObject({
      running: true,
      preset: 'evening_garden',
      weather: 'none',
      weatherIntensity: 0,
    });
  });

  it('renders Conservatory ambience toggle in SettingsSheet (default off, disabled while muted, persisted, unlocks on enable)', async () => {
    installedMock = installMockAudioContext();
    const view = await mount(createElement(SettingsSheet, { onClose: () => {} }));
    try {
      const switches = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
      expect(switches).toHaveLength(2);
      const [soundToggle, ambienceToggle] = switches;

      expect(soundToggle!.textContent).toContain('Sound');
      expect(ambienceToggle!.textContent).toContain('Conservatory ambience');
      expect(ambienceToggle!.getAttribute('aria-checked')).toBe('false');
      expect(ambienceToggle!.disabled).toBe(false);
      expect(document.body.textContent).not.toContain('arrive in a later update');

      // Enabling ambience persists prefs and unlocks AudioEngine.
      await click(ambienceToggle!);
      await flushMicrotasks();
      expect(audioEngine.getPrefs().ambienceEnabled).toBe(true);
      expect(loadPrefs().ambienceEnabled).toBe(true);
      expect(ambienceToggle!.getAttribute('aria-checked')).toBe('true');
      expect(audioEngine.getContextState()).toBe('running');
      expect(audioEngine.ambience.getState().running).toBe(true);

      // Muting disables the ambience toggle while preserving ambienceEnabled preference.
      await click(soundToggle!);
      expect(audioEngine.getPrefs().muted).toBe(true);
      expect(ambienceToggle!.disabled).toBe(true);
      expect(audioEngine.getPrefs().ambienceEnabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('produces zero unhandled rejections when AudioContext is absent, throws, or resume/suspend reject', async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const prevAudio = scope.AudioContext;
    const prevWebkit = scope.webkitAudioContext;

    try {
      // Case 1: AudioContext missing.
      scope.AudioContext = undefined;
      scope.webkitAudioContext = undefined;
      const missing = new AudioEngine();
      missing.setPrefs({ ambienceEnabled: true });
      expect(await missing.unlock()).toBe(false);
      expect(missing.ambience.getState().running).toBe(false);
      missing.setAmbiencePreset('evening_garden');
      missing.setWeatherLayer('rain', 0.5);
      missing.dispose();

      // Case 2: AudioContext constructor throws.
      scope.AudioContext = class {
        constructor() {
          throw new DOMException('Blocked', 'NotAllowedError');
        }
      };
      const throwing = new AudioEngine();
      throwing.setPrefs({ ambienceEnabled: true });
      expect(await throwing.unlock()).toBe(false);
      throwing.dispose();
    } finally {
      scope.AudioContext = prevAudio;
      scope.webkitAudioContext = prevWebkit;
    }

    // Case 3: resume() and suspend() reject while ambience is toggled and visibility changes.
    const { mock, engine: blocked } = setupAudio(() => ({
      resumeBehavior: () => Promise.reject(new DOMException('NotAllowed', 'NotAllowedError')),
      suspendBehavior: () => Promise.reject(new DOMException('SuspendFailed', 'InvalidStateError')),
    }));
    blocked.setPrefs({ ambienceEnabled: true });
    expect(await blocked.unlock()).toBe(false);
    expect(mock.instances).toHaveLength(1);
    setVisibility('hidden');
    setVisibility('visible');
    await flushMicrotasks();
    expect(blocked.ambience.getState().running).toBe(false);
    expect(unhandledRejections).toEqual([]);
  });
});
