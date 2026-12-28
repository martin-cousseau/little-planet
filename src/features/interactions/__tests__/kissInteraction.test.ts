// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { tileToWorldCenter, worldToScreen, type CameraState, type WorldPoint } from '@/engine/isoMath';
import { OfflinePartnerAi } from '@/engine/offlinePartnerAi';
import { buildWalkGrid } from '@/engine/pathfinding';
import { IsoRenderer } from '@/engine/renderer';
import type { WorldSceneState } from '@/engine/types';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
  pickPlayerAtScreenPoint,
  type HittablePlayer,
} from '@/features/inspector';
import { MOOD_LADDER, nudgeMoodLevel, useLifeStore } from '@/features/life/lifeStore';
import { button, byLabel, click, mount, press } from '@/features/shared/__tests__/dom';
import {
  CoupleRealtimeManager,
  parseInteractionPayload,
  type InteractionBroadcastPayload,
} from '@/lib/realtime/presence';
import {
  DEFAULT_OUTFIT,
  MAX_DAILY_MOOD_BOOST,
  MOOD_BOOST_COOLDOWN_MS,
  useWorldStore,
} from '@/store/worldStore';
import {
  APPROACH_TIMEOUT_MS,
  clampMenuPosition,
  computeFacingToward,
  computePairFacings,
  computeScreenUnitVector,
  drawKissBlush,
  drawKissGlowBehind,
  drawKissParticles,
  findNearestAdjacentTile,
  KISS_COOLDOWN_MS,
  KISS_DURATION_MS,
  KISS_GRACE_LOCK_MS,
  KISS_LEAN_MAX_PX,
  KissController,
  MOOD_TOAST_DURATION_MS,
  MoodBoostToast,
  oppositeDiagonal,
  PartnerActionMenu,
  sampleKissAnimation,
  type KissInteractionPayload,
} from '..';

/** In-memory Realtime hub for 2-client room broadcast tests. */
const hub = vi.hoisted(() => {
  type Handler = (message: { key?: string; payload?: unknown }) => void;
  const channels = new Map<string, Set<FakeChannel>>();

  class FakeChannel {
    handlers: [string, string, Handler][] = [];
    tracked: unknown;
    constructor(
      readonly name: string,
      readonly key: string,
    ) {}
    on(type: string, { event }: { event: string }, handler: Handler) {
      this.handlers.push([type, event, handler]);
    }
    fire(type: string, event: string, message: Parameters<Handler>[0]) {
      for (const [t, e, handler] of this.handlers) {
        if (t === type && e === event) handler(message);
      }
    }
    presenceState() {
      const peers = channels.get(this.name) ?? new Set<FakeChannel>();
      return Object.fromEntries(
        [...peers].filter((m) => m.tracked).map((m) => [m.key, [m.tracked]]),
      );
    }
    subscribe(callback: (status: string) => void) {
      let room = channels.get(this.name);
      if (!room) {
        room = new Set();
        channels.set(this.name, room);
      }
      room.add(this);
      callback('SUBSCRIBED');
    }
    track(payload: unknown) {
      this.tracked = structuredClone(payload);
    }
    send({ event, payload }: { event: string; payload: unknown }) {
      const peers = channels.get(this.name) ?? new Set<FakeChannel>();
      for (const peer of peers) {
        if (peer !== this) {
          peer.fire('broadcast', event, { payload: structuredClone(payload) });
        }
      }
    }
  }

  return {
    channels,
    FakeChannel,
    clear() {
      channels.clear();
    },
    getChannel(name: string, key: string): FakeChannel | undefined {
      const peers = channels.get(name);
      if (!peers) return undefined;
      return [...peers].find((peer) => peer.key === key);
    },
  };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    realtime: { setAuth: vi.fn() },
    channel: (name: string, { config }: { config: { presence: { key: string } } }) =>
      new hub.FakeChannel(name, config.presence.key),
    removeChannel: (channel: InstanceType<typeof hub.FakeChannel>) => {
      hub.channels.get(channel.name)?.delete(channel);
    },
  }),
}));

const SPACE_ID = 'space-test-room';
const WORLD_ID = 'world-atrium-test';
const OTHER_WORLD_ID = 'world-loft-test';
const USER_A = 'user-alpha';
const USER_B = 'user-beta';
const TODAY = '2026-06-15';

function makeFlatGrid(width: number, height: number, blocked: [number, number][] = []) {
  const heightmap = Array.from({ length: height }, () => Array.from({ length: width }, () => 0));
  for (const [bx, by] of blocked) {
    if (heightmap[by]) heightmap[by]![bx] = Number.NaN;
  }
  return buildWalkGrid(width, height, heightmap);
}

beforeEach(() => {
  hub.clear();
  useWorldStore.getState().resetStore();
  useLifeStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('Partner tap vs Self tap & PartnerActionMenu', () => {
  it('routes partner tap to PartnerActionMenu (Kiss + Profile) and self tap directly to CharacterInspectorCard', async () => {
    const camera: CameraState = { originX: 200, originY: 160, zoom: 1 };
    const players: HittablePlayer[] = [
      { isLocal: true, position: { x: 4.5, y: 4.5, z: 0 } },
      { isLocal: false, position: { x: 8.5, y: 4.5, z: 0 } },
    ];
    const selfFoot = worldToScreen({ x: 4.5, y: 4.5, z: 0 }, camera);
    const partnerFoot = worldToScreen({ x: 8.5, y: 4.5, z: 0 }, camera);

    const onKiss = vi.fn();

    function StageHarness() {
      const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
      const [inspectorTarget, setInspectorTarget] = useState<'self' | 'partner' | null>(null);

      const handleTap = (pt: { x: number; y: number }) => {
        const hit = pickPlayerAtScreenPoint(pt, players, camera);
        if (hit === 'partner') {
          setMenuAnchor({ x: pt.x, y: pt.y - 120 });
          setInspectorTarget(null);
        } else if (hit === 'self') {
          setMenuAnchor(null);
          setInspectorTarget('self');
        }
      };

      return createElement(
        'div',
        null,
        createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'tap-partner',
            onClick: () => handleTap({ x: partnerFoot.x, y: partnerFoot.y - 60 }),
          },
          'Tap Partner',
        ),
        createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'tap-self',
            onClick: () => handleTap({ x: selfFoot.x, y: selfFoot.y - 60 }),
          },
          'Tap Self',
        ),
        menuAnchor &&
          createElement(PartnerActionMenu, {
            partnerName: 'Partner',
            anchor: menuAnchor,
            onKiss: () => {
              onKiss();
              setMenuAnchor(null);
            },
            onOpenProfile: () => {
              setMenuAnchor(null);
              setInspectorTarget('partner');
            },
            onClose: () => setMenuAnchor(null),
          }),
        inspectorTarget &&
          createElement(CharacterInspectorCard, {
            viewModel: buildCharacterInspectorViewModel({
              target: inspectorTarget,
              displayName: inspectorTarget === 'self' ? 'Me' : 'Partner',
              outfit: DEFAULT_OUTFIT,
              viewerUserId: USER_A,
              partnerUserId: USER_B,
              today: TODAY,
              data: { checkins: [], goals: [], gymSessions: [] },
            }),
            onClose: () => setInspectorTarget(null),
          }),
      );
    }

    const view = await mount(createElement(StageHarness));

    // 1. Tapping partner opens frosted-glass PartnerActionMenu with Kiss + Profile (no inspector yet).
    await click(document.querySelector('[data-testid="tap-partner"]'));
    const menu = document.querySelector<HTMLElement>('[data-testid="partner-action-menu"]');
    expect(menu).not.toBeNull();
    expect(menu!.className).toContain('lp-glass-panel');
    expect(menu!.className).toContain('pointer-events-auto');
    expect(menu!.className).toContain('z-30');
    expect(button('Kiss')).not.toBeNull();
    expect(button('Profile')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // 2. Clicking Kiss fires kiss action and dismisses menu.
    await click(button('Kiss'));
    expect(onKiss).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="partner-action-menu"]')).toBeNull();

    // 3. Re-opening and clicking Profile opens CharacterInspectorCard for partner.
    await click(document.querySelector('[data-testid="tap-partner"]'));
    await click(button('Profile'));
    expect(document.querySelector('[data-testid="partner-action-menu"]')).toBeNull();
    const partnerDialog = document.querySelector('[role="dialog"]');
    expect(partnerDialog?.getAttribute('data-target')).toBe('partner');

    // Close partner profile, then tap self -> opens self CharacterInspectorCard directly.
    await press('Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click(document.querySelector('[data-testid="tap-self"]'));
    expect(document.querySelector('[data-testid="partner-action-menu"]')).toBeNull();
    const selfDialog = document.querySelector('[role="dialog"]');
    expect(selfDialog?.getAttribute('data-target')).toBe('self');

    await view.unmount();
  });

  it('dismisses PartnerActionMenu on outside tap and Escape key', async () => {
    const onClose = vi.fn();
    const view = await mount(
      createElement(PartnerActionMenu, {
        partnerName: 'Partner',
        anchor: { x: 200, y: 260 },
        onKiss: vi.fn(),
        onOpenProfile: vi.fn(),
        onClose,
      }),
    );

    await click(byLabel('Close partner actions'));
    expect(onClose).toHaveBeenCalledTimes(1);

    await press('Escape');
    expect(onClose).toHaveBeenCalledTimes(2);

    await view.unmount();
  });

  it('clamps menu position strictly inside a 393px mobile viewport and flips below near top HUD', () => {
    // Extreme left edge on 393×852 mobile
    const leftEdge = clampMenuPosition({
      anchorX: 0,
      anchorY: 300,
      viewportWidth: 393,
      viewportHeight: 852,
      menuWidth: 196,
      menuHeight: 52,
    });
    expect(leftEdge.left).toBe(12);
    expect(leftEdge.left + 196).toBeLessThanOrEqual(381);
    expect(leftEdge.placement).toBe('above');

    // Extreme right edge on 393×852 mobile
    const rightEdge = clampMenuPosition({
      anchorX: 393,
      anchorY: 300,
      viewportWidth: 393,
      viewportHeight: 852,
      menuWidth: 196,
      menuHeight: 52,
    });
    expect(rightEdge.left).toBe(393 - 12 - 196);
    expect(rightEdge.left + 196).toBeLessThanOrEqual(381);

    // Near top HUD -> flips below partner feet
    const nearTop = clampMenuPosition({
      anchorX: 196,
      anchorY: 40,
      footY: 190,
      viewportWidth: 393,
      viewportHeight: 852,
      menuWidth: 196,
      menuHeight: 52,
      safeTop: 68,
    });
    expect(nearTop.placement).toBe('below');
    expect(nearTop.top).toBe(200);

    // Respects landscape safe-area insets
    const safeInsets = clampMenuPosition({
      anchorX: 10,
      anchorY: 200,
      viewportWidth: 393,
      viewportHeight: 852,
      safeLeft: 44,
      safeRight: 44,
      edgeMargin: 12,
      menuWidth: 196,
    });
    expect(safeInsets.left).toBe(56);
  });
});

describe('Face-each-other direction math & adjacent tile selection', () => {
  it('computes exact opposite diagonal facings across all four directions and coincident tiles', () => {
    expect(computePairFacings({ x: 5, y: 5 }, { x: 6, y: 5 })).toEqual({
      fromFacing: 'SE',
      toFacing: 'NW',
    });
    expect(computePairFacings({ x: 6, y: 5 }, { x: 5, y: 5 })).toEqual({
      fromFacing: 'NW',
      toFacing: 'SE',
    });
    expect(computePairFacings({ x: 5, y: 5 }, { x: 5, y: 6 })).toEqual({
      fromFacing: 'SW',
      toFacing: 'NE',
    });
    expect(computePairFacings({ x: 5, y: 6 }, { x: 5, y: 5 })).toEqual({
      fromFacing: 'NE',
      toFacing: 'SW',
    });

    // Coincident positions still resolve to opposite facings and finite screen unit vector
    expect(computePairFacings({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({
      fromFacing: 'SE',
      toFacing: 'NW',
    });
    const unit = computeScreenUnitVector({ x: 5, y: 5, z: 0 }, { x: 5, y: 5, z: 0 });
    expect(Math.hypot(unit.ux, unit.uy)).toBeCloseTo(1, 5);
    expect(oppositeDiagonal(computeFacingToward({ x: 1, y: 1 }, { x: 2, y: 1 }))).toBe('NW');
  });

  it('prefers cardinal walkable neighbors, falls back to diagonal, and rejects cliffs', () => {
    const openGrid = makeFlatGrid(10, 10);
    const cardinal = findNearestAdjacentTile(openGrid, { x: 2.5, y: 5.5, z: 0 }, { x: 6.5, y: 5.5, z: 0 });
    expect(cardinal).not.toBeNull();
    expect(cardinal!.tile).toEqual({ x: 5, y: 5 });

    // Block all 4 cardinals around (6,5) -> should fall back to nearest diagonal
    const diagGrid = makeFlatGrid(10, 10, [
      [5, 5],
      [7, 5],
      [6, 4],
      [6, 6],
    ]);
    const diag = findNearestAdjacentTile(diagGrid, { x: 2.5, y: 5.5, z: 0 }, { x: 6.5, y: 5.5, z: 0 });
    expect(diag).not.toBeNull();
    expect(Math.abs(diag!.tile.x - 6)).toBe(1);
    expect(Math.abs(diag!.tile.y - 5)).toBe(1);
    expect(diag!.maxArrivalDist).toBe(1.5);

    // Cliff elevation mismatch (> MAX_STEP_HEIGHT) around partner -> unreachable
    const cliffMap = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => 0));
    cliffMap[3]![3] = 4; // isolated high tile
    const cliffGrid = buildWalkGrid(6, 6, cliffMap);
    const unreachable = findNearestAdjacentTile(cliffGrid, { x: 1.5, y: 3.5, z: 0 }, { x: 3.5, y: 3.5, z: 4 });
    expect(unreachable).toBeNull();
  });
});

describe('KissController state machine & OfflinePartnerAi lock', () => {
  it('runs idle -> kissing -> cooldown -> idle immediately when already adjacent', () => {
    const grid = makeFlatGrid(10, 10);
    const onBroadcastKiss = vi.fn();
    const onKissStart = vi.fn();
    const onKissComplete = vi.fn();
    const kc = new KissController({ onBroadcastKiss, onKissStart, onKissComplete });

    const localPos: WorldPoint = { x: 4.5, y: 5.5, z: 0 };
    const partnerPos: WorldPoint = { x: 5.5, y: 5.5, z: 0 };

    const req = kc.requestKiss({
      nowMs: 1000,
      wallNowMs: 50_000,
      localPos,
      partnerPos,
      localUserId: USER_A,
      partnerUserId: USER_B,
      worldId: WORLD_ID,
      grid,
    });
    expect(req).toEqual({ started: true, phase: 'kissing', cancelPath: true });
    expect(kc.getPhase()).toBe('kissing');
    expect(onBroadcastKiss).toHaveBeenCalledTimes(1);
    expect(onKissStart).toHaveBeenCalledTimes(1);

    // Mid-kiss frame locks movement, pauses offline AI, forces opposite facings, emits visuals
    const mid = kc.step({
      nowMs: 1000 + 800,
      wallNowMs: 50_800,
      localPos,
      partnerPos,
      localUserId: USER_A,
      partnerUserId: USER_B,
      worldId: WORLD_ID,
      grid,
      manualSteering: false,
      hasActivePath: false,
    });
    expect(mid.phase).toBe('kissing');
    expect(mid.lockLocalMovement).toBe(true);
    expect(mid.pauseOfflinePartner).toBe(true);
    expect(mid.localFacingOverride).toBe('SE');
    expect(mid.partnerFacingOverride).toBe('NW');
    expect(mid.localVisual).not.toBeNull();
    expect(mid.partnerVisual).not.toBeNull();
    expect(mid.worldEffect).not.toBeNull();
    // Lean vectors point toward each other (opposite signs)
    expect(mid.localVisual!.leanX).toBeGreaterThan(0);
    expect(mid.partnerVisual!.leanX).toBeCloseTo(-mid.localVisual!.leanX, 5);

    // Manual steering inside grace window does NOT cancel kiss
    const grace = kc.step({
      nowMs: 1000 + KISS_GRACE_LOCK_MS - 50,
      wallNowMs: 50_450,
      localPos,
      partnerPos,
      localUserId: USER_A,
      partnerUserId: USER_B,
      worldId: WORLD_ID,
      grid,
      manualSteering: true,
      hasActivePath: false,
    });
    expect(grace.phase).toBe('kissing');

    // Completing KISS_DURATION_MS transitions to cooldown and triggers onKissComplete once
    const done = kc.step({
      nowMs: 1000 + KISS_DURATION_MS,
      wallNowMs: 50_000 + KISS_DURATION_MS,
      localPos,
      partnerPos,
      localUserId: USER_A,
      partnerUserId: USER_B,
      worldId: WORLD_ID,
      grid,
      manualSteering: false,
      hasActivePath: false,
    });
    expect(done.phase).toBe('cooldown');
    expect(done.lockLocalMovement).toBe(false);
    expect(done.worldEffect).toBeNull();
    expect(onKissComplete).toHaveBeenCalledTimes(1);

    // Requests during cooldown are rejected
    const busy = kc.requestKiss({
      nowMs: 1000 + KISS_DURATION_MS + 500,
      wallNowMs: 52_700,
      localPos,
      partnerPos,
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
    });
    expect(busy.started).toBe(false);
    expect(busy.reason).toBe('busy');

    // After KISS_COOLDOWN_MS, returns to idle
    const cooled = kc.step({
      nowMs: 1000 + KISS_DURATION_MS + KISS_COOLDOWN_MS,
      wallNowMs: 50_000 + KISS_DURATION_MS + KISS_COOLDOWN_MS,
      localPos,
      partnerPos,
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
      manualSteering: false,
      hasActivePath: false,
    });
    expect(cooled.phase).toBe('idle');
    expect(kc.getPhase()).toBe('idle');
  });

  it('approaches distant partner, arrives into kissing, and handles manual cancel & timeout', () => {
    const grid = makeFlatGrid(12, 12);
    const onBroadcastKiss = vi.fn();
    const onBlocked = vi.fn();
    const kc = new KissController({ onBroadcastKiss, onBlocked });

    const req = kc.requestKiss({
      nowMs: 0,
      wallNowMs: 10_000,
      localPos: { x: 1.5, y: 5.5, z: 0 },
      partnerPos: { x: 6.5, y: 5.5, z: 0 },
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
    });
    expect(req.started).toBe(true);
    expect(req.phase).toBe('approaching');
    expect(req.setPath?.length).toBeGreaterThan(0);
    expect(onBroadcastKiss).not.toHaveBeenCalled();

    // Arriving at adjacent tile transitions approaching -> kissing and broadcasts
    const arrived = kc.step({
      nowMs: 900,
      wallNowMs: 10_900,
      localPos: { x: 5.5, y: 5.5, z: 0 },
      partnerPos: { x: 6.5, y: 5.5, z: 0 },
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
      manualSteering: false,
      hasActivePath: false,
    });
    expect(arrived.phase).toBe('kissing');
    expect(arrived.cancelPath).toBe(true);
    expect(onBroadcastKiss).toHaveBeenCalledTimes(1);

    // Manual steering past grace cancels without completing
    const cancelled = kc.step({
      nowMs: 900 + KISS_GRACE_LOCK_MS + 10,
      wallNowMs: 11_500,
      localPos: { x: 5.5, y: 5.5, z: 0 },
      partnerPos: { x: 6.5, y: 5.5, z: 0 },
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
      manualSteering: true,
      hasActivePath: false,
    });
    expect(cancelled.phase).toBe('idle');

    // Approach timeout fires onBlocked('timeout')
    kc.requestKiss({
      nowMs: 2000,
      wallNowMs: 12_000,
      localPos: { x: 1.5, y: 5.5, z: 0 },
      partnerPos: { x: 9.5, y: 5.5, z: 0 },
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
    });
    const timedOut = kc.step({
      nowMs: 2000 + APPROACH_TIMEOUT_MS + 10,
      wallNowMs: 20_010,
      localPos: { x: 3.5, y: 5.5, z: 0 },
      partnerPos: { x: 9.5, y: 5.5, z: 0 },
      localUserId: USER_A,
      partnerUserId: USER_B,
      grid,
      manualSteering: false,
      hasActivePath: true,
    });
    expect(timedOut.phase).toBe('idle');
    expect(onBlocked).toHaveBeenCalledWith('timeout');
  });

  it('pauses and locks facing on OfflinePartnerAi during kiss interactions', () => {
    const world = createAtriumWorld();
    const ai = new OfflinePartnerAi({
      position: { x: 22.5, y: 21.5, z: 0 },
      facing: 'SW',
      rng: () => 0.1,
    });

    ai.setPaused(true);
    ai.setFacing('NW');
    const before = ai.pose;
    for (let i = 0; i < 40; i++) {
      const stepped = ai.step(0.1, world.grid);
      expect(stepped.position).toEqual(before.position);
      expect(stepped.facing).toBe('NW');
      expect(stepped.action).toBe('idle');
    }

    ai.setPaused(false);
    // After unpausing and stepping past the calm pause, AI resumes autonomous behavior
    let resumedMove = false;
    for (let i = 0; i < 80; i++) {
      const next = ai.step(0.1, world.grid);
      if (next.position.x !== before.position.x || next.position.y !== before.position.y) {
        resumedMove = true;
        break;
      }
    }
    expect(resumedMove).toBe(true);
  });
});

describe('Canvas2D kiss animation sampler & IsoRenderer integration', () => {
  it('samples smooth lean-in, blush/halo, rising hearts/sparkles, release bounce, and reduced motion', () => {
    const start = sampleKissAnimation(0);
    const hold = sampleKissAnimation(0.45);
    const releaseBounce = sampleKissAnimation(0.87);
    const end = sampleKissAnimation(1);

    expect(start.leanAmountPx).toBe(0);
    expect(hold.leanAmountPx).toBeGreaterThanOrEqual(KISS_LEAN_MAX_PX - 1);
    expect(hold.blushAlpha).toBeGreaterThan(0.5);
    expect(hold.haloAlpha).toBeGreaterThan(0.3);
    expect(hold.particles.some((p) => p.kind === 'heart')).toBe(true);
    expect(hold.particles.some((p) => p.kind === 'sparkle')).toBe(true);

    for (const p of hold.particles) {
      expect(Number.isFinite(p.offsetX)).toBe(true);
      expect(Number.isFinite(p.offsetY)).toBe(true);
      expect(p.offsetY).toBeLessThan(0); // rises upward
      expect(p.alpha).toBeGreaterThanOrEqual(0);
      expect(p.alpha).toBeLessThanOrEqual(1);
    }

    expect(releaseBounce.bounceY).toBeGreaterThan(2);
    expect(end.leanAmountPx).toBe(0);
    expect(end.bounceY).toBeCloseTo(0, 5);
    expect(end.haloAlpha).toBe(0);
    expect(end.blushAlpha).toBe(0);

    // Reduced motion zeroes lean & bounce while keeping visible gentle hearts
    const reduced = sampleKissAnimation(0.5, true);
    expect(reduced.leanAmountPx).toBe(0);
    expect(reduced.bounceY).toBe(0);
    expect(reduced.particles.length).toBeGreaterThan(0);
    expect(reduced.haloAlpha).toBeGreaterThan(0);
  });

  it('draws kiss glow, front-only blush, and particles cleanly inside IsoRenderer', () => {
    const ctx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'round',
      setTransform: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    };

    const sample = sampleKissAnimation(0.45);
    drawKissGlowBehind(ctx as unknown as CanvasRenderingContext2D, 100, 200, sample);
    expect(ctx.createRadialGradient).toHaveBeenCalledTimes(1);

    // Blush skips back-facing NW/NE and draws for front-facing SE/SW
    ctx.ellipse.mockClear();
    drawKissBlush(ctx as unknown as CanvasRenderingContext2D, 100, 80, 'NW', 0.85);
    expect(ctx.ellipse).not.toHaveBeenCalled();
    drawKissBlush(ctx as unknown as CanvasRenderingContext2D, 100, 80, 'SE', 0.85);
    expect(ctx.ellipse).toHaveBeenCalled();

    ctx.bezierCurveTo.mockClear();
    drawKissParticles(ctx as unknown as CanvasRenderingContext2D, 100, 200, sample);
    expect(ctx.bezierCurveTo).toHaveBeenCalled();

    // Full IsoRenderer render pass with active kissVisual + kissEffect succeeds cleanly
    const scene: WorldSceneState = {
      hubId: 'grid',
      renderMode: 'modular_grid',
      gridWidth: 4,
      gridHeight: 4,
      floorHeightmap: [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      stairs: [],
      furniture: [],
      pets: [],
      players: [
        {
          id: USER_A,
          displayName: 'Me',
          isLocal: true,
          position: tileToWorldCenter(1, 1, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'idle',
          facing: 'SE',
          animPhaseOffset: 0,
          outfit: { body: 'base', skin: 'base', pants: 'base', shoes: 'base', top: 'base', hair: null },
          kissVisual: { leanX: 6, leanY: 3, bounceY: 0, blushAlpha: 0.85, haloAlpha: 0.55 },
        },
        {
          id: USER_B,
          displayName: 'Partner',
          isLocal: false,
          position: tileToWorldCenter(2, 1, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'idle',
          facing: 'NW',
          animPhaseOffset: 1.7,
          outfit: { body: 'base', skin: 'base', pants: 'base', shoes: 'base', top: 'base', hair: null },
          kissVisual: { leanX: -6, leanY: -3, bounceY: 0, blushAlpha: 0.85, haloAlpha: 0.55 },
        },
      ],
      kissEffect: {
        id: 'kiss-render-test',
        midPoint: { x: 2, y: 1.5, z: 0 },
        progress: 0.45,
        fromFacing: 'SE',
        toFacing: 'NW',
      },
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const renderer = new IsoRenderer(canvas, scene);
    renderer.resize(400, 300, 1);
    expect(() => renderer.renderFrame(100)).not.toThrow();
    renderer.destroy();
  });
});

describe('Realtime interaction sync, payload validation & deduplication', () => {
  it('validates payloads strictly, syncs kiss over the room channel, and deduplicates by id', () => {
    // Strict payload validation
    expect(parseInteractionPayload(null)).toBeNull();
    expect(parseInteractionPayload({ kind: 'hug', id: '1', fromUserId: USER_A, toUserId: USER_B, atTileX: 5, atTileY: 5, startedAt: 1 })).toBeNull();
    expect(parseInteractionPayload({ kind: 'kiss', id: '', fromUserId: USER_A, toUserId: USER_B, atTileX: 5, atTileY: 5, startedAt: 1 })).toBeNull();
    expect(parseInteractionPayload({ kind: 'kiss', id: 'k1', fromUserId: USER_A, toUserId: USER_B, atTileX: 99, atTileY: 5, startedAt: 1 })).toBeNull();
    expect(parseInteractionPayload({ kind: 'kiss', id: 'k1', fromUserId: USER_A, toUserId: USER_B, atTileX: 5, atTileY: -1, startedAt: 1 })).toBeNull();

    const receivedOnB: InteractionBroadcastPayload[] = [];
    const receivedOnOtherWorld: InteractionBroadcastPayload[] = [];

    const managerA = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: USER_A,
      displayName: 'Player',
      activity: 'idle',
      outfit: DEFAULT_OUTFIT,
      now: () => 20_000,
    });
    const managerB = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: WORLD_ID,
      userId: USER_B,
      displayName: 'Player',
      activity: 'idle',
      outfit: DEFAULT_OUTFIT,
      now: () => 20_050,
      onInteraction: (payload) => receivedOnB.push(payload),
    });
    const managerOther = new CoupleRealtimeManager({
      spaceId: SPACE_ID,
      worldId: OTHER_WORLD_ID,
      userId: 'user-gamma',
      displayName: 'Player',
      activity: 'idle',
      outfit: DEFAULT_OUTFIT,
      onInteraction: (payload) => receivedOnOtherWorld.push(payload),
    });

    const creds = {
      supabaseUrl: 'https://project.example.test',
      supabaseAnonKey: 'anon-key',
      accessToken: 'jwt-token',
    };
    managerA.connect(creds);
    managerB.connect(creds);
    managerOther.connect(creds);

    const sent = managerA.sendInteraction({
      kind: 'kiss',
      id: 'kiss-sync-1',
      toUserId: USER_B,
      atTileX: 12.5,
      atTileY: 14.5,
      startedAt: 20_000,
    });
    expect(sent).toMatchObject({
      kind: 'kiss',
      id: 'kiss-sync-1',
      fromUserId: USER_A,
      toUserId: USER_B,
      atTileX: 12.5,
      atTileY: 14.5,
      startedAt: 20_000,
      worldId: WORLD_ID,
    });
    expect(receivedOnB).toHaveLength(1);
    expect(receivedOnB[0]).toEqual(sent);
    expect(receivedOnOtherWorld).toHaveLength(0);

    // Self-sent or wrong-world forged broadcast directly on channel is dropped
    const channelB = hub.getChannel(`space:${SPACE_ID}:world:${WORLD_ID}`, USER_B)!;
    channelB.fire('broadcast', 'interaction', {
      payload: { ...sent, fromUserId: USER_B },
    });
    channelB.fire('broadcast', 'interaction', {
      payload: { ...sent, id: 'kiss-wrong-world', worldId: OTHER_WORLD_ID },
    });
    expect(receivedOnB).toHaveLength(1);

    // KissController deduplicates identical interaction id (never double-starts or re-broadcasts)
    const onStartB = vi.fn();
    const onBroadcastB = vi.fn();
    const onCompleteB = vi.fn();
    const kcB = new KissController({
      onKissStart: onStartB,
      onBroadcastKiss: onBroadcastB,
      onKissComplete: onCompleteB,
    });

    const payload: KissInteractionPayload = receivedOnB[0]!;
    expect(
      kcB.receiveRemoteInteraction(payload, {
        nowMs: 500,
        wallNowMs: 20_050,
        localUserId: USER_B,
        partnerUserId: USER_A,
      }),
    ).toBe(true);
    expect(kcB.getPhase()).toBe('kissing');
    expect(onStartB).toHaveBeenCalledTimes(1);
    expect(onBroadcastB).not.toHaveBeenCalled();

    // Duplicate delivery with same id is ignored
    expect(
      kcB.receiveRemoteInteraction(payload, {
        nowMs: 550,
        wallNowMs: 20_100,
        localUserId: USER_B,
        partnerUserId: USER_A,
      }),
    ).toBe(false);
    expect(onStartB).toHaveBeenCalledTimes(1);

    managerA.disconnect();
    managerB.disconnect();
    managerOther.disconnect();
  });
});

describe('Mood boost store, rate limiting, inspector badge & non-destructive lifeStore nudge', () => {
  it('increments, rate-limits, clamps at MAX_DAILY_MOOD_BOOST, and rolls over by date', () => {
    const store = useWorldStore.getState;

    const first = store().recordKissMoodBoost({ recipient: 'partner', nowMs: 100_000, today: TODAY });
    expect(first.boosted).toBe(true);
    expect(first.rateLimited).toBe(false);
    expect(first.recipientBoost.moodBoost).toBe(1);
    expect(first.recipientBoost.kissesReceivedToday).toBe(1);
    expect(first.recipientBoost.badge).toBe('Happy +1');
    expect(store().moodToast?.title).toBe('+Mood');

    // Within cooldown: visual kiss still tracked, moodBoost NOT spammed
    const rapid = store().recordKissMoodBoost({
      recipient: 'partner',
      nowMs: 100_000 + MOOD_BOOST_COOLDOWN_MS - 1000,
      today: TODAY,
    });
    expect(rapid.rateLimited).toBe(true);
    expect(rapid.boosted).toBe(false);
    expect(rapid.recipientBoost.kissesReceivedToday).toBe(2);
    expect(rapid.recipientBoost.moodBoost).toBe(1);

    // After cooldown: increments to 2 and upgrades badge to 'Loved'
    const second = store().recordKissMoodBoost({
      recipient: 'partner',
      nowMs: 100_000 + MOOD_BOOST_COOLDOWN_MS + 100,
      today: TODAY,
    });
    expect(second.boosted).toBe(true);
    expect(second.recipientBoost.moodBoost).toBe(2);
    expect(second.recipientBoost.badge).toBe('Loved');

    // Clamp at MAX_DAILY_MOOD_BOOST (5)
    let now = 200_000;
    for (let i = 0; i < 8; i++) {
      now += MOOD_BOOST_COOLDOWN_MS + 500;
      store().recordKissMoodBoost({ recipient: 'partner', nowMs: now, today: TODAY });
    }
    expect(store().moodBoosts.partner.moodBoost).toBe(MAX_DAILY_MOOD_BOOST);
    expect(store().moodBoosts.partner.badge).toBe('Loved');

    // Next calendar day starts fresh
    const nextDay = store().recordKissMoodBoost({
      recipient: 'partner',
      nowMs: now + MOOD_BOOST_COOLDOWN_MS + 500,
      today: '2026-06-16',
    });
    expect(nextDay.recipientBoost.moodBoost).toBe(1);
    expect(nextDay.recipientBoost.kissesReceivedToday).toBe(1);
    expect(nextDay.recipientBoost.badge).toBe('Happy +1');
  });

  it('nudges existing today check-in mood up 1 level, clamped at radiant, without creating rows', async () => {
    expect(MOOD_LADDER).toEqual(['stressed', 'low', 'tired', 'calm', 'good', 'radiant']);
    expect(nudgeMoodLevel('stressed')).toBe('low');
    expect(nudgeMoodLevel('low')).toBe('tired');
    expect(nudgeMoodLevel('tired')).toBe('calm');
    expect(nudgeMoodLevel('calm')).toBe('good');
    expect(nudgeMoodLevel('good')).toBe('radiant');
    expect(nudgeMoodLevel('radiant')).toBe('radiant');

    // No check-in today -> returns false and never inserts a row
    const noRow = await useLifeStore.getState().nudgeTodayCheckinMood(TODAY);
    expect(noRow).toBe(false);
    expect(useLifeStore.getState().checkins).toHaveLength(0);

    // Existing check-in today -> upgrades mood by 1 while preserving energy, sleep & note
    await useLifeStore.getState().saveCheckin({
      checkin_date: TODAY,
      mood: 'calm',
      energy: 4,
      sleep_hours: 7.5,
      note: 'Cozy study morning',
      shared_with_partner: true,
    });
    const nudged1 = await useLifeStore.getState().nudgeTodayCheckinMood(TODAY);
    expect(nudged1).toBe(true);
    expect(useLifeStore.getState().checkins[0]).toMatchObject({
      mood: 'good',
      energy: 4,
      sleep_hours: 7.5,
      note: 'Cozy study morning',
      shared_with_partner: true,
    });

    // Second nudge reaches 'radiant'
    const nudged2 = await useLifeStore.getState().nudgeTodayCheckinMood(TODAY);
    expect(nudged2).toBe(true);
    expect(useLifeStore.getState().checkins[0]?.mood).toBe('radiant');

    // Already at max 'radiant' -> no-op returns false
    const clamped = await useLifeStore.getState().nudgeTodayCheckinMood(TODAY);
    expect(clamped).toBe(false);
    expect(useLifeStore.getState().checkins[0]?.mood).toBe('radiant');
  });

  it('renders MoodBoostToast and CharacterInspectorCard Loved / Happy +1 badges', async () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const toastView = await mount(
      createElement(MoodBoostToast, {
        toast: { id: 'toast-1', title: '+Mood', subtitle: 'Loved · Mood boosted', createdAt: 1 },
        onDismiss,
      }),
    );

    const toastEl = document.querySelector('[data-testid="mood-boost-toast"]');
    expect(toastEl?.textContent).toContain('+Mood');
    expect(toastEl?.textContent).toContain('Loved · Mood boosted');

    await act(async () => {
      vi.advanceTimersByTime(MOOD_TOAST_DURATION_MS + 50);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await toastView.unmount();

    vi.useRealTimers();

    // CharacterInspectorCard displays moodBoost badge even when no check-in exists yet
    const vm = buildCharacterInspectorViewModel({
      target: 'partner',
      displayName: 'Partner',
      outfit: DEFAULT_OUTFIT,
      viewerUserId: USER_A,
      partnerUserId: USER_B,
      today: TODAY,
      data: { checkins: [], goals: [], gymSessions: [] },
    });
    const cardView = await mount(
      createElement(CharacterInspectorCard, {
        viewModel: {
          ...vm,
          moodBoost: { moodBoost: 2, kissesReceivedToday: 3, badge: 'Loved' },
        },
        onClose: vi.fn(),
      }),
    );

    const badge = document.querySelector('[data-testid="inspector-mood-boost"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain('Loved');
    expect(badge?.textContent).toContain('3 kisses');
    await cardView.unmount();
  });
});
