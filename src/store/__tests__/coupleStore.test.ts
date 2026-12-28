import { beforeEach, describe, expect, it } from 'vitest';
import { ATRIUM_SPAWNS } from '@/engine/atriumWorld';
import { PARTNER_NICKNAME_MAX } from '@/lib/partnerNickname';
import {
  DEFAULT_OUTFIT, DEFAULT_PARTNER_OUTFIT, useWorldStore, WARDROBE_CATALOG, type CoupleSession,
} from '@/store/worldStore';

const store = useWorldStore.getState;
const session: CoupleSession = {
  spaceId: 'space', worldId: 'world', userId: 'me-id', partnerUserId: 'partner-id',
  partnerNickname: 'Baby', spawnIndex: 1, worlds: [],
  localOutfit: { ...DEFAULT_OUTFIT, top: 'espresso-tee' },
  partnerOutfit: { ...DEFAULT_PARTNER_OUTFIT, accessory: 'scarf' },
  wardrobes: { 'me-id': { body: 'neutral' } },
};

beforeEach(() => store().resetStore());

describe('partnerNickname', () => {
  it('defaults to Partner, can change any number of times and resets on blank', () => {
    expect(store().partnerNickname).toBe('Partner');
    for (const name of ['Baby', '  Moon  ', 'Captain']) {
      store().setPartnerNickname(name);
      expect(store().partnerNickname).toBe(name.trim());
    }
    for (const blank of ['', '   ', null]) {
      store().setPartnerNickname('Baby');
      store().setPartnerNickname(blank);
      expect(store().partnerNickname).toBe('Partner');
    }
  });

  it('caps names at 40 characters without splitting an emoji', () => {
    store().setPartnerNickname('x'.repeat(60));
    expect(store().partnerNickname).toHaveLength(PARTNER_NICKNAME_MAX);
    store().setPartnerNickname('x'.repeat(39) + '💛');
    expect(store().partnerNickname).toBe('x'.repeat(39));
  });

  it('is not changed by the name in partner presence', () => {
    store().setPartnerNickname('Baby');
    store().setPartnerPresence({ online: true, displayName: 'Someone' });
    expect(store().partnerNickname).toBe('Baby');
  });

  it('labels chat history from this player’s point of view', () => {
    store().hydrateSession(session);
    store().pushChatBubble({ playerId: 'me-id', text: 'hi' });
    store().pushChatBubble({ playerId: 'partner-id', text: 'hey' });
    expect(store().chatHistory.map((entry) => entry.displayName)).toEqual(['Me', 'Baby']);
  });
});

describe('dressing either avatar', () => {
  it('changes only the chosen avatar', () => {
    store().updateOutfitPart('top', 'denim-overshirt', 'partner');
    expect(store().partner.outfit).toEqual({ ...DEFAULT_PARTNER_OUTFIT, top: 'denim-overshirt' });
    expect(store().localPlayer.outfit).toEqual(DEFAULT_OUTFIT);

    const preset = WARDROBE_CATALOG.sets[3]!;
    store().applyOutfitPreset(preset.id, 'partner');
    expect(store().partner.outfit).toEqual(preset.outfit);
    expect(store().localPlayer.outfit).toEqual(DEFAULT_OUTFIT);

    store().updateOutfitPart('top', 'espresso-tee', 'me');
    expect(store().localPlayer.outfit.top).toBe('espresso-tee');
    expect(store().partner.outfit).toEqual(preset.outfit);
  });

  it('copies outfits instead of holding on to the caller’s object', () => {
    const outfit = { ...DEFAULT_OUTFIT };
    store().setPartnerOutfit(outfit);
    outfit.top = 'changed';
    expect(store().partner.outfit).toEqual(DEFAULT_OUTFIT);
    store().applyOutfitPreset('atrium-study', 'partner');
    expect(store().partner.outfit).not.toBe(WARDROBE_CATALOG.sets[0]!.outfit);
  });
});

describe('hydrateSession', () => {
  it('loads both outfits, the nickname and opposite spawns', () => {
    store().hydrateSession(session);
    expect(store()).toMatchObject({
      spaceId: 'space', worldId: 'world', userId: 'me-id', partnerUserId: 'partner-id', partnerNickname: 'Baby',
      localPlayer: { id: 'me-id', outfit: session.localOutfit, ...ATRIUM_SPAWNS[1] },
      partner: { id: 'partner-id', outfit: session.partnerOutfit, online: false, ...ATRIUM_SPAWNS[0] },
    });
  });

  it('drops everything from the previous player', () => {
    store().hydrateSession(session);
    store().pushChatBubble({ playerId: 'me-id', text: 'secret' });
    store().hydrateSession({ ...session, userId: 'other', partnerNickname: null });
    expect(store().chatHistory).toEqual([]);
    expect(store().partnerNickname).toBe('Partner');
    store().resetStore();
    expect(store()).toMatchObject({ spaceId: null, partnerUserId: null, wardrobes: {} });
  });

  it('links a partner who joins later', () => {
    store().hydrateSession({ ...session, partnerUserId: null });
    store().linkPartner({ partnerUserId: 'late', partnerOutfit: DEFAULT_OUTFIT, wardrobes: {} });
    expect(store()).toMatchObject({ partnerUserId: 'late', partner: { id: 'late', outfit: DEFAULT_OUTFIT } });
  });
});
