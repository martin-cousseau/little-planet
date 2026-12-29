import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { getElevationAt, isWalkable, type WalkGrid } from '@/engine/pathfinding';
import { defaultPetCoat } from '@/engine/petPalettes';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
import {
  applyPetCall, applyPetPat, createPetAiState, LOVED_SECONDS, random, stepPetAi, type PetAiState,
} from '@/engine/petAi';
import type { Pet, PetSpecies } from '@/lib/supabase/client';
import {
  createPlanetRewardsStore,
  usePlanetRewardsStore,
} from '@/features/rewards/checkinRewards';
import { LOCAL_OWNER } from '../../shared/sync';
import { mockProxy, SCOPE, type Call } from '../../shared/__tests__/server';
import { createPetStore, PET_HOME, PET_NAME_MAX, usePetStore, type PendingAdoptionStorage } from '../petStore';
import { findCoat, PET_CANVAS, PET_SPECIES, petSprite, type PetPose } from '../species';

const { grid, petAnchors } = createAtriumWorld();
const store = usePetStore.getState;
const POSES: PetPose[] = ['idle', 'happy', 'rest', 'walk-a', 'walk-b'];

function fundGuest(amount: number) {
  usePlanetRewardsStore.setState({
    spaceId: null,
    userId: null,
    mode: 'local',
    hasBalance: true,
    balanceError: false,
    balanceStale: false,
    balance: amount,
    localGymBalance: 0,
    localLedger: [
      {
        spaceId: LOCAL_OWNER,
        userId: LOCAL_OWNER,
        delta: amount,
        reason: 'test_seed',
        sourceRef: `seed:${amount}`,
      },
    ],
  });
}

function makeMemoryStorage(): PendingAdoptionStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeAdoptRpcHandler(initialBalance: number, nowIso = '2026-12-28T12:00:00.000Z') {
  let balance = initialBalance;
  const receipts = new Map<string, { fingerprint: string; petId: string }>();
  const pets = new Map<string, Record<string, unknown>>();
  return {
    getBalance: () => balance,
    pets,
    handle(call: Call) {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') {
        return balance;
      }
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        const args = call.args ?? {};
        const petId = String(args.p_pet_id);
        const fingerprint = JSON.stringify([
          args.p_world_id ?? null,
          args.p_species,
          args.p_variant,
          args.p_name,
          args.p_x,
          args.p_y,
        ]);
        const existing = receipts.get(petId);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw { status: 400, code: 'ADOPTION_KEY_CONFLICT', message: 'ADOPTION_KEY_CONFLICT' };
          }
          return {
            charged: false,
            pet: pets.get(petId) ?? null,
            balance,
          };
        }
        if (balance < PET_ADOPTION_COST) {
          throw { status: 400, code: 'INSUFFICIENT_COINS', message: 'INSUFFICIENT_COINS' };
        }
        balance -= PET_ADOPTION_COST;
        const row = {
          id: petId,
          space_id: String(args.p_space_id),
          world_id: (args.p_world_id as string | null) ?? null,
          species: String(args.p_species),
          species_id: String(args.p_species),
          variant: String(args.p_variant),
          name: String(args.p_name),
          x: String(args.p_x),
          y: String(args.p_y),
          mood: 'happy',
          energy: 80,
          affection: 50,
          appearance: {},
          home_world_id: null,
          following_user_id: null,
          last_cared_at: null,
          last_petted_at: null,
          created_by: SCOPE.userId,
          created_at: nowIso,
          updated_at: nowIso,
          dying_at: null,
          death_reason: null,
          killed_by: null,
          death_x: null,
          death_y: null,
          death_seq: null,
        };
        receipts.set(petId, { fingerprint, petId });
        pets.set(petId, row);
        return { charged: true, pet: row, balance };
      }
      if (call.table === 'pets' && call.method === 'select') {
        return [...pets.values()];
      }
      if (call.table === 'pets' && call.method === 'update') {
        const idFilter = call.filters?.find((f) => f.column === 'id')?.value;
        const row = typeof idFilter === 'string' ? pets.get(idFilter) : undefined;
        if (!row) throw 404;
        const updated = { ...row, ...call.values, updated_at: '2026-12-28T12:05:00.000Z' };
        pets.set(String(idFilter), updated);
        return [updated];
      }
      return undefined;
    },
  };
}

beforeEach(() => {
  store().reset();
  usePlanetRewardsStore.getState().reset();
});
afterEach(() => vi.unstubAllGlobals());

describe('species', () => {
  it('has all six, each with species-tailored coats, one base-art default, and names', () => {
    expect(PET_SPECIES.map((info) => info.id)).toEqual(['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl']);
    for (const { id, coats, names } of PET_SPECIES) {
      expect(coats[0].id).toBe(defaultPetCoat(id).id);
      expect(coats[0].isBaseArt).toBe(true);
      expect(coats.filter((coat) => coat.isBaseArt)).toHaveLength(1);
      expect(findCoat(id, 'classic').id).toBe(coats[0].id);
      expect(new Set(coats.map((coat) => coat.id)).size).toBe(coats.length);
      expect(coats.length).toBeGreaterThanOrEqual(5);
      for (const coat of coats) expect(coat.id.length).toBeLessThanOrEqual(40);
      for (const name of names) expect(name.length).toBeLessThanOrEqual(PET_NAME_MAX);
    }
  });

  it.each(PET_SPECIES.map((info) => [info.id, info] as const))('draws the %s in every pose', (id, info) => {
    for (const layer of [info.body, info.head, info.tail]) {
      if (layer) expect(new Set(layer.rows.map((row) => row.length)).size).toBe(1);
    }
    const drawn = POSES.map((pose) => petSprite(id, 'classic', pose));
    for (const paths of drawn) {
      for (const { fill, d } of paths) {
        expect(fill).toMatch(/^#[0-9a-f]{6}$/);
        for (const [, x, y, w] of d.matchAll(/M(\d+) (\d+)h(\d+)/g)) {
          expect(Number(x) + Number(w)).toBeLessThanOrEqual(PET_CANVAS.width);
          expect(Number(y)).toBeLessThan(PET_CANVAS.height);
        }
      }
    }
    expect(new Set(drawn.map((paths) => JSON.stringify(paths))).size).toBe(POSES.length);
    expect(new Set(info.coats.map((coat) => JSON.stringify(petSprite(id, coat.id, 'idle')))).size)
      .toBe(info.coats.length);
  });
});

describe('store', () => {
  it.each(PET_SPECIES.map((info) => info.id))('adopts a %s in funded guest preview and charges 20 coins', async (species: PetSpecies) => {
    fundGuest(25);
    const pet = await store().adoptPet({ species });
    expect(pet).toMatchObject({
      species, species_id: species, variant: defaultPetCoat(species).id, mood: 'happy', energy: 80, ...PET_HOME,
      name: PET_SPECIES.find((info) => info.id === species)!.names[0],
    });
    expect(store().pets).toEqual([pet]);
    expect(usePlanetRewardsStore.getState().balance).toBe(25 - PET_ADOPTION_COST);
  });

  it('rejects guest preview adoption when balance is below 20 with no pet created', async () => {
    fundGuest(19);
    const pet = await store().adoptPet({ species: 'cat', name: 'Miso' });
    expect(pet).toBeNull();
    expect(store().pets).toEqual([]);
    expect(usePlanetRewardsStore.getState().balance).toBe(19);
    expect(store().adoptionError?.code).toBe('INSUFFICIENT_COINS');
  });

  it('renames, recolors (canonical + legacy aliases, rejecting cross-species) and removes locally', async () => {
    fundGuest(100);
    const { id } = (await store().adoptPet({ species: 'fox', name: '  Little   Red ' }))!;
    expect(store().pets[0]!.name).toBe('Little Red');
    expect(store().pets[0]!.variant).toBe('autumn-red');
    expect(store().renamePet(id, 'Ember')).toBe(true);
    expect(store().renamePet(id, '   ')).toBe(false);
    // Legacy alias canonicalizes to species canonical ID.
    expect(store().customizePet(id, 'arctic')).toBe(true);
    expect(store().pets[0]!.variant).toBe('arctic-snow');
    // Cross-species and unknown IDs are strictly rejected.
    expect(store().customizePet(id, 'tuxedo')).toBe(false);
    expect(store().customizePet(id, 'tuxedo-ink')).toBe(false);
    expect(store().customizePet(id, 'unknown-coat')).toBe(false);
    // Canonical ID applies directly.
    expect(store().customizePet(id, 'silver-dusk')).toBe(true);
    expect(store().pets[0]).toMatchObject({ name: 'Ember', variant: 'silver-dusk' });
    store().removePet(id);
    expect(store().pets).toEqual([]);
  });

  it('persists canonical coat variant payload to Supabase proxy on customizePet', async () => {
    const server = makeAdoptRpcHandler(50);
    const calls = mockProxy((call) => server.handle(call));
    await usePlanetRewardsStore.getState().hydrate(SCOPE);
    await store().hydrate(SCOPE);
    const { id } = (await store().adoptPet({ species: 'fox', name: 'Maple' }))!;
    expect(store().customizePet(id, 'arctic')).toBe(true);
    await store().refresh();

    const updateCall = calls.find((c) => c.method === 'update');
    expect(updateCall).toBeDefined();
    expect(updateCall!.table).toBe('pets');
    expect(updateCall!.values).toEqual({ variant: 'arctic-snow' });
    expect(updateCall!.filters).toEqual([
      { column: 'space_id', op: 'eq', value: SCOPE.spaceId },
      { column: 'id', op: 'eq', value: id },
    ]);
  });

  it('a pat makes a pet feel loved and adds 15 energy, up to 100', async () => {
    fundGuest(100);
    const { id } = (await store().adoptPet({ species: 'cat' }))!;
    store().setVitals(id, { mood: 'sleepy', energy: 40 });
    expect(store().petInteraction(id, { x: 20.123, y: 22 })).toMatchObject({ mood: 'loved', energy: 55, x: 20.12 });
    expect(Date.parse(store().pets[0]!.last_petted_at!)).toBeGreaterThan(Date.now() - 5000);
    store().setVitals(id, { mood: 'happy', energy: 93 });
    expect(store().petInteraction(id)!.energy).toBe(100);
    expect(store().petInteraction('nobody')).toBeNull();
  });

  it('adopts via adopt_pet RPC (charging 20), returns canonical server timestamps, and keeps drifting energy local', async () => {
    const server = makeAdoptRpcHandler(25, '2026-12-28T12:00:00.000Z');
    const calls = mockProxy((call) => server.handle(call));
    await usePlanetRewardsStore.getState().hydrate(SCOPE);
    await store().hydrate(SCOPE);
    const adopted = (await store().adoptPet({ species: 'owl', name: 'Pip' }))!;
    expect(adopted.updated_at).toBe('2026-12-28T12:00:00.000Z');
    expect(server.getBalance()).toBe(5);
    await vi.waitFor(() => {
      expect(usePlanetRewardsStore.getState().balance).toBe(5);
    });

    store().setVitals(adopted.id, { mood: 'sleepy', energy: 12 });
    store().petInteraction(adopted.id);
    await store().refresh();
    expect(calls.some((c) => c.action === 'rpc' && c.name === 'adopt_pet')).toBe(true);
    expect(calls.some((c) => c.method === 'insert' && c.table === 'pets')).toBe(false);
    const updateCall = calls.find((c) => c.method === 'update' && c.table === 'pets');
    expect(updateCall?.values).toMatchObject({ mood: 'loved', energy: 27 });
  });

  it('never appends optimistically, rejects insufficient funds with no pet created, and prevents double-tap double-charges', async () => {
    let seq = 0;
    const ids = ['00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000102'];
    let serverBalance = 25;
    let resolveAdopt!: (value: { charged: boolean; pet: Pet | null; balance: number }) => void;
    const adoptCalls: Array<{ id: string; name: string }> = [];

    const rewardsStore = createPlanetRewardsStore({
      getSpaceCoinBalance: async () => serverBalance,
    });
    const petStore = createPetStore({
      newPetId: () => ids[seq++]!,
      now: () => Date.parse('2026-12-28T12:00:00.000Z'),
      pendingStorage: makeMemoryStorage(),
      rewards: {
        getState: () => rewardsStore.getState(),
        invalidate: (sid) => rewardsStore.getState().invalidate(sid),
        notifyRemoteBalanceMutated: (sid) => rewardsStore.getState().notifyRemoteBalanceMutated(sid),
        spendGuestPetAdoption: (pid, cost) => rewardsStore.getState().spendGuestPetAdoption(pid, cost),
      },
      api: {
        list: async () => [],
        get: async () => null,
        adopt: async (_scope, req) => {
          adoptCalls.push({ id: req.id, name: req.name });
          return new Promise((resolve) => {
            resolveAdopt = resolve;
          });
        },
        update: async () => null,
        boost: async () => null,
        beginDeath: async () => null,
        finalizeDeath: async () => null,
        sweepStaleDeaths: async () => null,
      },
    });

    await rewardsStore.getState().hydrate(SCOPE);
    await petStore.getState().hydrate(SCOPE);

    // Same-tick double submit: only ONE RPC and ONE petId generated, zero optimistic pet before commit.
    const first = petStore.getState().adoptPet({ species: 'cat', name: 'Miso', x: 20, y: 20 });
    const second = petStore.getState().adoptPet({ species: 'cat', name: 'Miso', x: 20, y: 20 });

    expect(await second).toBeNull();
    expect(adoptCalls).toEqual([{ id: ids[0], name: 'Miso' }]);
    expect(petStore.getState().pets).toEqual([]);
    expect(petStore.getState().adopting).toBe(true);

    serverBalance = 5;
    resolveAdopt({
      charged: true,
      balance: 5,
      pet: {
        id: ids[0]!,
        space_id: SCOPE.spaceId,
        species_id: 'cat',
        species: 'cat',
        variant: 'ginger-marmalade',
        name: 'Canonical Miso',
        appearance: {},
        home_world_id: null,
        world_id: SCOPE.worldId,
        following_user_id: null,
        affection: 50,
        last_cared_at: null,
        created_at: '2026-12-28T12:00:00.000Z',
        updated_at: '2026-12-28T12:00:01.000Z',
        x: 20,
        y: 20,
        mood: 'happy',
        energy: 80,
        last_petted_at: null,
        created_by: SCOPE.userId,
        dying_at: null,
        death_reason: null,
        killed_by: null,
        death_x: null,
        death_y: null,
        death_seq: null,
      },
    });

    const adopted = await first;
    expect(adopted?.id).toBe(ids[0]);
    expect(adopted?.name).toBe('Canonical Miso');
    expect(adopted?.updated_at).toBe('2026-12-28T12:00:01.000Z');
    expect(petStore.getState().pets).toHaveLength(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(rewardsStore.getState().balance).toBe(5);
  });

  it('keeps identical petId across dropped-reply retry without double-charging, and handles replay after removal', async () => {
    const server = makeAdoptRpcHandler(25);
    let dropFirstReply = true;
    const seenIds: string[] = [];
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        seenIds.push(String(call.args?.p_pet_id));
        const res = server.handle(call);
        if (dropFirstReply) {
          dropFirstReply = false;
          // Commit happened on server (balance 25 -> 5), but client loses the response!
          throw 503;
        }
        return res;
      }
      // Hide pet in background list so uncertain state remains active until user clicks Retry
      if (call.table === 'pets' && call.method === 'select') return [];
      return server.handle(call);
    });

    const ids = ['00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000202'];
    let idx = 0;
    const petStore = createPetStore({
      newPetId: () => ids[idx++]!,
      pendingStorage: makeMemoryStorage(),
    });
    await usePlanetRewardsStore.getState().hydrate(SCOPE);
    await petStore.getState().hydrate(SCOPE);

    const firstAttempt = await petStore.getState().adoptPet({ species: 'dog', name: 'Biscuit', x: 22, y: 18 });
    expect(firstAttempt).toBeNull();
    expect(server.getBalance()).toBe(5);
    expect(petStore.getState().pendingAdoption).toMatchObject({
      petId: ids[0],
      status: 'uncertain',
      x: 22,
      y: 18,
    });

    // Retry uses identical petId even though balance is now 5 (< 20) -> charged: false, balance stays 5!
    const retried = await petStore.getState().retryPendingAdoption();
    expect(retried?.id).toBe(ids[0]);
    expect(seenIds).toEqual([ids[0], ids[0]]);
    expect(server.getBalance()).toBe(5);
    expect(petStore.getState().pendingAdoption).toBeNull();

    // Now test replay returning pet: null (original pet already removed) -> never recreates pet.
    const removedId = ids[1]!;
    const storage = makeMemoryStorage();
    const petStore2 = createPetStore({ newPetId: () => removedId, pendingStorage: storage });
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        return { charged: false, pet: null, balance: 5 };
      }
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 5;
      return [];
    });
    await petStore2.getState().hydrate(SCOPE);
    const replayNull = await petStore2.getState().adoptPet({ species: 'cat', name: 'Ghost' });
    expect(replayNull).toBeNull();
    expect(petStore2.getState().pets).toEqual([]);
    expect(petStore2.getState().notice).toContain('weren’t charged again');
  });

  it('ignores stale session adoption completion after reset and rejects INSUFFICIENT_COINS cleanly', async () => {
    let resolvePending!: (v: unknown) => void;
    const pendingPromise = new Promise((r) => {
      resolvePending = r;
    });
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'adopt_pet') return pendingPromise;
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 25;
      return [];
    });

    const petStore = createPetStore({
      newPetId: () => '00000000-0000-4000-8000-000000000301',
      pendingStorage: makeMemoryStorage(),
    });
    await petStore.getState().hydrate(SCOPE);
    const inFlight = petStore.getState().adoptPet({ species: 'cat', name: 'Miso' });
    petStore.getState().reset();
    resolvePending({
      charged: true,
      balance: 5,
      pet: {
        id: '00000000-0000-4000-8000-000000000301',
        space_id: SCOPE.spaceId,
        species: 'cat',
        species_id: 'cat',
        variant: 'ginger-marmalade',
        name: 'Miso',
        created_at: '2026-12-28T12:00:00Z',
      },
    });
    expect(await inFlight).toBeNull();
    expect(petStore.getState().pets).toEqual([]);

    // Now test server INSUFFICIENT_COINS denial
    const poorServer = makeAdoptRpcHandler(5);
    mockProxy((call) => poorServer.handle(call));
    await petStore.getState().hydrate(SCOPE);
    expect(await petStore.getState().adoptPet({ species: 'dog', name: 'Biscuit' })).toBeNull();
    expect(petStore.getState().pets).toEqual([]);
    expect(petStore.getState().pendingAdoption).toBeNull();
    expect(petStore.getState().adoptionError?.code).toBe('INSUFFICIENT_COINS');
  });

  it('clears pendingAdoption on PRICE_CHANGED, refreshes quote, and uses the new price on the next tap', async () => {
    const serverPrice = 30;
    let serverBalance = 100;
    const sentExpectedCosts: Array<unknown> = [];
    const storage = makeMemoryStorage();

    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return serverBalance;
      if (call.action === 'rpc' && call.name === 'get_pet_adoption_quote') {
        return {
          price: serverPrice,
          base_cost: 20,
          surcharge: 10,
          neglect_deaths: (serverPrice - 20) / 10,
          settled_count: 0,
          server_now: '2026-12-28T12:00:00.000Z',
        };
      }
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        sentExpectedCosts.push(call.args?.p_expected_cost);
        if (call.args?.p_expected_cost !== serverPrice) {
          throw { status: 400, code: 'PRICE_CHANGED', message: 'PRICE_CHANGED' };
        }
        serverBalance -= serverPrice;
        return {
          charged: true,
          cost: serverPrice,
          adoption_price: serverPrice,
          balance: serverBalance,
          pet: {
            id: call.args?.p_pet_id,
            space_id: SCOPE.spaceId,
            world_id: SCOPE.worldId,
            species: call.args?.p_species,
            species_id: call.args?.p_species,
            variant: call.args?.p_variant,
            name: call.args?.p_name,
            x: call.args?.p_x,
            y: call.args?.p_y,
            created_at: '2026-12-28T12:00:00.000Z',
            updated_at: '2026-12-28T12:00:00.000Z',
          },
        };
      }
      return [];
    });

    const ids = ['00000000-0000-4000-8000-000000000401', '00000000-0000-4000-8000-000000000402'];
    let idx = 0;
    const petStore = createPetStore({
      newPetId: () => ids[idx++]!,
      pendingStorage: storage,
    });
    await usePlanetRewardsStore.getState().hydrate(SCOPE);
    await petStore.getState().hydrate(SCOPE);

    // Simulate client holding a stale 20-coin quote while server price moved to 30.
    petStore.setState({ adoptionPrice: 20 });
    const failed = await petStore.getState().adoptPet({ species: 'cat', name: 'Miso' });
    expect(failed).toBeNull();
    expect(sentExpectedCosts).toEqual([20]);
    expect(serverBalance).toBe(100);
    // Pending frozen request MUST be cleared (no retry loop on old 20-coin quote).
    expect(petStore.getState().pendingAdoption).toBeNull();
    expect(petStore.getState().adoptionError).toEqual({
      code: 'PRICE_CHANGED',
      message: 'The adoption price changed. Review the new price and try again.',
      canRetrySameKey: false,
    });
    // Quote was refreshed automatically to 30.
    expect(petStore.getState().adoptionPrice).toBe(30);

    // Next tap sends the refreshed 30-coin quote with a fresh petId and succeeds!
    const adopted = await petStore.getState().adoptPet({ species: 'cat', name: 'Miso' });
    expect(adopted?.id).toBe(ids[1]);
    expect(sentExpectedCosts).toEqual([20, 30]);
    expect(serverBalance).toBe(70);
  });

  it('falls back to base cost 20 when get_pet_adoption_quote RPC is missing (PGRST202 / 42883)', async () => {
    for (const code of ['PGRST202', '42883']) {
      mockProxy((call) => {
        if (call.action === 'rpc' && call.name === 'get_pet_adoption_quote') {
          throw { status: 404, code, message: 'not found' };
        }
        return [];
      });
      const petStore = createPetStore({ pendingStorage: makeMemoryStorage() });
      await petStore.getState().hydrate(SCOPE);
      expect(petStore.getState().adoptionPrice).toBe(PET_ADOPTION_COST);
      expect(petStore.getState().notice).toBeNull();
    }
  });
});

describe('roaming', () => {
  const born = (id: string, species: PetSpecies = 'cat', at = PET_HOME, energy = 80) =>
    createPetAiState({ id, species, ...at, mood: 'happy', energy }, grid, petAnchors);

  function run(start: PetAiState, seconds: number, visit: (now: PetAiState, before: PetAiState) => void, floor = grid) {
    let state = start;
    for (let t = 0; t < seconds; t += 1 / 20) {
      const next = stepPetAi(state, 1 / 20, { grid: floor, players: [], anchors: petAnchors });
      visit(next, state);
      state = next;
    }
    return state;
  }
  const onFloor = (floor: WalkGrid, { x, y }: { x: number; y: number }) =>
    isWalkable(floor, Math.floor(x), Math.floor(y));

  it('gives the same walk for the same seed, and another for another', () => {
    const walk = (id: string) => run(born(id), 40, () => {}).position;
    expect(walk('a')).toEqual(walk('a'));
    expect(walk('a')).not.toEqual(walk('b'));
    expect(random(7)).toEqual(random(7));
  });

  it('stays on open tiles for ten minutes for all ground species, and valid perches/arcs for owl', () => {
    for (const { id } of PET_SPECIES) {
      let steps = 0;
      run(born(id, id), 600, (now, before) => {
        if (id !== 'owl') {
          expect(isWalkable(grid, Math.floor(now.position.x), Math.floor(now.position.y), now.groundZ)).toBe(true);
          expect(now.groundZ).toBeCloseTo(getElevationAt(grid, now.position.x, now.position.y, now.groundZ), 5);
        }
        expect(now.energy).toBeGreaterThanOrEqual(0);
        expect(now.energy).toBeLessThanOrEqual(100);
        const distance = Math.hypot(now.position.x - before.position.x, now.position.y - before.position.y);
        if (distance > 0) steps++;
      });
      expect(steps).toBeGreaterThan(300);
    }
  });

  it('naps when tired and recovers energy', () => {
    let slept = false;
    const rested = run(born('tired', 'cat', PET_HOME, 5), 90, (now) => { slept ||= now.routineState === 'nap'; });
    expect(slept).toBe(true);
    expect(rested.energy).toBeGreaterThan(25);
  });

  it('loses energy while walking', () => {
    const walking = applyPetCall(born('w', 'dog'), grid, { x: 28.5, y: 27.5 });
    expect(stepPetAi(walking, 0.25, { grid, players: [], anchors: petAnchors }).energy).toBeLessThan(walking.energy);
  });

  it('stops for a pat, glows, and then is happy', () => {
    const patted = applyPetPat(applyPetCall(born('p', 'dog'), grid, { x: 28, y: 27 }), 95);
    expect(patted).toMatchObject({ routineState: 'loved', action: 'idle', mood: 'loved', energy: 95 });
    let glowing = 0;
    const after = run(patted, LOVED_SECONDS + 1, (now) => { if (now.mood === 'loved') glowing++; });
    expect(glowing).toBeGreaterThan((LOVED_SECONDS - 0.5) * 20);
    expect(after.mood).not.toBe('loved');
  });

  it('comes when it is called', () => {
    const target = { x: 28.5, y: 27.5 };
    let nearest = Infinity;
    run(applyPetCall(born('c', 'dog'), grid, target), 15, ({ position }) => {
      nearest = Math.min(nearest, Math.hypot(position.x - target.x, position.y - target.y));
    });
    expect(nearest).toBeLessThan(2);
  });

  it('starts on open floor, wherever it was saved', () => {
    for (const at of [{ x: 22.5, y: 12.5 }, { x: -4, y: 90 }, { x: 0, y: 0 }]) {
      expect(onFloor(grid, born('lost', 'cat', at).position)).toBe(true);
    }
  });

  it('gets out from under new furniture, and never walks through it', () => {
    const pet = born('sofa', 'cat', { x: 20.5, y: 24.5 });
    const floor = { ...grid, tiles: grid.tiles.map((row, y) => row.map((tile, x) =>
      (x >= 20 && x < 24 && y >= 24 && y < 26 ? { ...tile, walkable: false } : tile))) };
    // It walks out and does not jump: at most half a tile per step.
    const out = run(pet, 1, (now, before) =>
      expect(Math.hypot(now.position.x - before.position.x, now.position.y - before.position.y)).toBeLessThan(0.5), floor);
    expect(onFloor(floor, out.position)).toBe(true);
    run(out, 120, ({ position }) => expect(onFloor(floor, position)).toBe(true), floor);
  });
});
