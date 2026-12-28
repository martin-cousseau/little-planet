'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { audioEngine } from '@/lib/audio';
import { PetRealtimeChannel } from '@/features/pets/petRealtime';
import { usePetStore } from '@/features/pets/petStore';
import { loadPartner } from '@/lib/coupleSession';
import { parseEquipped } from '@/lib/outfitAdapter';
import { PartnerMotion } from '@/lib/realtime/partnerMotion';
import { CoupleRealtimeManager, type PresenceStatePayload } from '@/lib/realtime/presence';
import { fetchRealtimeToken, RequestError } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';

/** fetchRealtimeToken renews within a minute of expiry. Ask just after that. */
const RENEW_BEFORE_EXPIRY_MS = 50_000;
const RETRY_MS = 10_000;

export interface CoupleRealtime {
  /** Null in the local preview. */
  manager: RefObject<CoupleRealtimeManager | null>;
  motion: RefObject<PartnerMotion>;
}

/** Keeps the signed-in player connected to `space:<id>:world:<id>`. */
export function useCoupleRealtime(outfitRev: number, onSessionExpired?: () => void): CoupleRealtime {
  const spaceId = useWorldStore((state) => state.spaceId);
  const worldId = useWorldStore((state) => state.worldId);
  const userId = useWorldStore((state) => state.userId);
  const manager = useRef<CoupleRealtimeManager | null>(null);
  const motion = useRef<PartnerMotion>(null!);
  motion.current ??= new PartnerMotion();

  useEffect(() => {
    if (!spaceId || !worldId || !userId) return;
    const store = useWorldStore.getState;
    const partnerMotion = motion.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    let petChannel: PetRealtimeChannel | null = null;

    function showPartner(presence: PresenceStatePayload) {
      store().setPartnerPresence({
        online: true,
        id: presence.userId,
        worldId: presence.worldId,
        activity: presence.activity,
        outfit: parseEquipped(presence.outfit, store().partner.outfit),
      });
    }

    async function onPartnerPresence(presence: PresenceStatePayload | null) {
      if (!presence || presence.userId === userId) {
        partnerMotion.reset();
        store().setPartnerPresence(null);
        return;
      }
      if (presence.userId !== store().partnerUserId) {
        // Someone we have not met. Believe the membership table, not the channel.
        const partner = await loadPartner(spaceId!, userId!).catch(() => null);
        if (!active || partner?.partnerUserId !== presence.userId) return;
        store().linkPartner(partner);
      }
      showPartner(presence);
    }

    const { localPlayer } = store();
    const next = new CoupleRealtimeManager({
      spaceId,
      worldId,
      userId,
      // Each player names the other, so no real name goes over the wire.
      displayName: 'Player',
      activity: localPlayer.activity,
      outfit: localPlayer.outfit,
      outfitRev,
      onPartnerPresence: (presence) => void onPartnerPresence(presence),
      onPartnerMove: (sample) => partnerMotion.receive(sample, Date.now()),
      onOutfit: ({ targetUserId, outfit }) => {
        const { localPlayer: me, partner, partnerUserId } = store();
        if (targetUserId === userId) store().setLocalOutfit(parseEquipped(outfit, me.outfit));
        else if (targetUserId === partnerUserId) {
          store().setPartnerOutfit(parseEquipped(outfit, partner.outfit));
        }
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
        if (sender === store().partnerUserId) store().pushEmoteBubble({ id, playerId: sender, emote });
      },
      onStatusChange: (status) => {
        if (active) store().setConnectionStatus(status);
      },
    });
    manager.current = next;

    async function authorize() {
      clearTimeout(timer);
      try {
        const token = await fetchRealtimeToken();
        if (!active) return;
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
            petChannel = new PetRealtimeChannel({
              client,
              spaceId,
              userId,
              onInsert: (pet) => usePetStore.getState().applyRemoteInsert(pet),
              onUpdate: (pet) => usePetStore.getState().applyRemoteUpdate(pet),
              onDelete: (petId) => usePetStore.getState().applyRemoteDelete(petId),
              onPetDying: (payload) => usePetStore.getState().applyBroadcastDeathHint(payload),
              onPetCalled: (payload) => usePetStore.getState().applyRemoteCall(payload),
              onPetPatted: (payload) => usePetStore.getState().applyRemotePat(payload),
              onSubscribed: () => {
                if (active) void usePetStore.getState().sweepStaleAndRefresh();
              },
            });
            petChannel.connect();
            usePetStore.getState().attachRealtime(petChannel);
          }
        }
        const wait = token.expiresAt * 1000 - Date.now() - RENEW_BEFORE_EXPIRY_MS;
        timer = setTimeout(() => void authorize(), Math.max(RETRY_MS, wait));
      } catch (error) {
        if (!active) return;
        if (error instanceof RequestError && error.status === 401) {
          onSessionExpired?.();
          return;
        }
        if (!connected) store().setConnectionStatus('error');
        timer = setTimeout(() => void authorize(), RETRY_MS);
      }
    }

    // Timers sleep with the phone, so the token can be stale after waking up.
    function onVisible() {
      if (document.visibilityState === 'visible') void authorize();
    }

    store().setConnectionStatus('connecting');
    void authorize();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      usePetStore.getState().attachRealtime(null);
      petChannel?.disconnect();
      petChannel = null;
      next.disconnect();
      partnerMotion.reset();
      store().clearBubbles();
      manager.current = null;
    };
  }, [spaceId, worldId, userId, outfitRev, onSessionExpired]);

  return { manager, motion };
}
