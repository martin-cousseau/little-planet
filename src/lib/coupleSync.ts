import { createLatestWriter } from '@/lib/latestWriter';
import { parseEquipped, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_PARTNER_NICKNAME } from '@/lib/partnerNickname';
import type { EmoteId, OutfitConfig } from '@/lib/realtime/interpolation';
import type { CoupleRealtimeManager } from '@/lib/realtime/presence';
import {
  insertRows,
  RequestError,
  saveWardrobeState,
  setPartnerNickname,
  updateMemberOutfit,
  type Json,
  type WardrobeState,
} from '@/lib/supabase/client';
import { EMOTE_META, useWorldStore, type AvatarTarget } from '@/store/worldStore';

type Channel = Pick<CoupleRealtimeManager, 'sendChat' | 'sendEmote' | 'sendOutfit'> &
  Partial<Pick<CoupleRealtimeManager, 'seedOutfit'>>;

interface CoupleSyncOptions {
  /** Null while Realtime is connecting or in the local preview. */
  channel: () => Channel | null;
  onError: (message: string, error: unknown) => void;
}

/** True only when the `update_member_outfit` RPC has not been migrated yet. */
function isMissingRpcError(error: unknown): boolean {
  return (
    error instanceof RequestError &&
    (error.status === 404 || error.code === 'PGRST202')
  );
}

function toOutfitPatch(outfit: OutfitConfig): Record<string, Json> {
  return {
    skinTone: outfit.skinTone,
    hairStyle: outfit.hairStyle,
    hairColor: outfit.hairColor,
    top: outfit.top,
    bottom: outfit.bottom,
    accessory: outfit.accessory,
    ...(outfit.presentation ? { presentation: outfit.presentation } : {}),
  };
}

/**
 * Sends what the HUD already put in the store to the partner and to Supabase.
 * Without a session every call only affects this device.
 */
export function createCoupleSync({ channel, onError }: CoupleSyncOptions) {
  const store = useWorldStore.getState;
  const outfitWriters = new Map<string, (outfit: OutfitConfig) => void>();
  let savedNickname = store().partnerNickname;

  function outfitWriter(spaceId: string, userId: string) {
    const key = `${spaceId}:${userId}`;
    let writer = outfitWriters.get(key);
    if (!writer) {
      writer = createLatestWriter(
        async (outfit: OutfitConfig) => {
          let saved: WardrobeState;
          try {
            saved = await updateMemberOutfit({
              spaceId,
              targetUserId: userId,
              outfit: toOutfitPatch(outfit),
            });
          } catch (error) {
            if (!isMissingRpcError(error)) throw error;
            saved = await saveWardrobeState({
              spaceId,
              userId,
              equipped: toEquipped(outfit, store().wardrobes[userId]),
            });
          }
          const savedEquipped = saved.equipped ?? toEquipped(outfit, store().wardrobes[userId]);
          store().setWardrobeEquipped(userId, savedEquipped);
          const savedRev = Date.parse(saved.updated_at ?? '') || 0;
          if (savedRev > 0) {
            channel()?.seedOutfit?.(userId, parseEquipped(savedEquipped, outfit), savedRev);
          }
          return saved;
        },
        (error, _outfit, superseded) => {
          if (!superseded) onError('That outfit wasn’t saved. Change it again to retry.', error);
        },
      );
      outfitWriters.set(key, writer);
    }
    return writer;
  }

  const saveNickname = createLatestWriter(
    async ({ spaceId, name }: { spaceId: string; name: string }) => {
      await setPartnerNickname(spaceId, name === DEFAULT_PARTNER_NICKNAME ? null : name);
      savedNickname = name;
    },
    (error, { spaceId }, superseded) => {
      if (superseded) return;
      // Show the name that is really stored, unless another player signed in.
      if (store().spaceId === spaceId) store().setPartnerNickname(savedNickname);
      onError('That name wasn’t saved. Please try again.', error);
    },
  );

  function saveMessage(body: string, emoteId: string | null) {
    const { spaceId, worldId, userId } = store();
    if (!spaceId || !worldId || !userId) return;
    insertRows('room_messages', {
      space_id: spaceId,
      world_id: worldId,
      sender_id: userId,
      body,
      emote_id: emoteId,
    }).catch((error) => onError('That message wasn’t saved.', error));
  }

  return {
    outfitChanged(outfit: OutfitConfig, target: AvatarTarget) {
      const { spaceId, userId, partnerUserId } = store();
      const targetUserId = target === 'me' ? userId : partnerUserId;
      if (!spaceId || !targetUserId) return;
      channel()?.sendOutfit(targetUserId, outfit);
      outfitWriter(spaceId, targetUserId)(outfit);
    },
    /** The nickname is private to this player, so it is saved but never broadcast. */
    partnerRenamed() {
      const { spaceId, partnerNickname } = store();
      if (spaceId) saveNickname({ spaceId, name: partnerNickname });
    },
    chatSent(text: string) {
      channel()?.sendChat(text);
      saveMessage(text, null);
    },
    emoteSent(emote: EmoteId) {
      channel()?.sendEmote(emote);
      saveMessage(EMOTE_META[emote].emoji, emote);
    },
  };
}
