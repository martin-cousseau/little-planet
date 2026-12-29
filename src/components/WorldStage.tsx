'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createAtriumWorld, type AtriumWorld } from '@/engine/atriumWorld';
import type { LoadStatus } from '@/engine/imageRetry';
import { isReachable, nearestReachable, stepOut } from '@/engine/layout/reachability';
import { UnifiedMovementController } from '@/engine/input/stickController';
import type { ScreenPoint, WorldPoint } from '@/engine/isoMath';
import { OfflinePartnerAi } from '@/engine/offlinePartnerAi';
import { resolveNb3Presentation } from '@/engine/paperDoll';
import { findPath, getElevationAt, type WalkGrid } from '@/engine/pathfinding';
import { PetSimulationController } from '@/engine/petSimController';
import { IsoRenderer } from '@/engine/renderer';
import { TimeOfDayTintTracker } from '@/engine/timeOfDay';
import type { Direction8, PlayerEntity, SpeechAnchor } from '@/engine/types';
import { useBuildStore } from '@/features/build/buildStore';
import { mapScene } from '@/features/build/mapScene';
import { avatarGrid } from '@/features/build/placement';
import {
  CharacterInspectorCard,
  createLoadingInspectorViewModel,
  loadCharacterInspectorData,
  pickPlayerAtScreenPoint,
  playerScreenBounds,
  summarizeLatestCheckin,
  type CharacterInspectorViewModel,
  type HittablePlayer,
  type InspectorTarget,
} from '@/features/inspector';
import {
  KissController,
  PartnerActionMenu,
  type KissPhase,
} from '@/features/interactions';
import { useLifeStore } from '@/features/life/lifeStore';
import { LOCAL_PREVIEW_USER_ID, useMoodStore } from '@/features/mood/moodStore';
import { LiveWorldNotices } from '@/features/rewards/RewardToast';
import { useFeatureUi } from '@/features/shared/featureUi';
import { PetDeathOverlay, type PetDeathOverlayHandle } from '@/features/pets/PetDeathOverlay';
import { usePetStore } from '@/features/pets/petStore';
import { usePinStore } from '@/features/pins/pinStore';
import {
  consumeSunlitReturnPosition,
  LOCAL_PREVIEW_SPACE_ID,
} from '@/features/travel/travelNavigation';
import { Phase23Layer } from '@/features/Phase23Layer';
import { EspressoHud } from '@/hud/EspressoHud';
import { SpeechBubbleOverlay } from '@/hud/SpeechBubbleOverlay';
import { createCoupleSync } from '@/lib/coupleSync';
import { audioEngine, FootstepDriver, PetSoundController } from '@/lib/audio';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import { toEngineOutfit } from '@/lib/outfitAdapter';
import { toEngineAction, toEngineFacing, toRealtimeDirection } from '@/lib/poseAdapter';
import type { EmoteId, PlayerAction } from '@/lib/realtime/interpolation';
import { MOVE_MIN_INTERVAL_MS, type InteractionBroadcastPayload } from '@/lib/realtime/presence';
import { RequestError } from '@/lib/supabase/client';
import { LOCAL_PLAYER_LABEL, useWorldStore } from '@/store/worldStore';
import { TouchStickOverlay } from './TouchStickOverlay';
import { useCoupleRealtime } from './useCoupleRealtime';
import { WorldStatusScreen } from './WorldStatusScreen';

/** A tab that was in the background must not walk the missed time in one step. */
const MAX_STEP_SECONDS = 0.1;
const EMOTE_POSE_MS = 1600;
const NOTICE_MS = 5000;
const EMPTY_CHECKINS: readonly never[] = [];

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

/** Tracks the partner head anchor live while the compact action pill is open. */
function LivePartnerActionMenu({
  anchors,
  fallbackAnchor,
  footY,
  kissPhase,
  onKiss,
  onOpenProfile,
  onClose,
}: {
  anchors: StoreApi<Anchors>;
  fallbackAnchor: ScreenPoint;
  footY?: number;
  kissPhase: KissPhase;
  onKiss: () => void;
  onOpenProfile: () => void;
  onClose: () => void;
}) {
  const livePartnerAnchor = useStore(anchors, (state) => state.partner);
  const partnerName = useWorldStore((state) => state.partnerNickname);
  const kissBusy = kissPhase !== 'idle';
  const kissStatusLabel =
    kissPhase === 'approaching'
      ? 'Approaching…'
      : kissPhase === 'kissing'
        ? 'Kissing…'
        : undefined;

  return (
    <PartnerActionMenu
      partnerName={partnerName}
      anchor={livePartnerAnchor ?? fallbackAnchor}
      footY={footY}
      kissBusy={kissBusy}
      kissStatusLabel={kissStatusLabel}
      onKiss={onKiss}
      onOpenProfile={onOpenProfile}
      onClose={onClose}
    />
  );
}

/** Keeps an open inspector card synced with live outfit, presentation, name & presence changes. */
function LiveCharacterInspector({
  target,
  viewModel,
  onClose,
  onEditAvatar,
  onOpenLifeHub,
  onChangeMood,
  onClearMood,
}: {
  target: InspectorTarget;
  viewModel: CharacterInspectorViewModel;
  onClose: () => void;
  onEditAvatar: () => void;
  onOpenLifeHub: () => void;
  onChangeMood: () => void;
  onClearMood: () => void;
}) {
  const self = target === 'self';
  const liveUserId = useWorldStore((state) => state.userId);
  const liveLocalId = useWorldStore((state) => state.localPlayer.id);
  const livePartnerUserId = useWorldStore((state) => state.partnerUserId);
  const livePartnerId = useWorldStore((state) => state.partner.id);
  const moodSubjectId = self
    ? (liveUserId ?? liveLocalId ?? LOCAL_PREVIEW_USER_ID)
    : (livePartnerUserId ?? livePartnerId);
  const liveEphemeralMood = useMoodStore((state) => state.moodsByUser[moodSubjectId]);
  const liveOutfit = useWorldStore((state) =>
    self ? state.localPlayer.outfit : state.partner.outfit,
  );
  const liveDisplayName = useWorldStore((state) =>
    self ? LOCAL_PLAYER_LABEL : state.partnerNickname,
  );
  const liveOnline = useWorldStore((state) =>
    self ? (state.spaceId ? true : null) : state.partnerUserId ? state.partner.online : null,
  );
  const liveLastSeenAt = useWorldStore((state) =>
    self ? null : state.partnerUserId ? state.partner.lastSeenAt : null,
  );
  const liveMoodBoost = useWorldStore((state) => state.moodBoosts[target]);
  const liveSelfCheckins = useLifeStore((state) => (self ? state.checkins : EMPTY_CHECKINS));
  const liveOwnerId = useLifeStore((state) => state.ownerId);

  const liveViewModel = useMemo<CharacterInspectorViewModel>(() => {
    const today = localDateInTimeZone(deviceTimeZone());
    const activeBoost =
      liveMoodBoost.date === today &&
      (liveMoodBoost.moodBoost > 0 || liveMoodBoost.kissesReceivedToday > 0)
        ? {
            moodBoost: liveMoodBoost.moodBoost,
            kissesReceivedToday: liveMoodBoost.kissesReceivedToday,
            badge: liveMoodBoost.badge,
          }
        : null;
    const latestOwnCheckin =
      self && liveSelfCheckins.length > 0
        ? summarizeLatestCheckin(liveSelfCheckins.filter((row) => row.user_id === liveOwnerId))
        : null;
    const mergedCheckin =
      latestOwnCheckin && (!viewModel.checkin || latestOwnCheckin.date >= viewModel.checkin.date)
        ? latestOwnCheckin
        : viewModel.checkin;
    return {
      ...viewModel,
      ephemeralMood: liveEphemeralMood
        ? {
            emoji: liveEphemeralMood.emoji,
            source: liveEphemeralMood.source,
            kissStreak: liveEphemeralMood.kissStreak,
            streakExpiresAtMs: liveEphemeralMood.streakExpiresAtMs,
            petCount: liveEphemeralMood.petCount,
          }
        : null,
      checkin: mergedCheckin,
      moodBoost: activeBoost,
      identity: {
        ...viewModel.identity,
        displayName: liveDisplayName,
        online: liveOnline,
        ...(self ? {} : { lastSeenAt: liveLastSeenAt }),
        presentation: resolveNb3Presentation(liveOutfit),
        outfit: liveOutfit,
      },
    };
  }, [
    liveDisplayName,
    liveEphemeralMood,
    liveLastSeenAt,
    liveMoodBoost,
    liveOnline,
    liveOutfit,
    liveOwnerId,
    liveSelfCheckins,
    self,
    viewModel,
  ]);

  return (
    <div className="pointer-events-auto">
      <CharacterInspectorCard
        viewModel={liveViewModel}
        onClose={onClose}
        onEditAvatar={onEditAvatar}
        onOpenLifeHub={onOpenLifeHub}
        onChangeMood={self ? onChangeMood : undefined}
        onClearMood={self ? onClearMood : undefined}
      />
    </div>
  );
}

export interface WorldStageProps {
  /** Holds back the message of the loading screen. */
  quietLoading?: boolean;
  outfitRev?: number;
  /** Explicit world tint override (CSS color, or empty string to suppress local-clock tinting). */
  timeOfDayTint?: string;
  onSessionExpired?: () => void;
}

/** The playable world: canvas, movement, speech and HUD. Reads the session from the store. */
export function WorldStage({ quietLoading, outfitRev = 0, timeOfDayTint, onSessionExpired }: WorldStageProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<IsoRenderer | null>(null);
  const petSimRef = useRef<PetSimulationController | null>(null);
  const deathOverlayRef = useRef<PetDeathOverlayHandle | null>(null);
  const localRef = useRef<LocalMotion | null>(null);
  const partnerPosRef = useRef<WorldPoint | null>(null);
  const offlinePartnerRef = useRef<OfflinePartnerAi | null>(null);
  const kissControllerRef = useRef<KissController | null>(null);
  /** The players as drawn on the last frame, for tap hit testing. */
  const playersRef = useRef<readonly HittablePlayer[]>([]);
  /** Bumped whenever the open card changes, so a late load cannot land on another card. */
  const inspectorRequestRef = useRef(0);
  const [inspector, setInspector] = useState<{
    target: InspectorTarget;
    viewModel: CharacterInspectorViewModel;
  } | null>(null);
  const [partnerMenu, setPartnerMenu] = useState<{
    fallbackAnchor: ScreenPoint;
    footY?: number;
  } | null>(null);
  const [kissPhase, setKissPhase] = useState<KissPhase>('idle');
  const edits = useBuildStore((state) => state.edits);
  const layoutError = useBuildStore((state) => state.loadError);
  /** Null until it is known how the space has arranged its room. The default room is never shown in its place. */
  const world = useMemo(() => edits && createAtriumWorld(edits), [edits]);
  const open = world !== null;
  /** The latest room, which the running engine takes over on its next frame. */
  const worldRef = useRef<AtriumWorld | null>(null);
  const timeOfDayTintRef = useRef<string | undefined>(timeOfDayTint);
  /** Where avatars can walk, as of the last frame. */
  const floorRef = useRef<WalkGrid | null>(null);
  const [roomStatus, setRoomStatus] = useState<LoadStatus>('loading');
  const roomCovered = !open || roomStatus !== 'ready';
  const [controller] = useState(() => new UnifiedMovementController());
  const [anchors] = useState(() => createStore<Anchors>(() => ({})));
  const [notice, setNotice] = useState<string | null>(null);
  const signedIn = useWorldStore((state) => state.spaceId !== null);
  const building = useFeatureUi((state) => state.panel === 'build');

  const handleRemoteInteraction = useCallback(
    (payload: InteractionBroadcastPayload) => {
      const kiss = kissControllerRef.current;
      if (!kiss) return;
      const state = useWorldStore.getState();
      const accepted = kiss.receiveRemoteInteraction(payload, {
        nowMs: performance.now(),
        wallNowMs: Date.now(),
        localUserId: state.userId ?? state.localPlayer.id,
        partnerUserId: state.partnerUserId ?? state.partner.id,
      });
      if (accepted) {
        controller.cancelPath();
        offlinePartnerRef.current?.setPaused(true);
        setPartnerMenu(null);
        setKissPhase('kissing');
      }
    },
    [controller],
  );

  const { manager, motion } = useCoupleRealtime(
    outfitRev,
    onSessionExpired,
    handleRemoteInteraction,
  );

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
  const syncRef = useRef(sync);
  useEffect(() => {
    syncRef.current = sync;
  }, [sync]);

  // Dismiss the partner action menu (and cancel approach in build mode) when external UI panels open.
  useEffect(() => {
    const unsubBuild = useBuildStore.subscribe((state, prev) => {
      if (state.buildModeActive && !prev.buildModeActive) {
        setPartnerMenu(null);
        controller.cancelPath();
        controller.releaseKeys();
        if (kissControllerRef.current?.cancelApproach()) {
          controller.cancelPath();
          offlinePartnerRef.current?.setPaused(false);
          setKissPhase('idle');
        }
      }
    });
    const unsubSheet = useWorldStore.subscribe((state, prev) => {
      if (state.activeSheet !== 'none' && state.activeSheet !== prev.activeSheet) {
        setPartnerMenu(null);
      }
    });
    const unsubPanel = useFeatureUi.subscribe((state, prev) => {
      if (state.panel !== 'none' && state.panel !== prev.panel) {
        setPartnerMenu(null);
      }
    });
    return () => {
      unsubBuild();
      unsubSheet();
      unsubPanel();
    };
  }, [controller]);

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

  // Before the engine starts, because effects run in order.
  useEffect(() => {
    worldRef.current = world;
  }, [world]);
  useEffect(() => {
    timeOfDayTintRef.current = timeOfDayTint;
  }, [timeOfDayTint]);

  // Starts once per room. A new arrangement of it is taken over by the running engine.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    const opened = worldRef.current;
    if (!open || !opened || !wrapper || !canvas) return;
    let room = opened;
    let arranged = useBuildStore.getState().placements;
    let floor = avatarGrid(room.grid, arranged);
    floorRef.current = floor;
    const store = useWorldStore.getState;
    const initialWorldState = store();
    const start = initialWorldState.localPlayer;
    const restoredPosition = consumeSunlitReturnPosition({
      userId: initialWorldState.userId ?? start.id,
      spaceId: initialWorldState.spaceId ?? LOCAL_PREVIEW_SPACE_ID,
      worldId: initialWorldState.worldId ?? initialWorldState.currentHubId,
      grid: room.grid,
    });
    if (restoredPosition) {
      initialWorldState.setLocalPosition(restoredPosition);
    }
    // Something else may stand there by now.
    const standing = ({ x, y, z }: WorldPoint) => nearestReachable(floor, { x, y, z }) ?? { x, y, z };
    const local: LocalMotion = {
      position: standing(restoredPosition ?? start),
      facing: toEngineFacing(start.dir),
      emote: null,
    };
    localRef.current = local;

    const initialPartner = store().partner;
    const offlinePartner = new OfflinePartnerAi({
      position: standing(initialPartner),
      facing: toEngineFacing(initialPartner.dir),
      stations: room.stations,
    });
    offlinePartnerRef.current = offlinePartner;
    partnerPosRef.current = { x: initialPartner.x, y: initialPartner.y, z: initialPartner.z };

    const kiss = new KissController({
      onBroadcastKiss: (payload) => {
        syncRef.current.interactionSent(payload);
      },
      onKissStart: (event) => {
        audioEngine.playSpatial(
          'reward.giftSparkle',
          event.at,
          localRef.current?.position ?? null,
          { gain: 0.45, zoom: rendererRef.current?.camera.zoom },
        );
      },
      onKissComplete: (event) => {
        const nowWall = Date.now();
        const today = localDateInTimeZone(deviceTimeZone(), new Date(nowWall));
        const recipient = event.initiatedByLocal ? 'partner' : 'self';
        const stateNow = useWorldStore.getState();
        stateNow.recordKissMoodBoost({ recipient, nowMs: nowWall, today });
        // Advance daily ephemeral mood for both partners (including offline partner avatars)
        // without touching logged morning daily_checkins.
        const partnerTargetId = stateNow.partnerUserId ?? stateNow.partner.id;
        void useMoodStore.getState().recordKiss(partnerTargetId, event.id);
      },
      onBlocked: (reason) => {
        if (reason === 'unreachable') setNotice('Can’t reach partner from here.');
        else if (reason === 'timeout') setNotice('Couldn’t catch up right now.');
      },
    });
    kissControllerRef.current = kiss;
    let lastKissPhase: KissPhase = 'idle';

    const reducedMotionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = reducedMotionQuery?.matches ?? false;
    const tintTracker = new TimeOfDayTintTracker();
    const onReducedMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      if (!reducedMotion) tintTracker.invalidate();
    };
    reducedMotionQuery?.addEventListener?.('change', onReducedMotionChange);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        tintTracker.invalidate();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    const footsteps = new FootstepDriver(audioEngine);
    const petSounds = new PetSoundController(audioEngine);

    const initialPetStore = usePetStore.getState();
    const petSim = new PetSimulationController({
      baseGrid: room.grid,
      anchors: room.petAnchors,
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
      const ai = offlinePartner.step(dt, floor);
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

    /** The room with its furniture, as build mode wants it to be seen, plus local-clock ambient tint. */
    const furnishedRoom = (wallNow: number) => {
      const base = { ...room.scene, ...mapScene(useBuildStore.getState(), room.scene.modularLayout) };
      const override = timeOfDayTintRef.current;
      const resolvedTint =
        override !== undefined
          ? (override || undefined)
          : (base.timeOfDayTint ?? tintTracker.sample(wallNow, reducedMotion));
      return { ...base, timeOfDayTint: resolvedTint };
    };

    const renderer = new IsoRenderer(
      canvas,
      { ...furnishedRoom(Date.now()), players: [localEntity('idle')], pets: [] },
      {
        gestureTarget: wrapper,
        onSpeechAnchors: placeBubbles,
        onPetAnchors: (list) => deathOverlayRef.current?.updateAnchors(list),
        onRoomStatus: setRoomStatus,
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

    /** Takes over what has been rearranged since the last frame. Everybody stays where they are, if they can. */
    function followRoom() {
      const { placements } = useBuildStore.getState();
      const next = worldRef.current ?? room;
      if (next === room && placements === arranged) return;
      if (next !== room) {
        room = next;
        petSim.setRoom({ baseGrid: room.grid, anchors: room.petAnchors });
        offlinePartner.setStations(room.stations);
      }
      arranged = placements;
      floor = avatarGrid(room.grid, placements);
      floorRef.current = floor;
      if (isReachable(floor, local.position)) {
        const surfaceZ = getElevationAt(floor, local.position.x, local.position.y, local.position.z);
        if (Math.abs(surfaceZ - local.position.z) > 0.01) {
          local.position = { ...local.position, z: surfaceZ };
        }
      }
      controller.reroute(local.position, floor);
    }

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      followRoom();
      const dt = Math.min(MAX_STEP_SECONDS, Math.max(0, now - (previous ?? now)) / 1000);
      previous = now;

      const { source } = controller.input;
      // Pushing against a wall still turns the avatar towards it.
      const steering = source === 'keyboard' || source === 'touch';
      if (steering && kiss.isMovementLocked()) {
        kiss.interruptByManualMove(now);
      }

      let moving = false;
      // Something was put right here. This cannot wait until build mode is closed.
      const aside = renderer.roomReady && !kiss.isMovementLocked() ? stepOut(floor, local.position, dt) : null;
      if (aside) {
        controller.cancelPath();
        moving = true;
        local.position = aside.position;
        local.facing = aside.facing;
      }
      // Whoever arranges furniture stands still. The arrow keys move the furniture then.
      // Nobody walks through a room that they cannot see yet.
      if (!aside && renderer.roomReady && !kiss.isMovementLocked() && !useBuildStore.getState().buildModeActive) {
        const step = controller.step(local.position, dt, floor, local.facing);
        moving = step.position.x !== local.position.x || step.position.y !== local.position.y;
        local.position = step.position;
        if (moving || steering) local.facing = step.facing;
      }
      if (local.emote && (moving || now >= local.emote.until)) local.emote = null;
      let action: PlayerAction = moving ? 'walk' : (local.emote?.action ?? 'idle');

      offlinePartner.setPaused(kiss.shouldPauseOfflinePartner());

      const wallNow = Date.now();
      const partner = partnerEntity(wallNow, dt);
      const stateNow = store();
      const kissOut = kiss.step({
        nowMs: now,
        wallNowMs: wallNow,
        localPos: local.position,
        partnerPos: partner?.position ?? null,
        localUserId: stateNow.userId ?? stateNow.localPlayer.id,
        partnerUserId: stateNow.partnerUserId ?? stateNow.partner.id,
        worldId: stateNow.worldId ?? undefined,
        grid: floor,
        manualSteering: steering,
        hasActivePath: controller.hasPath,
        reducedMotion,
      });

      if (kissOut.cancelPath) controller.cancelPath();
      if (kissOut.setPath) controller.setPath(kissOut.setPath);
      offlinePartner.setPaused(kissOut.pauseOfflinePartner);

      if (kissOut.lockLocalMovement) action = 'idle';
      if (kissOut.localFacingOverride) local.facing = kissOut.localFacingOverride;
      if (partner && kissOut.partnerFacingOverride) {
        partner.facing = kissOut.partnerFacingOverride;
        partner.action = 'idle';
        if (!stateNow.partner.online) {
          offlinePartner.setFacing(kissOut.partnerFacingOverride);
        }
      }
      if (partner && kissOut.partnerVisual) {
        partner.kissVisual = kissOut.partnerVisual;
      }

      if (kissOut.phase !== lastKissPhase) {
        lastKissPhase = kissOut.phase;
        setKissPhase(kissOut.phase);
      }

      const localAvatar = localEntity(action);
      if (kissOut.localVisual) {
        localAvatar.kissVisual = kissOut.localVisual;
      }

      const moodsByUser = useMoodStore.getState().moodsByUser;
      const localMoodKey = stateNow.userId ?? localAvatar.id;
      const localMood = moodsByUser[localMoodKey];
      localAvatar.ephemeralMood = localMood?.emoji
        ? {
            emoji: localMood.emoji,
            source: localMood.source,
            kissStreak: localMood.kissStreak,
            isSpicy: localMood.isSpicy,
          }
        : null;
      localAvatar.hasActiveSpeechBubble = stateNow.bubbles.some(
        (bubble) => bubble.expiresAt > wallNow && bubble.playerId === stateNow.localPlayer.id,
      );

      if (partner) {
        const partnerMoodKey = stateNow.partnerUserId ?? partner.id;
        const partnerMood = moodsByUser[partnerMoodKey];
        partner.ephemeralMood = partnerMood?.emoji
          ? {
              emoji: partnerMood.emoji,
              source: partnerMood.source,
              kissStreak: partnerMood.kissStreak,
              isSpicy: partnerMood.isSpicy,
            }
          : null;
        partner.hasActiveSpeechBubble = stateNow.bubbles.some(
          (bubble) => bubble.expiresAt > wallNow && bubble.playerId !== stateNow.localPlayer.id,
        );
      }

      const players = [localAvatar];
      if (partner) players.push(partner);

      playersRef.current = players;

      const petStoreState = usePetStore.getState();
      const placements = useBuildStore.getState().placements;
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
      footsteps.update({ grid: room.grid, placements, actors: players, nowMs: now, zoom: renderer.camera.zoom });
      petSounds.updateAmbient({ pets, listener: local.position, nowMs: now, zoom: renderer.camera.zoom });

      renderer.setScene({
        ...furnishedRoom(wallNow),
        players,
        pets,
        kissEffect: kissOut.worldEffect,
      });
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
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      reducedMotionQuery?.removeEventListener?.('change', onReducedMotionChange);
      renderer.destroy();
      rendererRef.current = null;
      usePetStore.getState().registerPositionReader(null);
      petSim.destroy();
      petSimRef.current = null;
      kiss.reset();
      kissControllerRef.current = null;
      offlinePartnerRef.current = null;
      footsteps.reset();
      petSounds.reset();
      audioEngine.setListener(null);
      audioEngine.reaper.stopAll();
      localRef.current = null;
      playersRef.current = [];
      partnerPosRef.current = null;
      floorRef.current = null;
      setRoomStatus('loading');
    };
  }, [anchors, controller, manager, motion, open]);

  const retryRoom = useCallback(() => {
    if (rendererRef.current) rendererRef.current.retryRoom();
    else void useBuildStore.getState().refresh();
  }, []);

  const openInspector = useCallback((target: InspectorTarget) => {
    const { spaceId, userId, worldId, partnerUserId, partnerNickname, localPlayer, partner } =
      useWorldStore.getState();
    const self = target === 'self';
    const subject = {
      target,
      displayName: self ? LOCAL_PLAYER_LABEL : partnerNickname,
      online: self ? (spaceId ? true : null) : partnerUserId ? partner.online : null,
      ...(self ? {} : { lastSeenAt: partnerUserId ? partner.lastSeenAt : null }),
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

  const handleInspectorChangeMood = useCallback(() => {
    inspectorRequestRef.current += 1;
    setInspector(null);
    useWorldStore.getState().setActiveSheet('mood-picker');
  }, []);

  const handleInspectorClearMood = useCallback(() => {
    void useMoodStore.getState().setOwnMood(null);
  }, []);

  const closePartnerMenu = useCallback(() => {
    setPartnerMenu(null);
  }, []);

  const handleMenuProfile = useCallback(() => {
    setPartnerMenu(null);
    openInspector('partner');
  }, [openInspector]);

  const handleMenuKiss = useCallback(() => {
    setPartnerMenu(null);
    const kiss = kissControllerRef.current;
    const local = localRef.current;
    const floor = floorRef.current;
    if (!kiss || !local || !floor) return;
    const state = useWorldStore.getState();
    const result = kiss.requestKiss({
      nowMs: performance.now(),
      wallNowMs: Date.now(),
      localPos: local.position,
      partnerPos: partnerPosRef.current,
      localUserId: state.userId ?? state.localPlayer.id,
      partnerUserId: state.partnerUserId ?? state.partner.id,
      worldId: state.worldId ?? undefined,
      grid: floor,
    });
    if (result.started) {
      offlinePartnerRef.current?.setPaused(true);
      if (result.cancelPath) controller.cancelPath();
      if (result.setPath) controller.setPath(result.setPath);
      setKissPhase(result.phase);
    }
  }, [controller]);

  const handleTap = useCallback(
    (x: number, y: number) => {
      const local = localRef.current;
      const renderer = rendererRef.current;
      const floor = floorRef.current;
      if (!local || !floor || !renderer?.roomReady) return;

      // Pin Placement Mode captures the tapped world coordinate without walking or interacting.
      const pinState = usePinStore.getState();
      if (pinState.placementMode) {
        if (pinState.pendingPoint !== null) return;
        const pickedTile = renderer.pickTile({ x, y });
        const raw = pickedTile
          ? renderer.screenToWorld({ x, y }, pickedTile.z)
          : renderer.screenToWorld({ x, y });
        if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return;
        const worldX = pickedTile
          ? Math.min(pickedTile.x + 0.999, Math.max(pickedTile.x + 0.001, raw.x))
          : Math.min(floor.width + 2, Math.max(-2, raw.x));
        const worldY = pickedTile
          ? Math.min(pickedTile.y + 0.999, Math.max(pickedTile.y + 0.001, raw.y))
          : Math.min(floor.height + 2, Math.max(-2, raw.y));
        setPartnerMenu(null);
        audioEngine.play('ui.inspectorTap');
        pinState.setPendingPoint({ x: worldX, y: worldY });
        return;
      }

      // Check canvas-native pets first (unless build mode is intercepting taps).
      if (!useBuildStore.getState().buildModeActive) {
        const hitPetId = renderer.pickPet({ x, y });
        if (hitPetId) {
          if (petSimRef.current?.isDying(hitPetId) || usePetStore.getState().isPetDying(hitPetId)) {
            return;
          }
          setPartnerMenu(null);
          const pos = petSimRef.current?.getPetPosition(hitPetId);
          usePetStore.getState().petInteraction(hitPetId, pos ?? undefined);
          return;
        }

        // Tapping own floating mood badge jumps straight into the Mood Picker.
        if (renderer.pickOwnMoodBadge({ x, y })) {
          audioEngine.play('ui.inspectorTap');
          setPartnerMenu(null);
          useWorldStore.getState().setActiveSheet('mood-picker');
          return;
        }

        // Tapping partner opens the compact action pill; tapping yourself opens your profile directly.
        const hitPlayer = pickPlayerAtScreenPoint({ x, y }, playersRef.current, renderer.camera);
        if (hitPlayer) {
          audioEngine.play('ui.inspectorTap');
          if (hitPlayer === 'partner') {
            const partnerPlayer = playersRef.current.find((player) => !player.isLocal);
            const bounds = partnerPlayer
              ? playerScreenBounds(partnerPlayer, renderer.camera)
              : null;
            const fallbackAnchor = anchors.getState().partner ?? {
              x: bounds ? Math.round((bounds.left + bounds.right) / 2) : Math.round(x),
              y: bounds ? Math.round(bounds.top) : Math.round(y - 120),
            };
            setPartnerMenu({ fallbackAnchor, footY: bounds?.bottom });
            return;
          }
          setPartnerMenu(null);
          openInspector('self');
          return;
        }
      }

      setPartnerMenu(null);
      const kiss = kissControllerRef.current;
      if (kiss) {
        const now = performance.now();
        if (kiss.isMovementLocked() && !kiss.canInterrupt(now)) return;
        if (kiss.interruptByManualMove(now)) {
          offlinePartnerRef.current?.setPaused(false);
          setKissPhase('idle');
        }
      }

      // Side faces have no tile. Aim for the ground behind them instead.
      const goal = renderer.pickTile({ x, y }) ?? renderer.screenToWorld({ x, y });
      if (!floor.tiles[Math.floor(goal.y)]?.[Math.floor(goal.x)]) return;
      controller.setPath(findPath(floor, local.position, goal, { allowNearestReachable: true }));
    },
    [anchors, controller, openInspector],
  );

  const handleWrapperPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const renderer = rendererRef.current;
    if (!renderer || useBuildStore.getState().buildModeActive) {
      if (event.currentTarget.style.cursor) event.currentTarget.style.cursor = '';
      return;
    }
    const pinState = usePinStore.getState();
    if (pinState.placementMode) {
      const nextCursor = pinState.pendingPoint ? '' : 'crosshair';
      if (event.currentTarget.style.cursor !== nextCursor) {
        event.currentTarget.style.cursor = nextCursor;
      }
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const hit = renderer.pickPet(point);
    const interactivePet =
      Boolean(hit) && !petSimRef.current?.isDying(hit!) && !usePetStore.getState().isPetDying(hit!);
    const interactiveMoodBadge = !interactivePet && renderer.pickOwnMoodBadge(point);
    const interactivePlayer =
      !interactivePet &&
      !interactiveMoodBadge &&
      pickPlayerAtScreenPoint(point, playersRef.current, renderer.camera) !== null;
    const nextCursor = interactivePet || interactiveMoodBadge || interactivePlayer ? 'pointer' : '';
    if (event.currentTarget.style.cursor !== nextCursor) {
      event.currentTarget.style.cursor = nextCursor;
    }
  }, []);

  const handleFocusPartner = useCallback(() => {
    const local = localRef.current;
    const floor = floorRef.current;
    if (!local || !floor || !rendererRef.current?.roomReady) return;
    setPartnerMenu(null);
    if (kissControllerRef.current?.cancelApproach()) {
      offlinePartnerRef.current?.setPaused(false);
      setKissPhase('idle');
    }
    const target = partnerPosRef.current ?? useWorldStore.getState().partner;
    // Stop two tiles short. Any closer, one avatar would cover the other.
    controller.setPath(
      findPath(floor, local.position, { x: target.x, y: target.y, z: target.z }, { allowNearestReachable: true }).slice(0, -2),
    );
  }, [controller]);

  const handleInspectPartner = useCallback(() => {
    setPartnerMenu(null);
    if (useWorldStore.getState().activeSheet !== 'none') {
      useWorldStore.getState().setActiveSheet('none');
    }
    openInspector('partner');
  }, [openInspector]);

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
        <Phase23Layer
          rendererRef={rendererRef}
          grid={world?.grid ?? null}
          stations={world?.stations}
          inspectorOpen={inspector !== null}
          roomCovered={roomCovered}
        />
      </div>
      {roomCovered && (
        <WorldStatusScreen
          error={
            !open
              ? (layoutError ?? undefined)
              : roomStatus === 'failed'
                ? 'We couldn’t load the room. Check your connection and try again.'
                : undefined
          }
          onRetry={retryRoom}
          quiet={quietLoading}
        />
      )}
      <SpeechLayer anchors={anchors} />
      {partnerMenu && (
        <LivePartnerActionMenu
          anchors={anchors}
          fallbackAnchor={partnerMenu.fallbackAnchor}
          footY={partnerMenu.footY}
          kissPhase={kissPhase}
          onKiss={handleMenuKiss}
          onOpenProfile={handleMenuProfile}
          onClose={closePartnerMenu}
        />
      )}
      <LiveWorldNotices suppressed={inspector !== null} />
      {inspector && (
        <LiveCharacterInspector
          target={inspector.target}
          viewModel={inspector.viewModel}
          onClose={closeInspector}
          onEditAvatar={handleInspectorEditAvatar}
          onOpenLifeHub={handleInspectorOpenLifeHub}
          onChangeMood={handleInspectorChangeMood}
          onClearMood={handleInspectorClearMood}
        />
      )}
      {/* The build toolbar takes the place of the HUD. Hidden and not removed, so that a draft survives. */}
      <div className={building ? 'invisible' : undefined}>
        <EspressoHud
          onSendChat={sync.chatSent}
          onSendEmote={handleEmote}
          onOutfitChange={sync.outfitChanged}
          onRenamePartner={sync.partnerRenamed}
          onFocusPartner={handleFocusPartner}
          onInspectPartner={handleInspectPartner}
        />
      </div>
      {(notice || !signedIn) && (
        <p
          role="status"
          // A notice stays above an open sheet, the preview label goes under it.
          className={`lp-glass-pill pointer-events-none fixed ${notice ? 'z-50' : 'z-10'} max-w-[calc(100vw-var(--safe-left)-var(--safe-right)-90px)] rounded-[18px] px-3 py-1.5 text-[11px] font-medium`}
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
