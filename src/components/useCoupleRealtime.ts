'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { useBuildStore } from '@/features/build/buildStore';
import { LayoutRealtimeChannel } from '@/features/build/layoutRealtime';
import { EphemeralMoodRealtimeChannel } from '@/features/mood/moodRealtime';
import { useMoodStore } from '@/features/mood/moodStore';
import { PetRealtimeChannel } from '@/features/pets/petRealtime';
import { usePetStore } from '@/features/pets/petStore';
import { MapPinsRealtimeChannel } from '@/features/pins/pinRealtime';
import { usePinStore } from '@/features/pins/pinStore';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import {
  attachRewardsRealtime,
  requestScopedBalanceRefresh,
  RewardsRealtimeChannel,
} from '@/features/rewards/rewardsSync';
import { TasksRealtimeChannel } from '@/features/tasks/tasksRealtime';
import { useTasksStore } from '@/stores/useTasksStore';
import { audioEngine } from '@/lib/audio';
import { loadPartner } from '@/lib/coupleSession';
import { createLastSeenSync, type LastSeenSyncController } from '@/lib/lastSeenSync';
import { parseEquipped } from '@/lib/outfitAdapter';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import { PartnerMotion } from '@/lib/realtime/partnerMotion';
import {
  CoupleRealtimeManager,
  type InteractionBroadcastPayload,
  type PresenceStatePayload,
} from '@/lib/realtime/presence';
import { fetchRealtimeToken, RequestError, type WardrobeState } from '@/lib/supabase/client';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';

/** fetchRealtimeToken renews within a minute of expiry. Ask just after that. */
const RENEW_BEFORE_EXPIRY_MS = 50_000;
const RETRY_MS = 10_000;

export interface CoupleRealtime {
  /** Null in the local preview. */
  manager: RefObject<CoupleRealtimeManager | null>;
  motion: RefObject<PartnerMotion>;
}

/** Keeps the signed-in player connected to `space:<id>:world:<id>` and `space:<id>:wardrobe`. */
export function useCoupleRealtime(
  outfitRev: number,
  onSessionExpired?: () => void,
  onInteraction?: (payload: InteractionBroadcastPayload) => void,
): CoupleRealtime {
  const spaceId = useWorldStore((state) => state.spaceId);
  const worldId = useWorldStore((state) => state.worldId);
  const userId = useWorldStore((state) => state.userId);
  const partnerUserId = useWorldStore((state) => state.partnerUserId);
  const manager = useRef<CoupleRealtimeManager | null>(null);
  const lastSeenRef = useRef<LastSeenSyncController | null>(null);
  const motion = useRef<PartnerMotion>(null!);
  motion.current ??= new PartnerMotion();
  const onInteractionRef = useRef(onInteraction);

  useEffect(() => {
    onInteractionRef.current = onInteraction;
  }, [onInteraction]);

  useEffect(() => {
    manager.current?.setPreferredPartnerUserId(partnerUserId);
    motion.current.reset();
    lastSeenRef.current?.refreshPartnerNow();
  }, [partnerUserId]);

  useEffect(() => {
    if (!spaceId || !worldId || !userId) return;
    const store = useWorldStore.getState;
    const partnerMotion = motion.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    let petChannel: PetRealtimeChannel | null = null;
    let rewardsChannel: RewardsRealtimeChannel | null = null;
    let moodChannel: EphemeralMoodRealtimeChannel | null = null;
    let tasksChannel: TasksRealtimeChannel | null = null;
    let pinsChannel: MapPinsRealtimeChannel | null = null;
    let layoutChannel: LayoutRealtimeChannel | null = null;

    const lastSeen = createLastSeenSync({
      spaceId,
      isPartnerOnline: () => store().partner.online,
      hasPartner: () => store().partnerUserId !== null || store().spaceMembers.length > 0,
      onMembersLastSeen: (lastSeenByUserId) => {
        if (active) store().syncMembersLastSeen(lastSeenByUserId);
      },
    });
    lastSeenRef.current = lastSeen;
    lastSeen.start();

    function fallbackOutfitFor(targetUserId: string): OutfitConfig {
      const state = store();
      if (targetUserId === userId) return state.localPlayer.outfit;
      if (targetUserId === state.partnerUserId) return state.partner.outfit;
      return (
        state.spaceMembers.find((member) => member.userId === targetUserId)?.outfit ??
        DEFAULT_OUTFIT
      );
    }

    function showPartner(presence: PresenceStatePayload) {
      lastSeen.notifyPartnerOnline();
      const parsed = parseEquipped(presence.outfit, store().partner.outfit);
      store().setPartnerPresence({
        online: true,
        id: presence.userId,
        worldId: presence.worldId,
        activity: presence.activity,
        outfit: parsed,
      });
      if (presence.outfitRev !== undefined) {
        store().applyMemberOutfit(presence.userId, parsed, undefined, presence.outfitRev);
      }
    }

    async function onPartnerPresence(presence: PresenceStatePayload | null) {
      if (!presence || presence.userId === userId) {
        const wasOnline = store().partner.online;
        partnerMotion.reset();
        store().setPartnerPresence(null);
        if (wasOnline) lastSeen.notifyPartnerLeft();
        return;
      }
      const currentPartnerId = store().partnerUserId;
      if (presence.userId !== currentPartnerId) {
        // Only adopt a newcomer when no partner is selected yet; verify via membership table.
        if (currentPartnerId !== null) return;
        const loaded = await loadPartner(spaceId!, userId!, presence.userId).catch(() => null);
        if (!active || !loaded?.partnerUserId) return;
        const isMember =
          loaded.partnerUserId === presence.userId ||
          loaded.spaceMembers.some((member) => member.userId === presence.userId);
        if (!isMember) return;
        store().linkPartner(loaded);
        manager.current?.setPreferredPartnerUserId(loaded.partnerUserId);
        if (loaded.partnerUserId !== presence.userId) return;
      }
      showPartner(presence);
    }

    const { localPlayer, partner, partnerUserId: initialPartnerId, spaceMembers, outfitRevs } =
      store();
    const initialOutfits: Record<string, { outfit: OutfitConfig; rev: number }> = {
      [userId]: {
        outfit: localPlayer.outfit,
        rev: Math.max(outfitRev, outfitRevs[userId] ?? 0),
      },
    };
    for (const member of spaceMembers) {
      initialOutfits[member.userId] = {
        outfit: member.outfit,
        rev: Math.max(member.outfitRev, outfitRevs[member.userId] ?? 0),
      };
    }
    if (initialPartnerId && !initialOutfits[initialPartnerId]) {
      initialOutfits[initialPartnerId] = {
        outfit: partner.outfit,
        rev: outfitRevs[initialPartnerId] ?? 0,
      };
    }

    const next = new CoupleRealtimeManager({
      spaceId,
      worldId,
      userId,
      // Each player names the other, so no real name goes over the wire.
      displayName: 'Player',
      activity: localPlayer.activity,
      outfit: localPlayer.outfit,
      outfitRev: initialOutfits[userId]!.rev,
      initialOutfits,
      preferredPartnerUserId: initialPartnerId,
      onPartnerPresence: (presence) => void onPartnerPresence(presence),
      onOnlineMembersChange: (onlineUserIds) => {
        store().setOnlineMembers(onlineUserIds);
      },
      onPartnerMove: (sample) => partnerMotion.receive(sample, Date.now()),
      onOutfit: ({ targetUserId, outfit, rev }) => {
        const parsed = parseEquipped(outfit, fallbackOutfitFor(targetUserId));
        store().applyMemberOutfit(targetUserId, parsed, undefined, rev);
      },
      onWardrobeChange: ({ userId: targetUserId, equipped, rev }) => {
        const parsed = parseEquipped(equipped, fallbackOutfitFor(targetUserId));
        store().applyMemberOutfit(
          targetUserId,
          parsed,
          equipped as WardrobeState['equipped'],
          rev,
        );
      },
      // The manager also echoes our own messages, which the HUD already shows.
      // Deliver live room chat from every other user in the same room/world.
      onChat: ({ id, userId: sender, worldId: msgWorldId, text }) => {
        if (!active) return;
        const current = store();
        if (sender === userId || sender === current.localPlayer.id) return;
        if (msgWorldId !== undefined && msgWorldId !== (current.worldId ?? worldId)) return;
        const added = current.pushChatBubble({ id, playerId: sender, text });
        if (added) audioEngine.play('ui.chatReceive');
      },
      onEmote: ({ id, userId: sender, emote }) => {
        if (sender === store().partnerUserId) {
          store().pushEmoteBubble({ id, playerId: sender, emote });
        }
      },
      onInteraction: (payload) => {
        if (active) onInteractionRef.current?.(payload);
      },
      onStatusChange: (status) => {
        if (active) store().setConnectionStatus(status);
      },
    });
    manager.current = next;

    function isCurrentScope(): boolean {
      if (!active) return false;
      const current = store();
      return current.spaceId === spaceId && current.userId === userId;
    }

    async function authorize() {
      clearTimeout(timer);
      try {
        const token = await fetchRealtimeToken();
        if (!active) return;
        if (token.userId !== userId) {
          usePetStore.getState().reset();
          usePlanetRewardsStore.getState().reset();
          onSessionExpired?.();
          return;
        }
        if (connected) next.setAccessToken(token.accessToken);
        else {
          connected = true;
          next.connect({
            supabaseUrl: token.supabaseUrl,
            supabaseAnonKey: token.anonKey,
            accessToken: token.accessToken,
          });
          const client = next.getClient();
          if (client && spaceId && userId) {
            petChannel?.disconnect();
            const nextPetChannel = new PetRealtimeChannel({
              client,
              spaceId,
              userId,
              onInsert: (pet) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyRemoteInsert(pet);
                }
              },
              onUpdate: (pet) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyRemoteUpdate(pet);
                }
              },
              onRemovalRevision: (revision) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyRemovalRevision(revision);
                }
              },
              onDeathRevision: (revision) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyDeathRevision(revision);
                }
              },
              onPetDying: (payload) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyBroadcastDeathHint(payload);
                }
              },
              onPetCalled: (payload) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyRemoteCall(payload);
                }
              },
              onPetCareHint: (petId) => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  usePetStore.getState().applyRemoteCareHint(petId);
                }
              },
              onSubscribed: () => {
                if (isCurrentScope() && petChannel === nextPetChannel) {
                  void usePetStore.getState().sweepStaleAndRefresh();
                }
              },
            });
            petChannel = nextPetChannel;
            nextPetChannel.connect();
            usePetStore.getState().attachRealtime(nextPetChannel);

            rewardsChannel?.disconnect();
            const nextRewardsChannel = new RewardsRealtimeChannel({
              client,
              spaceId,
              onBalanceChanged: (targetSpaceId) => {
                if (isCurrentScope() && rewardsChannel === nextRewardsChannel) {
                  requestScopedBalanceRefresh(targetSpaceId);
                }
              },
              onSubscribed: () => {
                if (isCurrentScope() && rewardsChannel === nextRewardsChannel) {
                  requestScopedBalanceRefresh(spaceId);
                }
              },
            });
            rewardsChannel = nextRewardsChannel;
            nextRewardsChannel.connect();
            attachRewardsRealtime(nextRewardsChannel);

            moodChannel?.disconnect();
            moodChannel = new EphemeralMoodRealtimeChannel({
              client,
              spaceId,
              userId,
              onRow: (row, source) => useMoodStore.getState().applyRemoteRow(row, { source }),
              onSubscribed: () => {
                if (active) void useMoodStore.getState().refresh();
              },
            });
            moodChannel.connect();
            useMoodStore.getState().attachRealtime(moodChannel);

            tasksChannel?.disconnect();
            tasksChannel = new TasksRealtimeChannel({
              client,
              spaceId,
              userId,
              onTaskEvent: (eventType, row) => {
                useTasksStore.getState().applyTaskRealtimeEvent(eventType, row, userId);
              },
              onGoalEvent: (eventType, row) => {
                useTasksStore.getState().applyGoalRealtimeEvent(eventType, row, userId);
              },
              onSubscribed: () => {
                if (active) void useTasksStore.getState().refresh();
              },
            });
            tasksChannel.connect();

            pinsChannel?.disconnect();
            pinsChannel = new MapPinsRealtimeChannel({
              client,
              spaceId,
              onPinEvent: (eventType, row) => {
                usePinStore.getState().applyRealtimeEvent(eventType, row);
              },
              onSubscribed: () => {
                if (active) void usePinStore.getState().refresh();
              },
            });
            pinsChannel.connect();

            layoutChannel?.disconnect();
            layoutChannel = new LayoutRealtimeChannel({
              client,
              spaceId,
              worldId: worldId!,
              onRevision: (revision) => useBuildStore.getState().catchUp(worldId!, revision),
              onSubscribed: () => {
                if (active) void useBuildStore.getState().refresh();
              },
            });
            layoutChannel.connect();
          }
        }
        const wait = token.expiresAt * 1000 - Date.now() - RENEW_BEFORE_EXPIRY_MS;
        timer = setTimeout(() => void authorize(), Math.max(RETRY_MS, wait));
      } catch (error) {
        if (!active) return;
        if (
          error instanceof RequestError &&
          (error.status === 401 || error.status === 403 || error.code === 'FORBIDDEN')
        ) {
          usePetStore.getState().reset();
          usePlanetRewardsStore.getState().reset();
          onSessionExpired?.();
          return;
        }
        if (!connected) store().setConnectionStatus('error');
        timer = setTimeout(() => void authorize(), RETRY_MS);
      }
    }

    // Timers sleep with the phone, so both the token and socket can be stale after waking up
    // or returning from bfcache.
    function onResume() {
      next.verifyConnection();
      void authorize();
    }

    function onVisible() {
      if (document.visibilityState === 'visible') onResume();
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) onResume();
    }

    store().setConnectionStatus('connecting');
    void authorize();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      lastSeen.stop();
      if (lastSeenRef.current === lastSeen) lastSeenRef.current = null;
      usePetStore.getState().attachRealtime(null);
      petChannel?.disconnect();
      petChannel = null;
      attachRewardsRealtime(null);
      rewardsChannel?.disconnect();
      rewardsChannel = null;
      useMoodStore.getState().attachRealtime(null);
      moodChannel?.disconnect();
      moodChannel = null;
      tasksChannel?.disconnect();
      tasksChannel = null;
      pinsChannel?.disconnect();
      pinsChannel = null;
      layoutChannel?.disconnect();
      layoutChannel = null;
      next.disconnect();
      partnerMotion.reset();
      store().clearBubbles();
      manager.current = null;
    };
  }, [spaceId, worldId, userId, outfitRev, onSessionExpired]);

  return { manager, motion };
}
