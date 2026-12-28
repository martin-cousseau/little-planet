import { beforeEach, describe, expect, it } from 'vitest';
import {
  BUBBLE_TTL_MS,
  DEFAULT_OUTFIT,
  useWorldStore,
  WARDROBE_CATALOG,
} from '@/store/worldStore';

describe('useWorldStore', () => {
  beforeEach(() => {
    useWorldStore.getState().resetStore();
  });

  it('updates individual outfit parts and applies curated outfit presets', () => {
    const store = useWorldStore.getState();
    expect(store.localPlayer.outfit).toEqual(DEFAULT_OUTFIT);

    store.updateOutfitPart('top', 'terracotta-hoodie');
    store.updateOutfitPart('accessory', 'headset');

    expect(useWorldStore.getState().localPlayer.outfit.top).toBe('terracotta-hoodie');
    expect(useWorldStore.getState().localPlayer.outfit.accessory).toBe('headset');
    expect(useWorldStore.getState().localPlayer.outfit.bottom).toBe(DEFAULT_OUTFIT.bottom);

    const preset = WARDROBE_CATALOG.sets[1];
    expect(preset).toBeDefined();
    if (!preset) return;

    useWorldStore.getState().applyOutfitPreset(preset.id);
    expect(useWorldStore.getState().localPlayer.outfit).toEqual(preset.outfit);
  });

  it('tracks partner presence and interpolated pose updates', () => {
    const store = useWorldStore.getState();
    expect(store.partner.online).toBe(false);

    store.setPartnerPresence({
      online: true,
      id: 'partner-2',
      displayName: 'Sam',
      worldId: 'university-atrium',
      activity: 'studying',
    });

    const onlinePartner = useWorldStore.getState().partner;
    expect(onlinePartner.online).toBe(true);
    expect(onlinePartner.displayName).toBe('Sam');
    expect(onlinePartner.activity).toBe('studying');
    expect(onlinePartner.lastSeenAt).not.toBeNull();

    useWorldStore.getState().setPartnerPose({
      x: 9.25,
      y: 4.5,
      z: 2,
      dir: 'nw',
      action: 'walk',
    });

    const movedPartner = useWorldStore.getState().partner;
    expect(movedPartner.x).toBe(9.25);
    expect(movedPartner.y).toBe(4.5);
    expect(movedPartner.z).toBe(2);
    expect(movedPartner.dir).toBe('nw');
    expect(movedPartner.action).toBe('walk');

    useWorldStore.getState().setPartnerPresence(null);
    expect(useWorldStore.getState().partner.online).toBe(false);
  });

  it('prunes speech bubbles after 6s TTL without keeping chat history and deduplicates by id', () => {
    const baseTime = 100_000;

    // Push 10 messages spaced 100ms apart
    for (let i = 1; i <= 10; i++) {
      useWorldStore.getState().pushChatBubble({
        id: `msg-${i}`,
        playerId: 'local-player',
        displayName: 'Player 1',
        text: `Message ${i}`,
        createdAt: baseTime + i * 100,
      });
    }

    // Duplicate message id is ignored
    const duplicate = useWorldStore.getState().pushChatBubble({
      id: 'msg-10',
      playerId: 'local-player',
      text: 'Message 10',
      createdAt: baseTime + 1100,
    });
    expect(duplicate).toBeNull();
    expect(useWorldStore.getState().bubbles).toHaveLength(10);
    expect('chatHistory' in useWorldStore.getState()).toBe(false);

    // Add an emote bubble at baseTime + 5600
    useWorldStore.getState().pushEmoteBubble({
      playerId: 'partner',
      emote: 'heart',
      createdAt: baseTime + 5600,
    });

    // At baseTime + 6250: messages 1..2 (createdAt <= 100_200, expiresAt <= 106_200) expire
    useWorldStore.getState().pruneExpiredBubbles(baseTime + BUBBLE_TTL_MS + 250);
    expect(useWorldStore.getState().bubbles.every((b) => b.expiresAt > baseTime + 6250)).toBe(true);

    // At baseTime + 20_000: all bubbles expire
    useWorldStore.getState().pruneExpiredBubbles(baseTime + 20_000);
    expect(useWorldStore.getState().bubbles).toHaveLength(0);
  });

  it('toggles sheets cleanly and enforces mutual exclusion with emote wheel', () => {
    const store = useWorldStore.getState();

    store.toggleSheet('wardrobe');
    expect(useWorldStore.getState().activeSheet).toBe('wardrobe');

    store.toggleSheet('wardrobe');
    expect(useWorldStore.getState().activeSheet).toBe('none');

    store.setEmoteWheelOpen(true);
    expect(useWorldStore.getState().emoteWheelOpen).toBe(true);

    store.toggleSheet('chat');
    expect(useWorldStore.getState().activeSheet).toBe('chat');
    expect(useWorldStore.getState().emoteWheelOpen).toBe(false);

    store.setEmoteWheelOpen(true);
    expect(useWorldStore.getState().emoteWheelOpen).toBe(true);
    // The picker is drawn inside the chat bar, so the chat sheet stays open (LIT-88).
    expect(useWorldStore.getState().activeSheet).toBe('chat');

    store.setActiveSheet('wardrobe');
    expect(useWorldStore.getState().emoteWheelOpen).toBe(false);
    store.setEmoteWheelOpen(true);
    expect(useWorldStore.getState().activeSheet).toBe('none');

    // Rewards popover integrates with sheet mutual exclusion.
    store.toggleSheet('rewards');
    expect(useWorldStore.getState().activeSheet).toBe('rewards');
    expect(useWorldStore.getState().emoteWheelOpen).toBe(false);

    store.toggleSheet('hub-switcher');
    expect(useWorldStore.getState().activeSheet).toBe('hub-switcher');

    store.toggleSheet('rewards');
    expect(useWorldStore.getState().activeSheet).toBe('rewards');
    store.setEmoteWheelOpen(true);
    expect(useWorldStore.getState().activeSheet).toBe('none');
  });

  it('switches hubs only for valid hub IDs, clears bubbles on switch, and updates connection status', () => {
    const store = useWorldStore.getState();
    expect(store.currentHubId).toBe('university-atrium');

    store.pushChatBubble({ playerId: 'local-player', text: 'in atrium' });
    expect(useWorldStore.getState().bubbles).toHaveLength(1);

    store.setCurrentHub('our-loft');
    expect(useWorldStore.getState().currentHubId).toBe('our-loft');
    expect(useWorldStore.getState().bubbles).toEqual([]);

    store.setCurrentHub('nonexistent-hub');
    expect(useWorldStore.getState().currentHubId).toBe('our-loft');

    store.setConnectionStatus('connected');
    expect(useWorldStore.getState().connectionStatus).toBe('connected');
  });

  it('registers travel-planet right after university-atrium and ignores routable hubs in setCurrentHub', () => {
    const store = useWorldStore.getState();
    const hubIds = store.hubs.map((hub) => hub.id);

    expect(hubIds.indexOf('university-atrium')).toBe(0);
    expect(hubIds.indexOf('travel-planet')).toBe(1);

    const travelHub = store.hubs.find((hub) => hub.id === 'travel-planet');
    expect(travelHub).toEqual({
      id: 'travel-planet',
      name: 'Travel Planet',
      icon: '/assets/travel/ui/travel-planet.png',
      subtitle: 'Your journeys around Earth',
      available: true,
      href: '/travel',
    });

    store.pushChatBubble({ playerId: 'local-player', text: 'staying in sunlit' });
    expect(useWorldStore.getState().bubbles).toHaveLength(1);

    // Selecting a routable hub does not mutate currentHubId or clear world bubbles.
    store.setCurrentHub('travel-planet');
    expect(useWorldStore.getState().currentHubId).toBe('university-atrium');
    expect(useWorldStore.getState().bubbles).toHaveLength(1);
  });
});
