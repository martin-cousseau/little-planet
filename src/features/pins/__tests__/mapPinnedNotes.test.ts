import { readFileSync } from 'node:fs';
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
import { EspressoHud } from '@/hud/EspressoHud';
import { MailIcon, PinIcon } from '@/hud/icons';
import { PinHudButton } from '../PinHudButton';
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
  type PinStoreApi,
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

    // Initial seed: player is already next to `nearPin` — expands silently, zero sound triggers.
    let state = createInitialExpansionSnapshot();
    let res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 10.5, y: 10 },
    });
    state = res.snapshot;
    expect(state.expandedIds.has('near')).toBe(true);
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Player walks towards `farPin` but stays outside 1.4 tiles (dist = 3.0).
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 17.0, y: 10 },
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Still outside the halved expand radius (dist = 2.6 > 1.4): stays collapsed.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 17.4, y: 10 },
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Crosses inside expand radius (dist = 1.2 < 1.4): unwraps ONCE.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 18.8, y: 10 },
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(true);
    expect(res.newlyExpandedIds).toEqual(['far']);

    // Multiple frames inside radius or within hysteresis band (1.4..1.7): stays open, never replays.
    for (const x of [18.9, 18.55, 18.35, 18.7, 18.3]) {
      const dist = Math.abs(20 - x);
      expect(dist).toBeLessThanOrEqual(PIN_COLLAPSE_RADIUS);
      res = stepPinExpansionState(state, {
        pins,
        playerPos: { x, y: 10 },
      });
      state = res.snapshot;
      expect(state.expandedIds.has('far')).toBe(true);
      expect(res.newlyExpandedIds).toEqual([]);
    }

    // Walks past hysteresis collapse radius (dist = 1.8 > 1.7): collapses cleanly.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 18.2, y: 10 },
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(false);
    expect(res.newlyExpandedIds).toEqual([]);

    // Re-entering (< 1.4) triggers unwrap again ONCE.
    res = stepPinExpansionState(state, {
      pins,
      playerPos: { x: 18.8, y: 10 },
    });
    state = res.snapshot;
    expect(state.expandedIds.has('far')).toBe(true);
    expect(res.newlyExpandedIds).toEqual(['far']);
    expect(PIN_EXPAND_RADIUS).toBe(1.4);
    expect(PIN_COLLAPSE_RADIUS).toBe(1.7);
    expect(PIN_EXPAND_RADIUS).toBeLessThan(PIN_COLLAPSE_RADIUS);
  });

  it('plays pin.unwrap in MapPinsOverlay once per proximity enter, never on tap, and never on initial load', async () => {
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

      // Old radius would have opened here (dist = 2.0), halved radius keeps it collapsed.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 13.0, y: 5, z: 0 });
      });
      expect(playSpy).not.toHaveBeenCalledWith('pin.unwrap');
      expect(document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]')).not.toBeNull();

      // Clicking / tapping a collapsed pin does NOT open it and does not capture the tap.
      const collapsed = document.querySelector<HTMLElement>(
        '[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]',
      );
      expect(collapsed).not.toBeNull();
      expect(collapsed!.tagName).not.toBe('BUTTON');
      expect(collapsed!.className).toContain('pointer-events-none');
      await click(collapsed);
      await act(async () => {
        collapsed!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        collapsed!.dispatchEvent(new Event('pointerup', { bubbles: true }));
      });
      expect(playSpy).not.toHaveBeenCalledWith('pin.unwrap');
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).toBeNull();
      expect(document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]')).not.toBeNull();

      // Walk within 1.4 tiles (dist = 1.2) -> expands and fires pin.unwrap ONCE.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 13.8, y: 5, z: 0 });
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playSpy).toHaveBeenCalledWith('pin.unwrap');
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).not.toBeNull();

      // Hover in hysteresis zone (dist = 1.55) -> stays expanded, still only 1 call.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 13.45, y: 5, z: 0 });
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).not.toBeNull();

      // Walk past 1.7 (dist = 1.8) -> closes cleanly.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 13.2, y: 5, z: 0 });
      });
      expect(document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).toBeNull();

      // Tapping the collapsed pin again still does not reopen it.
      await click(
        document.querySelector<HTMLElement>('[data-testid="map-pin-collapsed"][data-pin-id="pin-far"]'),
      );
      expect(document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-far"]')).toBeNull();
      expect(playSpy).toHaveBeenCalledTimes(1);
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
  it('renders the SVG pin button directly above Mood, toggles placement banner, and cancels on Escape', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();

    const layer = await mount(createElement(Phase23Layer, { rendererRef: viewRef, grid }));
    const mounted = await mount(createElement(EspressoHud));
    try {
      // Removed from the left World tools rail.
      const rail = document.querySelector('nav[aria-label="World tools"]');
      expect(rail).not.toBeNull();
      expect(rail!.querySelector('[data-testid="pin-note-button"]')).toBeNull();

      const pinBtn = byLabel('Pin a 24h note');
      expect(pinBtn).not.toBeNull();
      const moodBtn = document.querySelector<HTMLElement>('[data-testid="quick-mood-button"]');
      expect(moodBtn).not.toBeNull();
      // Same corner stack, directly above the Mood button, same glass pill style and size.
      const stack = document.querySelector('[data-testid="corner-action-stack"]');
      expect(stack).not.toBeNull();
      expect(stack!.contains(pinBtn)).toBe(true);
      expect(pinBtn!.nextElementSibling).toBe(moodBtn);
      for (const cls of ['lp-glass-pill', 'h-12', 'w-12', 'rounded-full']) {
        expect(pinBtn!.className).toContain(cls);
        expect(moodBtn!.className).toContain(cls);
      }
      // Icon family SVG, no emoji.
      expect(pinBtn!.querySelector('svg')).not.toBeNull();
      expect(pinBtn!.textContent).not.toContain('📌');

      await click(pinBtn);
      expect(usePinStore.getState().placementMode).toBe(true);
      expect(document.querySelector('[data-testid="pin-placement-banner"]')).not.toBeNull();

      await press('Escape');
      expect(usePinStore.getState().placementMode).toBe(false);
      expect(document.querySelector('[data-testid="pin-placement-banner"]')).toBeNull();
    } finally {
      await mounted.unmount();
      await layer.unmount();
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

// ---------------------------------------------------------------------------
// 5. Proximity-only polish: SVG icons instead of emojis (LIT-120)
// ---------------------------------------------------------------------------

describe('pin icons use the app SVG icon family', () => {
  it('renders SVG pin, pencil and trash icons on map markers and cards with zero emojis', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();
    const expires_at = new Date(Date.now() + PIN_TTL_MS).toISOString();

    useWorldStore.setState({ userId: 'user-me' });
    useWorldStore.getState().setLocalPosition({ x: 10, y: 10, z: 0 });
    usePinStore.setState({
      mode: 'local',
      userId: 'user-me',
      pins: [
        makePin({ id: 'own-pin', user_id: 'user-me', world_x: 10, world_y: 10, expires_at }),
        makePin({ id: 'far-pin', user_id: 'user-me', world_x: 20, world_y: 20, expires_at }),
      ],
      hydratedEpoch: 1,
      pendingPoint: { x: 12, y: 12 },
    });

    const mounted = await mount(createElement(MapPinsOverlay, { view: viewRef, grid }));
    try {
      const collapsed = document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="far-pin"]');
      expect(collapsed).not.toBeNull();
      expect(collapsed!.querySelector('svg')).not.toBeNull();

      const preview = document.querySelector('[data-testid="map-pin-preview"]');
      expect(preview).not.toBeNull();
      expect(preview!.querySelector('svg')).not.toBeNull();

      const card = document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="own-pin"]');
      expect(card).not.toBeNull();
      expect(card!.querySelector('[data-testid="map-pin-card-icon"] svg')).not.toBeNull();
      expect(card!.querySelector('[data-testid="map-pin-edit-button"] svg')).not.toBeNull();
      expect(card!.querySelector('[data-testid="map-pin-delete-button"] svg')).not.toBeNull();

      const world = document.querySelector('[data-testid="map-pins-world"]')!;
      for (const emoji of ['📌', '✏', '🗑']) {
        expect(world.textContent ?? '').not.toContain(emoji);
      }
    } finally {
      await mounted.unmount();
    }
  });

  it('uses a mail SVG for collapsed map markers and placement previews while keeping the HUD pin SVG', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();
    const expires_at = new Date(Date.now() + PIN_TTL_MS).toISOString();

    useWorldStore.setState({ userId: 'user-me' });
    useWorldStore.getState().setLocalPosition({ x: 10, y: 10, z: 0 });
    usePinStore.setState({
      mode: 'local',
      userId: 'user-me',
      pins: [makePin({ id: 'far-pin', user_id: 'user-me', world_x: 20, world_y: 20, expires_at })],
      hydratedEpoch: 1,
      pendingPoint: { x: 12, y: 12 },
    });

    const mounted = await mount(
      createElement(
        'div',
        null,
        createElement(PinHudButton),
        createElement(MapPinsOverlay, { view: viewRef, grid }),
        createElement('div', { 'data-testid': 'reference-pin' }, createElement(PinIcon, { size: 20 })),
        createElement('div', { 'data-testid': 'reference-mail' }, createElement(MailIcon, { size: 16 })),
      ),
    );
    try {
      const pinSvg = document.querySelector('[data-testid="reference-pin"] svg')!;
      const mailSvg = document.querySelector('[data-testid="reference-mail"] svg')!;
      expect(pinSvg).not.toBeNull();
      expect(mailSvg).not.toBeNull();
      expect(mailSvg.querySelector('rect')).not.toBeNull();
      expect(mailSvg.innerHTML).not.toBe(pinSvg.innerHTML);

      const hud = document.querySelector('[data-testid="pin-note-button"]')!;
      const collapsed = document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="far-pin"]')!;
      const preview = document.querySelector('[data-testid="map-pin-preview"]')!;
      const cases = [
        { element: hud, expected: pinSvg, size: 20 },
        { element: collapsed, expected: mailSvg, size: 16 },
        { element: preview, expected: mailSvg, size: 18 },
      ];
      for (const { element, expected, size } of cases) {
        expect(element).not.toBeNull();
        const svgs = element.querySelectorAll('svg');
        expect(svgs).toHaveLength(1);
        const svg = svgs[0]!;
        expect(svg.innerHTML).toBe(expected.innerHTML);
        expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
        expect(svg.getAttribute('fill')).toBe('none');
        expect(svg.getAttribute('stroke')).toBe('currentColor');
        expect(Number(svg.getAttribute('stroke-width'))).toBeCloseTo((1.3 * 24) / size);
        expect(element.textContent ?? '').toBe('');
        expect(element.textContent ?? '').not.toMatch(/\p{Extended_Pictographic}/u);
      }
    } finally {
      await mounted.unmount();
    }
  });

  it('uses the SVG pin icon in the placement banner and composer', async () => {
    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();

    usePinStore.getState().enterPlacementMode();
    const bannerMount = await mount(createElement(PinPlacementUi, { view: viewRef, grid }));
    try {
      const banner = document.querySelector('[data-testid="pin-placement-banner"]');
      expect(banner).not.toBeNull();
      expect(banner!.querySelector('svg')).not.toBeNull();
      expect(banner!.textContent ?? '').not.toContain('📌');
    } finally {
      await bannerMount.unmount();
    }

    usePinStore.getState().enterPlacementMode();
    usePinStore.getState().setPendingPoint({ x: 11, y: 9 });
    const composerMount = await mount(createElement(PinPlacementUi, { view: viewRef, grid }));
    try {
      const composer = document.querySelector('[data-testid="pin-composer"]');
      expect(composer).not.toBeNull();
      expect(composer!.querySelector('svg')).not.toBeNull();
      expect(composer!.textContent ?? '').not.toContain('📌');
    } finally {
      await composerMount.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Cross-user visibility & live sync for every space member (LIT-121)
// ---------------------------------------------------------------------------

function makeFakeApi(rows: MapPinnedNote[]) {
  const listCalls: Array<{ spaceId: string; nowIso: string }> = [];
  const api: PinStoreApi = {
    async list(spaceId, nowIso) {
      listCalls.push({ spaceId, nowIso });
      return rows.filter((row) => row.space_id === spaceId);
    },
    async insert() {
      return null;
    },
    async updateText() {
      return null;
    },
    async remove() {},
  };
  return { api, listCalls };
}

describe('pinned notes are visible to all space members and sync live', () => {
  it('loads pins authored by other members on hydrate (space-scoped, never author-scoped)', async () => {
    const expires_at = new Date(Date.now() + PIN_TTL_MS).toISOString();
    const pinByA = makePin({
      id: 'pin-by-a',
      space_id: 'space-shared',
      user_id: 'user-a',
      world_x: 10,
      world_y: 10,
      text: 'From A',
      expires_at,
    });
    const { api, listCalls } = makeFakeApi([pinByA]);
    const storeB = createPinStore({ api, awardPinCreated: async () => ({ awarded: true, balance: 1 }) });
    try {
      await storeB.getState().hydrate({ spaceId: 'space-shared', userId: 'user-b' });
      expect(storeB.getState().mode).toBe('remote');
      expect(listCalls).toHaveLength(1);
      expect(listCalls[0]!.spaceId).toBe('space-shared');
      expect(storeB.getState().pins.map((pin) => pin.id)).toEqual(['pin-by-a']);
      expect(storeB.getState().pins[0]!.user_id).toBe('user-a');
    } finally {
      storeB.getState().reset();
    }

    // The default Supabase list query filters by space_id + expiry only, never by user_id.
    const storeSource = readFileSync('src/features/pins/pinStore.ts', 'utf8');
    const listBody = storeSource.slice(
      storeSource.indexOf('async list(spaceId, nowIso)'),
      storeSource.indexOf('async insert(pin)'),
    );
    expect(listBody).toContain("column: 'space_id'");
    expect(listBody).toContain("column: 'expires_at'");
    expect(listBody).not.toContain('user_id');
  });

  it('syncs a pin created by user A live via Realtime to user B and renders it without edit/delete', async () => {
    const expires_at = new Date(Date.now() + PIN_TTL_MS).toISOString();
    // User B starts with an empty space.
    const { api } = makeFakeApi([]);
    const storeB = createPinStore({ api, awardPinCreated: async () => ({ awarded: true, balance: 1 }) });
    await storeB.getState().hydrate({ spaceId: 'space-shared', userId: 'user-b' });
    expect(storeB.getState().pins).toHaveLength(0);

    // Realtime channel for B receives A's INSERT (space_id filter, any author).
    const handlers: Array<(payload: Record<string, unknown>) => void> = [];
    let subscriptionFilter: Record<string, unknown> | undefined;
    const fakeChannel = {
      on: vi.fn((_type: string, filter: Record<string, unknown>, cb: (payload: Record<string, unknown>) => void) => {
        subscriptionFilter = filter;
        handlers.push(cb);
        return fakeChannel;
      }),
      subscribe: vi.fn((cb: (status: string) => void) => {
        cb('SUBSCRIBED');
        return fakeChannel;
      }),
    };
    const channel = new MapPinsRealtimeChannel({
      client: { channel: vi.fn(() => fakeChannel), removeChannel: vi.fn() } as unknown as PinsRealtimeClient,
      spaceId: 'space-shared',
      onPinEvent: (eventType, row) => storeB.getState().applyRealtimeEvent(eventType, row),
    });
    channel.connect();
    expect(subscriptionFilter).toMatchObject({
      event: '*',
      schema: 'public',
      table: 'map_pinned_notes',
      filter: 'space_id=eq.space-shared',
    });

    const pinByA = makePin({
      id: 'pin-live-a',
      space_id: 'space-shared',
      user_id: 'user-a',
      world_x: 10,
      world_y: 10,
      text: 'Live from A',
      expires_at,
    });

    const viewRef = createRef<WorldView | null>();
    viewRef.current = makeStubView();
    const grid = makeStubGrid();
    useWorldStore.setState({ userId: 'user-b' });
    useWorldStore.getState().setLocalPosition({ x: 10.3, y: 10, z: 0 });
    usePinStore.setState({ mode: 'remote', spaceId: 'space-shared', userId: 'user-b', pins: [], hydratedEpoch: 1 });

    const mounted = await mount(createElement(MapPinsOverlay, { view: viewRef, grid }));
    try {
      expect(document.querySelector('[data-pin-id="pin-live-a"]')).toBeNull();

      await act(async () => {
        handlers[0]!({ eventType: 'INSERT', new: pinByA });
      });
      expect(storeB.getState().pins.map((pin) => pin.id)).toEqual(['pin-live-a']);

      // Mirror B's store into the rendered overlay store (the app uses the singleton).
      await act(async () => {
        usePinStore.setState({ pins: storeB.getState().pins });
      });
      // B stands within 1.4 tiles, so A's pin unwraps on proximity like an own pin.
      const card = document.querySelector('[data-testid="map-pin-expanded"][data-pin-id="pin-live-a"]');
      expect(card).not.toBeNull();
      expect(card!.textContent).toContain('Live from A');
      expect(card!.querySelector('[data-testid="map-pin-edit-button"]')).toBeNull();
      expect(card!.querySelector('[data-testid="map-pin-delete-button"]')).toBeNull();

      // Walking away folds A's pin back to the small marker for B.
      await act(async () => {
        useWorldStore.getState().setLocalPosition({ x: 12.5, y: 10, z: 0 });
      });
      expect(document.querySelector('[data-testid="map-pin-collapsed"][data-pin-id="pin-live-a"]')).not.toBeNull();

      // A's edit and delete propagate to B as well.
      await act(async () => {
        handlers[0]!({ eventType: 'UPDATE', new: { ...pinByA, text: 'Edited by A' } });
      });
      expect(storeB.getState().pins[0]!.text).toBe('Edited by A');
      await act(async () => {
        handlers[0]!({ eventType: 'DELETE', old: { id: 'pin-live-a', space_id: 'space-shared' } });
      });
      expect(storeB.getState().pins).toHaveLength(0);
      await act(async () => {
        usePinStore.setState({ pins: storeB.getState().pins });
      });
      expect(document.querySelector('[data-pin-id="pin-live-a"]')).toBeNull();
    } finally {
      await mounted.unmount();
      channel.disconnect();
      storeB.getState().reset();
    }
  });

  it('recovers partner pins missed by Realtime through the refresh fallback', async () => {
    const expires_at = new Date(Date.now() + PIN_TTL_MS).toISOString();
    const rows: MapPinnedNote[] = [];
    const { api } = makeFakeApi(rows);
    const storeB = createPinStore({ api, awardPinCreated: async () => ({ awarded: true, balance: 1 }) });
    try {
      await storeB.getState().hydrate({ spaceId: 'space-shared', userId: 'user-b' });
      expect(storeB.getState().pins).toHaveLength(0);
      rows.push(
        makePin({ id: 'pin-missed-a', space_id: 'space-shared', user_id: 'user-a', expires_at }),
      );
      await storeB.getState().refresh();
      expect(storeB.getState().pins.map((pin) => pin.id)).toEqual(['pin-missed-a']);
    } finally {
      storeB.getState().reset();
    }
  });
});
