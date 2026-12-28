// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWalkGrid } from '@/engine/pathfinding';
import { audioEngine, SOUND_IDS } from '@/lib/audio';
import { renderSound, SOUND_DEFINITIONS } from '@/lib/audio/synthSfx';
import { MockAudioContext } from '@/lib/audio/__tests__/mockAudioContext';
import type { MapPinnedNote } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { Phase23Layer } from '@/features/Phase23Layer';
import {
  applyMapPinCreatedReward,
  MAP_PIN_CREATED_COIN_REWARD,
  MAP_PIN_CREATED_REASON,
  MAP_PIN_CREATED_TOAST_MESSAGE,
  mapPinCreatedSourceRef,
  usePlanetRewardsStore,
} from '@/features/rewards/checkinRewards';
import { REWARD_REASONS } from '@/features/rewards/rewardReasons';
import { byLabel, click, mount, press } from '@/features/shared/__tests__/dom';
import { mockProxy } from '@/features/shared/__tests__/server';
import type { WorldView } from '@/features/shared/worldView';
import {
  buildPinsChannelName,
  createInitialExpansionSnapshot,
  createPinStore,
  formatPinRemainingTime,
  isPinActive,
  LOCAL_PIN_AUTHOR_ID,
  MapPinsOverlay,
  MapPinsRealtimeChannel,
  PIN_COLLAPSE_RADIUS,
  PIN_EXPAND_RADIUS,
  PIN_TTL_MS,
  PinPlacementUi,
  type PinsRealtimeClient,
  pruneExpiredPins,
  stepPinExpansionState,
  usePinStore,
} from '../index';

function makePin(overrides: Partial<MapPinnedNote> = {}): MapPinnedNote {
  const now = Date.parse('2026-06-15T12:00:00.000Z');
  return {
    id: 'pin-1',
    space_id: 'space-a',
    user_id: LOCAL_PIN_AUTHOR_ID,
    world_x: 10,
    world_y: 10,
    text: 'Meet by the espresso bar!',
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
    expires_at: new Date(now + PIN_TTL_MS).toISOString(),
    ...overrides,
  };
}

function makeStubGrid() {
  const heights = Array.from({ length: 24 }, () => Array.from({ length: 24 }, () => 0));
  return buildWalkGrid(24, 24, heights, [], []);
}

function makeStubView(): WorldView {
  return {
    screenToWorld: ({ x, y }) => ({ x: x / 32, y: y / 16, z: 0 }),
    pickTile: () => ({ x: 10, y: 10, z: 0 }),
    pickPet: () => null,
  };
}

beforeEach(() => {
  try {
    window.localStorage.clear();
  } catch {
    // ignore
  }
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
  usePinStore.getState().reset();
});

afterEach(() => {
  usePinStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
  useWorldStore.getState().resetStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. 24h Expiry Filtering & Timer Pruning
// ---------------------------------------------------------------------------

describe('24h expiry filtering & pruning', () => {
  it('filters active vs expired pins accurately around the 24h boundary', () => {
    const baseMs = Date.parse('2026-06-15T12:00:00.000Z');
    const activePin = makePin({
      id: 'active',
      expires_at: new Date(baseMs + 60_000).toISOString(),
    });
    const exactBoundaryPin = makePin({
      id: 'boundary',
      expires_at: new Date(baseMs).toISOString(),
    });
    const expiredPin = makePin({
      id: 'expired',
      expires_at: new Date(baseMs - 1_000).toISOString(),
    });

    expect(isPinActive(activePin, baseMs)).toBe(true);
    expect(isPinActive(exactBoundaryPin, baseMs)).toBe(false);
    expect(isPinActive(expiredPin, baseMs)).toBe(false);

    expect(pruneExpiredPins([activePin, exactBoundaryPin, expiredPin], baseMs)).toEqual([
      activePin,
    ]);
    expect(formatPinRemainingTime(new Date(baseMs + 23.5 * 3_600_000).toISOString(), baseMs)).toBe(
      '23h left',
    );
    expect(formatPinRemainingTime(new Date(baseMs + 42 * 60_000).toISOString(), baseMs)).toBe(
      '42m left',
    );
    expect(formatPinRemainingTime(new Date(baseMs + 20_000).toISOString(), baseMs)).toBe('<1m left');
  });

  it('prunes expired pins automatically on the client timer without reload', async () => {
    vi.useFakeTimers();
    let clock = Date.parse('2026-06-15T12:00:00.000Z');
    const store = createPinStore({
      now: () => clock,
      pruneIntervalMs: 30_000,
      awardPinCreated: async () => ({ awarded: true, balance: 1 }),
    });

    try {
      await store.getState().hydrate({ spaceId: null, userId: null });
      const created = await store.getState().createPin({ x: 8, y: 8, text: 'Fresh note' });
      expect(created).not.toBeNull();
      expect(store.getState().pins).toHaveLength(1);

      // Advance 23h 59m — still active.
      clock += PIN_TTL_MS - 60_000;
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(store.getState().pins).toHaveLength(1);

      // Advance past 24h — next 30s tick prunes it automatically.
      clock += 61_000;
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      expect(store.getState().pins).toHaveLength(0);
    } finally {
      store.getState().reset();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Proximity Unwrap Transition, Hysteresis & SFX
// ---------------------------------------------------------------------------

describe('proximity unwrap with hysteresis & pin.unwrap SFX', () => {
  it('seeds initial nearby pins silently, triggers once on enter, resists boundary flicker, and replays after leaving', () => {
    const nearPin = makePin({ id: 'near', world_x: 10, world_y: 10 });
    const farPin = makePin({ id: 'far', world_x: 20, world_y: 10 });
    const pins = [nearPin, farPin];
    const noManual = new Set<string>();

    // Initial seed: player is already next to `nearPin` — expands silently, zero sound triggers.
    let state = createInitialExpansionSnapshot();
    let res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 10.5, y: 10 },
      manuallyExpandedIds: noManual,
      editingPinId: null,
    });
    state = res.snapshot;
    expect(state.expandedIds.has('near')).toBe(true);
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Player walks towards `farPin` but stays outside 2.8 tiles (dist = 3.0).
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 17.0, y: 10 },
      manuallyExpandedIds: noManual,
      editingPinId: null,
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Crosses inside expand radius (dist = 2.6 < 2.8): unwraps ONCE.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 17.4, y: 10 },
      manuallyExpandedIds: noManual,
      editingPinId: null,
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(true);
    expect(res.newlyExpandedIds).toEqual(['far']);

    // Multiple frames inside radius or within hysteresis band (2.8..3.4): stays open, never replays.
    for (const x of [17.5, 17.1, 16.7, 17.3, 16.65]) {
      const dist = Math.abs(20 - x);
      expect(dist).toBeLessThanOrEqual(PIN_COLLAPSE_RADIUS);
      res = stepPinExpansionState(state, {
        pins,
        playerPos: { x, y: 10 },
        manuallyExpandedIds: noManual,
        editingPinId: null,
      });
      state = res.snapshot;
      expect(state.expandedIds.has('far')).toBe(true);
      expect(res.newlyExpandedIds).toEqual([]);
    }

    // Walks past hysteresis collapse radius (dist = 3.5 > 3.4): collapses cleanly.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 16.5, y: 10 },
      manuallyExpandedIds: noManual,
      editingPinId: null,
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Re-entering (< 2.8) triggers unwrap again ONCE.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 17.3, y: 10 },
      manuallyExpandedIds: noManual,
      editingPinId: null,
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(true);
    expect(res.newlyExpandedIds).toEqual(['far']);
    expect(PIN_EXPAND_RADIUS).toBeLessThan(PIN_COLLAPSE_RADIUS);
  });

  it('plays pin.unwrap in MapPinsOverlay once per proximity enter or tap, and never on initial load', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();

    const pinNear = makePin({
      id: 'pin-near',
      world_x: 5,
      world_y: 5,
      text: 'Already close on load',
      expires_at: new Date(Date.now() + PIN_TTL_MS).toISOString(),
    });
    const pinFar = makePin({
      id: 'pin-far',
      world_x: 15,
      world_y: 5,
      text: 'Walk over to read me',
      expires_at: new Date(Date.now() + PIN_TTL_MS).toISOString(),
    });

    useWorldStore.getState().setLocalPosition({ x: 5.5, y: 5, z: 0 });
    usePinStore.setState({ pins: [pinNear, pinFar], hydratedEpoch: 1 });

    const mounted = await mount(createElement(MapPinsOverlay, { view: viewRef, grid }));
    try {
      // Initial load: near pin is expanded silently, far pin is collapsed, zero SFX.
      expect(playSpy).not.toHaveBeenCalledWith('pin.unwrap');
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-near"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]')).not.toBeNull();

      // Walk closer to pinFar (dist = 2.0 < 2.8) -> expands and fires pin.unwrap ONCE.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 13.0, y: 5, z: 0 });
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy).toHaveBeenCalledWith('pin.unwrap');
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).not.toBeNull();

      // Hover in hysteresis zone (dist = 3.1) -> stays expanded, still only 1 call.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 11.9, y: 5, z: 0 });
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).not.toBeNull();

      // Leave past 3.4 (dist = 4.0) -> collapses.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 11.0, y: 5, z: 0 });
      });
      expect(document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]')).not.toBeNull();

      // Tap collapsed pinFar -> expands and plays pin.unwrap a second time.
      const collapsedBtn = document.querySelector<HTMLElement>(
        '[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]',
      );
      await click(collapsedBtn);
      expect(playSpy).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('registers pin.unwrap on the sfx bus with valid ~300-500ms procedural parchment synthesis', () => {
    expect(SOUND_IDS).toContain('pin.unwrap');
    expect(SOUND_DEFINITIONS['pin.unwrap']).toMatchObject({ bus: 'sfx' });

    const ctx = new MockAudioContext({ initialState: 'running' });
    ctx.currentTime = 1.0;
    const voice = renderSound(
      ctx as unknown as BaseAudioContext,
      ctx.destination as unknown as AudioNode,
      'pin.unwrap',
      1.0,
      {},
      () => 0.5,
    );
    const duration = voice.endTime - 1.0;
    expect(duration).toBeGreaterThanOrEqual(0.28);
    expect(duration).toBeLessThanOrEqual(0.55);
    expect(ctx.bufferSources.length).toBeGreaterThanOrEqual(2);
    expect(ctx.filters.some((filter) => filter.type === 'highshelf')).toBe(true);
    voice.dispose();
  });
});

// ---------------------------------------------------------------------------
// 3. +1 Coin Reward Idempotency, Remote Mode & Local Preview Fallback
// ---------------------------------------------------------------------------

describe('+1 Sunlit Coin reward idempotency, edit/delete, and local preview', () => {
  it('awards +1 coin once per pin in the pure ledger and registers map_pin_created reason', () => {
    expect(MAP_PIN_CREATED_COIN_REWARD).toBe(1);
    expect(REWARD_REASONS.map_pin_created).toMatchObject({
      reason: 'map_pin_created',
      defaultDelta: 1,
      showBannerToast: true,
    });

    const pinId = '11111111-1111-4111-8111-111111111111';
    const first = applyMapPinCreatedReward([], {
      spaceId: 'space-a',
      userId: 'user-a',
      pinId,
    });
    expect(first.awarded).toBe(true);
    expect(first.balance).toBe(1);
    expect(first.sourceRef).toBe(mapPinCreatedSourceRef(pinId));
    expect(first.ledger[0]).toMatchObject({ delta: 1, reason: MAP_PIN_CREATED_REASON });

    const repeat = applyMapPinCreatedReward(first.ledger, {
      spaceId: 'space-a',
      userId: 'user-a',
      pinId,
    });
    expect(repeat.awarded).toBe(false);
    expect(repeat.balance).toBe(1);
  });

  it('awards +1 coin in local preview on create, never on edit or blank text, and persists edit/delete', async () => {
    await usePinStore.getState().hydrate({ spaceId: null, userId: null });

    // Blank / whitespace text refused with no coin.
    expect(await usePinStore.getState().createPin({ x: 10, y: 12, text: '   ' })).toBeNull();
    expect(usePlanetRewardsStore.getState().balance).toBe(0);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();

    // Valid pin awards +1 coin and shows banner toast.
    const created = await usePinStore.getState().createPin({
      x: 10.25,
      y: 12.5,
      text: 'Coffee is ready!',
    });
    expect(created).not.toBeNull();
    expect(usePinStore.getState().pins).toHaveLength(1);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 1,
      toast: { message: MAP_PIN_CREATED_TOAST_MESSAGE, amount: 1, balance: 1 },
    });

    // Edit updates text without awarding any additional coin.
    usePlanetRewardsStore.getState().dismissToast();
    expect(await usePinStore.getState().updatePin(created!.id, 'Iced latte is ready!')).toBe(true);
    expect(usePinStore.getState().pins[0]!.text).toBe('Iced latte is ready!');
    expect(usePlanetRewardsStore.getState()).toMatchObject({ balance: 1, toast: null });

    // Delete removes immediately.
    expect(await usePinStore.getState().deletePin(created!.id)).toBe(true);
    expect(usePinStore.getState().pins).toHaveLength(0);
  });

  it('calls award_pin_created once on signed-in create, updates coin store, and never on edit', async () => {
    const scope = { spaceId: 'space-live', userId: 'user-live' };
    const rpcCalls: { name?: string; args?: Record<string, unknown> }[] = [];

    mockProxy((call) => {
      if (call.action === 'rpc') {
        rpcCalls.push({ name: call.name, args: call.args });
        if (call.name === 'get_space_coin_balance') return 20;
        if (call.name === 'award_pin_created') return [{ awarded: true, balance: 21 }];
      }
      if (call.table === 'map_pinned_notes' && call.method === 'select') {
        return [];
      }
      if (call.table === 'map_pinned_notes' && call.method === 'insert') {
        const vals = call.values!;
        const nowIso = new Date().toISOString();
        const expiresIso = new Date(Date.now() + PIN_TTL_MS).toISOString();
        return [{ ...vals, created_at: nowIso, updated_at: nowIso, expires_at: expiresIso }];
      }
      if (call.table === 'map_pinned_notes' && call.method === 'update') {
        const existing = usePinStore.getState().pins[0]!;
        return [{ ...existing, text: call.values!.text, updated_at: new Date().toISOString() }];
      }
      if (call.table === 'map_pinned_notes' && call.method === 'delete') {
        return [];
      }
      return undefined;
    });

    await usePlanetRewardsStore.getState().hydrate(scope);
    await usePinStore.getState().hydrate(scope);
    expect(usePlanetRewardsStore.getState().balance).toBe(20);

    const pin = await usePinStore.getState().createPin({ x: 14, y: 16, text: 'Meet here at 5' });
    expect(pin).not.toBeNull();
    expect(rpcCalls.filter((c) => c.name === 'award_pin_created')).toEqual([
      { name: 'award_pin_created', args: { p_space_id: 'space-live', p_pin_id: pin!.id } },
    ]);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 21,
      mode: 'remote',
      toast: { message: MAP_PIN_CREATED_TOAST_MESSAGE, amount: 1, balance: 21 },
    });

    // Editing never calls award_pin_created again.
    expect(await usePinStore.getState().updatePin(pin!.id, 'Meet here at 6')).toBe(true);
    expect(rpcCalls.filter((c) => c.name === 'award_pin_created')).toHaveLength(1);

    // Deleting removes the pin cleanly.
    expect(await usePinStore.getState().deletePin(pin!.id)).toBe(true);
    expect(usePinStore.getState().pins).toHaveLength(0);
  });

  it('forbids editing or deleting a partner pin and hides edit/delete icons for partner pins', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();

    const ownPin = makePin({
      id: 'own-pin',
      user_id: 'user-me',
      world_x: 10,
      world_y: 10,
      text: 'My note',
      expires_at: new Date(Date.now() + PIN_TTL_MS).toISOString(),
    });
    const partnerPin = makePin({
      id: 'partner-pin',
      user_id: 'user-partner',
      world_x: 10.5,
      world_y: 10,
      text: 'Partner note',
      expires_at: new Date(Date.now() + PIN_TTL_MS).toISOString(),
    });

    useWorldStore.setState({ userId: 'user-me' });
    useWorldStore.getState().setLocalPosition({ x: 10.2, y: 10, z: 0 });
    usePinStore.setState({
      mode: 'local',
      userId: 'user-me',
      pins: [ownPin, partnerPin],
      hydratedEpoch: 1,
    });

    // Store refuses editing/deleting partner pin.
    expect(await usePinStore.getState().updatePin('partner-pin', 'Hacked')).toBe(false);
    expect(await usePinStore.getState().deletePin('partner-pin')).toBe(false);
    expect(usePinStore.getState().pins.find((p) => p.id === 'partner-pin')?.text).toBe(
      'Partner note',
    );

    const mounted = await mount(createElement(MapPinsOverlay, { view: viewRef, grid }));
    try {
      const ownCard = document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="own-pin"]');
      const partnerCard = document.querySelector(
        '[data-testid="map-pin-expanded"][data-pin-id="partner-pin"]',
      );
      expect(ownCard).not.toBeNull();
      expect(partnerCard).not.toBeNull();

      expect(ownCard!.querySelector('[data-testid="map-pin-edit-button"]')).not.toBeNull();
      expect(ownCard!.querySelector('[data-testid="map-pin-delete-button"]')).not.toBeNull();
      expect(partnerCard!.querySelector('[data-testid="map-pin-edit-button"]')).toBeNull();
      expect(partnerCard!.querySelector('[data-testid="map-pin-delete-button"]')).toBeNull();

      // Inline edit flow on own pin.
      await click(ownCard!.querySelector<HTMLElement>('[data-testid="map-pin-edit-button"]'));
      const textarea = ownCard!.querySelector<HTMLTextAreaElement>('textarea');
      expect(textarea).not.toBeNull();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        setter.call(textarea!, 'Updated my note');
        textarea!.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click(ownCard!.querySelector<HTMLElement>('button[type="submit"]'));
      expect(usePinStore.getState().pins.find((p) => p.id === 'own-pin')?.text).toBe(
        'Updated my note',
      );

      // Delete button removes own pin immediately.
      await click(ownCard!.querySelector<HTMLElement>('[data-testid="map-pin-delete-button"]'));
      expect(usePinStore.getState().pins.find((p) => p.id === 'own-pin')).toBeUndefined();
    } finally {
      await mounted.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. HUD Pin Button, Placement Mode Banner, Composer & Realtime Channel
// ---------------------------------------------------------------------------

describe('HUD pin button, composer, and realtime sync', () => {
  it('renders the pin button in World tools, toggles placement banner, and cancels on Escape', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();

    const mounted = await mount(createElement(Phase23Layer, { rendererRef: viewRef, grid }));
    try {
      const pinBtn = byLabel('Pin a 24h note');
      expect(pinBtn).not.toBeNull();
      expect(pinBtn!.textContent).toContain('📌');

      await click(pinBtn);
      expect(usePinStore.getState().placementMode).toBe(true);
      expect(document.querySelector('[data-testid="pin-placement-banner"]')).not.toBeNull();

      await press('Escape');
      expect(usePinStore.getState().placementMode).toBe(false);
      expect(document.querySelector('[data-testid="pin-placement-banner"]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('submits a valid note from PinPlacementUi composer and refuses blank input', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();

    await usePinStore.getState().hydrate({ spaceId: null, userId: null });
    usePinStore.getState().enterPlacementMode();
    usePinStore.getState().setPendingPoint({ x: 11, y: 9 });

    const mounted = await mount(createElement(PinPlacementUi, { view: viewRef, grid }));
    try {
      const composer = document.querySelector('[data-testid="pin-composer"]');
      expect(composer).not.toBeNull();
      const submitBtn = composer!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      expect(submitBtn.disabled).toBe(true);

      const textarea = composer!.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        setter.call(textarea, 'Don’t forget oat milk!');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(submitBtn.disabled).toBe(false);

      await click(submitBtn);
      expect(usePinStore.getState().placementMode).toBe(false);
      expect(usePinStore.getState().pendingPoint).toBeNull();
      expect(usePinStore.getState().pins).toHaveLength(1);
      expect(usePinStore.getState().pins[0]!.text).toBe('Don’t forget oat milk!');
      expect(usePlanetRewardsStore.getState().balance).toBe(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('applies Realtime INSERT, UPDATE, and DELETE events and ignores other spaces', () => {
    const handlers: Array<(payload: Record<string, unknown>) => void> = [];
    let subscribeCb: ((status: string) => void) | undefined;
    const onSubscribed = vi.fn();
    const onPinEvent = vi.fn();

    const fakeChannel = {
      on: vi.fn((_type: string, _filter: unknown, cb: (payload: Record<string, unknown>) => void) => {
        handlers.push(cb);
        return fakeChannel;
      }),
      subscribe: vi.fn((cb: (status: string) => void) => {
        subscribeCb = cb;
        return fakeChannel;
      }),
    };
    const fakeClient = {
      channel: vi.fn(() => fakeChannel),
      removeChannel: vi.fn(),
    };

    const channel = new MapPinsRealtimeChannel({
      client: fakeClient as unknown as PinsRealtimeClient,
      spaceId: 'space-1',
      onPinEvent,
      onSubscribed,
    });
    expect(channel.getChannelName()).toBe(buildPinsChannelName('space-1'));
    channel.connect();
    subscribeCb?.('SUBSCRIBED');
    expect(channel.isSubscribed()).toBe(true);
    expect(onSubscribed).toHaveBeenCalledTimes(1);

    const pinRow = makePin({
      id: 'rt-pin-1',
      space_id: 'space-1',
      expires_at: new Date(Date.now() + PIN_TTL_MS).toISOString(),
    });
    handlers[0]!({ eventType: 'INSERT', new: pinRow });
    expect(onPinEvent).toHaveBeenCalledWith('INSERT', expect.objectContaining({ id: 'rt-pin-1' }));

    // Ignores another space.
    handlers[0]!({ eventType: 'INSERT', new: { ...pinRow, id: 'other', space_id: 'space-2' } });
    expect(onPinEvent).toHaveBeenCalledTimes(1);

    // Delivers DELETE with old.id.
    handlers[0]!({ eventType: 'DELETE', old: { id: 'rt-pin-1', space_id: 'space-1' } });
    expect(onPinEvent).toHaveBeenCalledWith('DELETE', { id: 'rt-pin-1' });

    channel.disconnect();
    expect(fakeClient.removeChannel).toHaveBeenCalledWith(fakeChannel);
  });
});
