import { createLatestWriter } from '@/lib/latestWriter';
import { toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_PARTNER_NICKNAME } from '@/lib/partnerNickname';
import type { EmoteId, OutfitConfig } from '@/lib/realtime/interpolation';
import type { CoupleRealtimeManager } from '@/lib/realtime/presence';
import { insertRows, saveWardrobeState, setPartnerNickname } from '@/lib/supabase/client';
import { EMOTE_META, useWorldStore, type AvatarTarget } from '@/store/worldStore';

type Channel = Pick<CoupleRealtimeManager, 'sendChat' | 'sendEmote' | 'sendOutfit'>;

interface CoupleSyncOptions {
  /** Null while Realtime is connecting or in the local preview. */
  channel: () => Channel | null;
  onError: (message: string, error: unknown) => void;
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
    let writer = outfitWriters.get(userId);
    if (!writer) {
      writer = createLatestWriter(
        async (outfit: OutfitConfig) => {
          const saved = await saveWardrobeState({
            spaceId,
            userId,
            equipped: toEquipped(outfit, store().wardrobes[userId]),
          });
          store().setWardrobeEquipped(userId, saved.equipped);
          return saved;
        },
        (error, _outfit, superseded) => {
          if (!superseded) onError('That outfit wasn’t saved. Change it again to retry.', error);
        },
      );
      outfitWriters.set(userId, writer);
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
