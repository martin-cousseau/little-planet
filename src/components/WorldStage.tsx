'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createAtriumWorld, type AtriumArt } from '@/engine/atriumWorld';
import { UnifiedMovementController } from '@/engine/input/stickController';
import type { ScreenPoint, WorldPoint } from '@/engine/isoMath';
import { OfflinePartnerAi } from '@/engine/offlinePartnerAi';
import { resolveNb3Presentation } from '@/engine/paperDoll';
import { findPath } from '@/engine/pathfinding';
import { PetSimulationController } from '@/engine/petSimController';
import { IsoRenderer } from '@/engine/renderer';
import type { Direction8, FurniturePlacement, PlayerEntity, SpeechAnchor } from '@/engine/types';
import { useBuildStore } from '@/features/build/buildStore';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import {
  CharacterInspectorCard,
  createLoadingInspectorViewModel,
  loadCharacterInspectorData,
  pickPlayerAtScreenPoint,
  type CharacterInspectorViewModel,
  type HittablePlayer,
  type InspectorTarget,
} from '@/features/inspector';
import { useFeatureUi } from '@/features/shared/featureUi';
import { PetDeathOverlay, type PetDeathOverlayHandle } from '@/features/pets/PetDeathOverlay';
import { usePetStore } from '@/features/pets/petStore';
import { Phase23Layer } from '@/features/Phase23Layer';
import { EspressoHud } from '@/hud/EspressoHud';
import { SpeechBubbleOverlay } from '@/hud/SpeechBubbleOverlay';
import { createCoupleSync } from '@/lib/coupleSync';
import { audioEngine, FootstepDriver, PetSoundController } from '@/lib/audio';
import { toEngineOutfit } from '@/lib/outfitAdapter';
import { toEngineAction, toEngineFacing, toRealtimeDirection } from '@/lib/poseAdapter';
import type { EmoteId, PlayerAction } from '@/lib/realtime/interpolation';
import { MOVE_MIN_INTERVAL_MS } from '@/lib/realtime/presence';
import { RequestError, type WorldPlacement } from '@/lib/supabase/client';
import { LOCAL_PLAYER_LABEL, useWorldStore } from '@/store/worldStore';
import { TouchStickOverlay } from './TouchStickOverlay';
import { useCoupleRealtime } from './useCoupleRealtime';

/** A tab that was in the background must not walk the missed time in one step. */
const MAX_STEP_SECONDS = 0.1;
const EMOTE_POSE_MS = 1600;
const NOTICE_MS = 5000;

/** The player as simulated on every frame. The store gets a copy at 12 Hz. */
interface LocalMotion {
  position: WorldPoint;
  facing: Direction8;
  emote: { action: PlayerAction; until: number } | null;
}

interface Anchors {
  local?: ScreenPoint;
  partner?: ScreenPoint;
}

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('input, textarea, select') !== null;
}

function AnchoredBubbles({ anchors }: { anchors: StoreApi<Anchors> }) {
  const { local, partner } = useStore(anchors);
  return <SpeechBubbleOverlay localScreenPos={local} partnerScreenPos={partner} />;
}

/** Follows the avatars only while somebody is talking. */
function SpeechLayer({ anchors }: { anchors: StoreApi<Anchors> }) {
  const talking = useWorldStore((state) => state.bubbles.length > 0);
  return talking ? <AnchoredBubbles anchors={anchors} /> : null;
}

/** Keeps an open inspector card synced with live outfit, presentation, name & presence changes. */
function LiveCharacterInspector({
  target,
  viewModel,
  onClose,
  onEditAvatar,
  onOpenLifeHub,
}: {
  target: InspectorTarget;
  viewModel: CharacterInspectorViewModel;
  onClose: () => void;
  onEditAvatar: () => void;
  onOpenLifeHub: () => void;
}) {
  const self = target === 'self';
  const liveOutfit = useWorldStore((state) =>
    self ? state.localPlayer.outfit : state.partner.outfit,
  );
  const liveDisplayName = useWorldStore((state) =>
    self ? LOCAL_PLAYER_LABEL : state.partnerNickname,
  );
  const liveOnline = useWorldStore((state) =>
    self ? (state.spaceId ? true : null) : state.partnerUserId ? state.partner.online : null,
  );

  const liveViewModel = useMemo<CharacterInspectorViewModel>(
    () => ({
      ...viewModel,
      identity: {
        ...viewModel.identity,
        displayName: liveDisplayName,
        online: liveOnline,
        presentation: resolveNb3Presentation(liveOutfit),
        outfit: liveOutfit,
      },
    }),
    [liveDisplayName, liveOnline, liveOutfit, viewModel],
  );

  return (
    <div className="pointer-events-auto">
      <CharacterInspectorCard
        viewModel={liveViewModel}
        onClose={onClose}
        onEditAvatar={onEditAvatar}
        onOpenLifeHub={onOpenLifeHub}
      />
    </div>
  );
}

export interface WorldStageProps {
  art?: AtriumArt;
  outfitRev?: number;
  onSessionExpired?: () => void;
}

/** The playable world: canvas, movement, speech and HUD. Reads the session from the store. */
export function WorldStage({ art, outfitRev = 0, onSessionExpired }: WorldStageProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<IsoRenderer | null>(null);
  const petSimRef = useRef<PetSimulationController | null>(null);
  const deathOverlayRef = useRef<PetDeathOverlayHandle | null>(null);
  const localRef = useRef<LocalMotion | null>(null);
  const partnerPosRef = useRef<WorldPoint | null>(null);
  /** The players as drawn on the last frame, for tap hit testing. */
  const playersRef = useRef<readonly HittablePlayer[]>([]);
  /** Bumped whenever the open card changes, so a late load cannot land on another card. */
  const inspectorRequestRef = useRef(0);
  const [inspector, setInspector] = useState<{
    target: InspectorTarget;
    viewModel: CharacterInspectorViewModel;
  } | null>(null);
  const [world] = useState(() => createAtriumWorld(art));
  const [controller] = useState(() => new UnifiedMovementController());
  const [anchors] = useState(() => createStore<Anchors>(() => ({})));
  const [notice, setNotice] = useState<string | null>(null);
  const signedIn = useWorldStore((state) => state.spaceId !== null);
  const { manager, motion } = useCoupleRealtime(outfitRev, onSessionExpired);

  const sync = useMemo(
    () =>
      createCoupleSync({
        channel: () => manager.current,
        onError: (message, error) => {
          if (error instanceof RequestError && error.status === 401) onSessionExpired?.();
          else setNotice(message);
        },
      }),
    [manager, onSessionExpired],
  );

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // Audio starts on the first tap or key press (iOS needs a gesture to unlock it).
  useEffect(() => audioEngine.installUnlockListeners(), []);

  // A key held down while a text field takes focus would keep the avatar walking.
  useEffect(() => {
    function onFocusIn(event: FocusEvent) {
      if (isEditable(event.target)) controller.releaseKeys();
    }
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [controller]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    if (!wrapper || !canvas) return;
    const store = useWorldStore.getState;
    const start = store().localPlayer;
    const local: LocalMotion = {
      position: { x: start.x, y: start.y, z: start.z },
      facing: toEngineFacing(start.dir),
      emote: null,
    };
    localRef.current = local;

    const initialPartner = store().partner;
    const offlinePartner = new OfflinePartnerAi({
      position: { x: initialPartner.x, y: initialPartner.y, z: initialPartner.z },
      facing: toEngineFacing(initialPartner.dir),
    });
    partnerPosRef.current = { x: initialPartner.x, y: initialPartner.y, z: initialPartner.z };

    const footsteps = new FootstepDriver(audioEngine);
    const petSounds = new PetSoundController(audioEngine);

    const initialPetStore = usePetStore.getState();
    const petSim = new PetSimulationController({
      baseGrid: world.grid,
      onRemovePet: (id) => usePetStore.getState().removePet(id),
      onCompleteDeath: (id) => usePetStore.getState().completePetDeath(id),
      onClaimNeglect: (id, pos) => void usePetStore.getState().claimNeglectDeath(id, pos),
      onSyncVitals: (id, vitals) => usePetStore.getState().setVitals(id, vitals),
      onDeathStagesChange: (stages) => {
        deathOverlayRef.current?.setDeathStages(stages);
        audioEngine.reaper.sync(stages);
      },
      onPetSound: (event) => petSounds.handleCareEvent(event, local.position, rendererRef.current?.camera.zoom),
      initialCallId: initialPetStore.call?.id,
      initialReaperId: initialPetStore.reaperTrigger?.id,
    });
    petSimRef.current = petSim;
    usePetStore.getState().registerPositionReader((id) => petSim.getPetPosition(id));

    const entity = (
      id: string,
      isLocal: boolean,
      pose: Pick<PlayerEntity, 'position' | 'facing' | 'action'>,
    ): PlayerEntity => ({
      ...pose,
      id,
      isLocal,
      displayName: isLocal ? LOCAL_PLAYER_LABEL : store().partnerNickname,
      velocity: { vx: 0, vy: 0 },
      outfit: toEngineOutfit((isLocal ? store().localPlayer : store().partner).outfit),
      animPhaseOffset: isLocal ? 0 : 1.7,
    });

    function partnerEntity(now: number, dt: number): PlayerEntity | null {
      const { partner, spaceId, partnerUserId } = store();
      // Nobody has joined this space yet.
      if (spaceId && !partnerUserId) {
        partnerPosRef.current = null;
        return null;
      }
      if (partner.online) {
        const pose = motion.current.sample(now) ?? partner;
        const position = { x: pose.x, y: pose.y, z: pose.z };
        const facing = toEngineFacing(pose.dir);
        offlinePartner.syncFromOnline({ position, facing });
        partnerPosRef.current = position;
        return entity(partner.id, false, {
          position,
          facing,
          action: toEngineAction(pose.action),
        });
      }
      // Offline partner wanders and naps independently of local player input.
      const ai = offlinePartner.step(dt, world.grid);
      partnerPosRef.current = ai.position;
      return entity(partner.id, false, {
        position: ai.position,
        facing: ai.facing,
        action: ai.action,
      });
    }

    function placeBubbles(list: SpeechAnchor[]) {
      const next: Anchors = {};
      for (const anchor of list) {
        next[anchor.isLocal ? 'local' : 'partner'] = {
          x: Math.round(anchor.screenX),
          y: Math.round(anchor.screenY),
        };
      }
      const old = anchors.getState();
      const same = (a?: ScreenPoint, b?: ScreenPoint) => a?.x === b?.x && a?.y === b?.y;
      if (!same(old.local, next.local) || !same(old.partner, next.partner)) {
        anchors.setState(next, true);
      }
    }

    const localEntity = (action: PlayerAction) =>
      entity(store().localPlayer.id, true, {
        position: local.position,
        facing: local.facing,
        action: toEngineAction(action),
      });

    let lastPlacementsRef: readonly WorldPlacement[] | null = null;
    let lastHiddenPlacementId: string | null = null;
    let cachedFurniture: FurniturePlacement[] = [];

    function syncFurniture(): FurniturePlacement[] {
      const { placements, hiddenPlacementId } = useBuildStore.getState();
      if (placements !== lastPlacementsRef || hiddenPlacementId !== lastHiddenPlacementId) {
        lastPlacementsRef = placements;
        lastHiddenPlacementId = hiddenPlacementId;
        cachedFurniture = toEngineFurniture(placements, hiddenPlacementId);
      }
      return cachedFurniture;
    }

    const renderer = new IsoRenderer(
      canvas,
      { ...world.scene, furniture: syncFurniture(), players: [localEntity('idle')], pets: [] },
      {
        gestureTarget: wrapper,
        onSpeechAnchors: placeBubbles,
        onPetAnchors: (list) => deathOverlayRef.current?.updateAnchors(list),
      },
    );
    rendererRef.current = renderer;

    let raf = 0;
    let previous: number | undefined;
    let published = 0;

    function publish(action: PlayerAction, partner: PlayerEntity | null, now: number) {
      const pose = { ...local.position, dir: toRealtimeDirection(local.facing), action };
      // The manager limits itself to 12 Hz and always sends the final pose.
      manager.current?.sendMove(pose);
      if (now - published < MOVE_MIN_INTERVAL_MS) return;
      published = now;
      const { localPlayer, partner: known, setLocalPosition, setPartnerPose } = store();
      const moved = (a: WorldPoint, b: WorldPoint) => a.x !== b.x || a.y !== b.y || a.z !== b.z;
      if (moved(pose, localPlayer) || pose.dir !== localPlayer.dir || action !== localPlayer.action) {
        setLocalPosition(pose);
      }
      if (known.online && partner && moved(partner.position, known)) {
        const remote = motion.current.sample(Date.now());
        if (remote) setPartnerPose(remote);
      }
    }

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(MAX_STEP_SECONDS, Math.max(0, now - (previous ?? now)) / 1000);
      previous = now;

      const step = controller.step(local.position, dt, world.grid, local.facing);
      const { source } = controller.input;
      // Pushing against a wall still turns the avatar towards it.
      const steering = source === 'keyboard' || source === 'touch';
      const moving =
        step.position.x !== local.position.x || step.position.y !== local.position.y;
      local.position = step.position;
      if (moving || steering) local.facing = step.facing;
      if (local.emote && (moving || now >= local.emote.until)) local.emote = null;
      const action = moving ? 'walk' : (local.emote?.action ?? 'idle');

      const wallNow = Date.now();
      const partner = partnerEntity(wallNow, dt);
      const players = [localEntity(action)];
      if (partner) players.push(partner);

      playersRef.current = players;

      const petStoreState = usePetStore.getState();
      const placements = useBuildStore.getState().placements;
      const furniture = syncFurniture();
      const pets = petSim.step({
        dtSeconds: dt,
        nowMs: now,
        wallNowMs: wallNow,
        serverNowMs: petStoreState.getServerNowMs(),
        players,
        placements,
        pets: petStoreState.pets,
        activeDeaths: petStoreState.activeDeaths,
        call: petStoreState.call,
        reaperTrigger: petStoreState.reaperTrigger,
      });

      audioEngine.setListener(local.position, renderer.camera.zoom);
      footsteps.update({ grid: world.grid, placements, actors: players, nowMs: now, zoom: renderer.camera.zoom });
      petSounds.updateAmbient({ pets, listener: local.position, nowMs: now, zoom: renderer.camera.zoom });

      renderer.setScene({ ...world.scene, furniture, players, pets });
      renderer.renderFrame(now);
      publish(action, partner, now);
    }

    function resize() {
      renderer.resize(wrapper!.clientWidth, wrapper!.clientHeight);
      // Resizing clears the canvas after this frame's callbacks have already run.
      renderer.renderFrame(previous ?? performance.now());
    }
    const observer = new ResizeObserver(resize);
    observer.observe(wrapper);
    // Catches a device pixel ratio change that keeps the CSS size.
    window.addEventListener('resize', resize);
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      renderer.destroy();
      rendererRef.current = null;
      usePetStore.getState().registerPositionReader(null);
      petSim.destroy();
      petSimRef.current = null;
      footsteps.reset();
      petSounds.reset();
      audioEngine.setListener(null);
      audioEngine.reaper.stopAll();
      localRef.current = null;
      playersRef.current = [];
      partnerPosRef.current = null;
    };
  }, [anchors, controller, manager, motion, world]);

  const openInspector = useCallback((target: InspectorTarget) => {
    const { spaceId, userId, worldId, partnerUserId, partnerNickname, localPlayer, partner } =
      useWorldStore.getState();
    const self = target === 'self';
    const subject = {
      target,
      displayName: self ? LOCAL_PLAYER_LABEL : partnerNickname,
      online: self ? (spaceId ? true : null) : partnerUserId ? partner.online : null,
      outfit: self ? localPlayer.outfit : partner.outfit,
      partnerUserId,
    };
    const request = ++inspectorRequestRef.current;
    setInspector({
      target,
      viewModel: createLoadingInspectorViewModel({ ...subject, viewerUserId: userId }),
    });
    void loadCharacterInspectorData({ scope: { spaceId, userId, worldId }, ...subject }).then(
      (viewModel) => {
        // A card closed, or reopened, meanwhile keeps its own state.
        if (inspectorRequestRef.current !== request) return;
        setInspector((current) => (current ? { target, viewModel } : current));
      },
    );
  }, []);

  const closeInspector = useCallback(() => {
    inspectorRequestRef.current += 1;
    setInspector(null);
  }, []);

  const handleInspectorEditAvatar = useCallback(() => {
    inspectorRequestRef.current += 1;
    setInspector(null);
    useWorldStore.getState().setActiveSheet('wardrobe');
  }, []);

  const handleInspectorOpenLifeHub = useCallback(() => {
    inspectorRequestRef.current += 1;
    setInspector(null);
    useFeatureUi.getState().open('life');
  }, []);

  const handleTap = useCallback(
    (x: number, y: number) => {
      const local = localRef.current;
      const renderer = rendererRef.current;
      if (!local || !renderer) return;

      // Check canvas-native pets first (unless build mode is intercepting taps).
      if (!useBuildStore.getState().buildModeActive) {
        const hitPetId = renderer.pickPet({ x, y });
        if (hitPetId) {
          if (petSimRef.current?.isDying(hitPetId) || usePetStore.getState().isPetDying(hitPetId)) {
            return;
          }
          const pos = petSimRef.current?.getPetPosition(hitPetId);
          usePetStore.getState().petInteraction(hitPetId, pos ?? undefined);
          return;
        }

        // Then the characters: a tap on an avatar opens its profile instead of walking.
        const hitPlayer = pickPlayerAtScreenPoint({ x, y }, playersRef.current, renderer.camera);
        if (hitPlayer) {
          audioEngine.play('ui.inspectorTap');
          openInspector(hitPlayer);
          return;
        }
      }

      // Side faces have no tile. Aim for the ground behind them instead.
      const goal = renderer.pickTile({ x, y }) ?? renderer.screenToWorld({ x, y });
      if (!world.grid.tiles[Math.floor(goal.y)]?.[Math.floor(goal.x)]) return;
      controller.setPath(findPath(world.grid, local.position, goal, { allowNearestReachable: true }));
    },
    [controller, openInspector, world],
  );

  const handleWrapperPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const renderer = rendererRef.current;
    if (!renderer || useBuildStore.getState().buildModeActive) {
      if (event.currentTarget.style.cursor) event.currentTarget.style.cursor = '';
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const hit = renderer.pickPet({ x: event.clientX - rect.left, y: event.clientY - rect.top });
    const interactiveHit =
      hit && !petSimRef.current?.isDying(hit) && !usePetStore.getState().isPetDying(hit);
    const nextCursor = interactiveHit ? 'pointer' : '';
    if (event.currentTarget.style.cursor !== nextCursor) {
      event.currentTarget.style.cursor = nextCursor;
    }
  }, []);

  const handleFocusPartner = useCallback(() => {
    const local = localRef.current;
    if (!local) return;
    const target = partnerPosRef.current ?? useWorldStore.getState().partner;
    // Stop two tiles short. Any closer, one avatar would cover the other.
    controller.setPath(
      findPath(world.grid, local.position, { x: target.x, y: target.y }, { allowNearestReachable: true }).slice(0, -2),
    );
  }, [controller, world]);

  const handleEmote = useCallback(
    (emote: EmoteId) => {
      if (localRef.current) {
        localRef.current.emote = {
          action: emote === 'coffee' ? 'sip' : 'emote',
          until: performance.now() + EMOTE_POSE_MS,
        };
      }
      sync.emoteSent(emote);
    },
    [sync],
  );

  return (
    <main className="fixed inset-0 overflow-hidden bg-[#201815]">
      <div
        ref={wrapperRef}
        className="absolute inset-0 touch-none"
        onPointerMove={handleWrapperPointerMove}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="University Coffee Atrium"
          className="lp-canvas absolute inset-0 h-full w-full"
        />
        <TouchStickOverlay controller={controller} onTap={handleTap} allowMouse />
        <PetDeathOverlay ref={deathOverlayRef} />
        <Phase23Layer rendererRef={rendererRef} grid={world.grid} />
      </div>
      <SpeechLayer anchors={anchors} />
      {inspector && (
        <LiveCharacterInspector
          target={inspector.target}
          viewModel={inspector.viewModel}
          onClose={closeInspector}
          onEditAvatar={handleInspectorEditAvatar}
          onOpenLifeHub={handleInspectorOpenLifeHub}
        />
      )}
      <EspressoHud
        onSendChat={sync.chatSent}
        onSendEmote={handleEmote}
        onOutfitChange={sync.outfitChanged}
        onRenamePartner={sync.partnerRenamed}
        onFocusPartner={handleFocusPartner}
      />
      {(notice || !signedIn) && (
        <p
          role="status"
          // A notice stays above an open sheet, the preview label goes under it.
          className={`lp-glass-pill pointer-events-none fixed ${notice ? 'z-50' : 'z-10'} max-w-[calc(100vw-28px)] rounded-full px-3 py-1.5 text-[11px] font-medium`}
          style={{
            left: 'calc(var(--safe-left) + 14px)',
            // Above the action pills, which a long notice would run into.
            bottom: 'calc(var(--safe-bottom) + 66px)',
          }}
        >
          {notice ?? 'Local preview'}
        </p>
      )}
    </main>
  );
}
