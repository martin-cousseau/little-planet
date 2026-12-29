// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNb3PetPreviewCache, getNb3PetPreviewDataUrl } from '@/engine/nb3PetRecolor';
import { defaultPetCoat, PET_PALETTES } from '@/engine/petPalettes';
import { PET_NB3_CELL_HEIGHT, PET_NB3_CELL_WIDTH, PET_NB3_SHEET_COLS, PET_NB3_SHEET_ROWS } from '@/engine/petSprites';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { LOCAL_OWNER } from '@/features/shared/sync';
import { normalizePetRow } from '@/lib/supabase/client';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { mockProxy, SCOPE } from '@/features/shared/__tests__/server';
import { PetsDrawer } from '../PetsDrawer';
import { usePetStore } from '../petStore';
import { PET_SPECIES } from '../species';

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function fundGuest(amount: number) {
  usePlanetRewardsStore.setState({
    spaceId: null,
    userId: null,
    mode: 'local',
    hasBalance: true,
    balanceError: false,
    balanceStale: false,
    balance: amount,
    localGymBalance: 0,
    localLedger: [
      {
        spaceId: LOCAL_OWNER,
        userId: LOCAL_OWNER,
        delta: amount,
        reason: 'test_seed',
        sourceRef: `seed:${amount}`,
      },
    ],
  });
}

describe('PetsDrawer NB3 previews and species coat picker', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;

  beforeEach(() => {
    clearNb3PetPreviewCache();
    usePetStore.getState().reset();
    usePlanetRewardsStore.getState().reset();
    useWorldStore.setState({ spaceId: null, userId: null, worldId: null });
  });

  afterEach(async () => {
    await view?.unmount();
    view = null;
    clearNb3PetPreviewCache();
    usePetStore.getState().reset();
    usePlanetRewardsStore.getState().reset();
    useWorldStore.setState({ spaceId: null, userId: null, worldId: null });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders crisp NB3 pet sprite crops for all 6 species in the adopt selector with zero pixelated SVG PetSprites', async () => {
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));

    for (const { id } of PET_SPECIES) {
      const preview = document.querySelector<HTMLElement>(`[data-nb3-pet="${id}"]`);
      expect(preview).not.toBeNull();
      expect(preview?.getAttribute('data-nb3-pose')).toBe('idle');
      expect(preview?.getAttribute('data-nb3-variant')).toBe(defaultPetCoat(id).id);
      expect(preview?.style.backgroundImage).toContain(`/assets/pets/${id}_nb3_4x4.png`);
      expect(preview?.style.backgroundSize).toBe('400% 400%');
      expect(preview?.style.backgroundPosition).toBe('0% 0%');
      expect(preview?.className).not.toContain('pixelated');
    }

    expect(document.querySelector('svg[shape-rendering="crispEdges"]')).toBeNull();
  });

  it('renders crisp NB3 idle and sleepy rest frames in the adopted pets list', async () => {
    fundGuest(100);
    const store = usePetStore.getState();
    const awake = (await store.adoptPet({ species: 'shiba', name: 'Yuzu' }))!;
    const sleepy = (await store.adoptPet({ species: 'cat', name: 'Miso' }))!;
    store.setVitals(awake.id, { mood: 'happy', energy: 80 });
    store.setVitals(sleepy.id, { mood: 'sleepy', energy: 20 });

    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));

    const shiba = document.querySelector<HTMLElement>('[data-nb3-pet="shiba"]');
    const cat = document.querySelector<HTMLElement>('[data-nb3-pet="cat"]');
    expect(shiba?.getAttribute('data-nb3-pose')).toBe('idle');
    expect(shiba?.getAttribute('data-nb3-variant')).toBe('red-sesame');
    expect(shiba?.style.backgroundImage).toContain('/assets/pets/shiba_nb3_4x4.png');
    expect(shiba?.style.backgroundPosition).toBe('0% 0%');

    expect(cat?.getAttribute('data-nb3-pose')).toBe('rest');
    expect(cat?.getAttribute('data-nb3-variant')).toBe('ginger-marmalade');
    expect(cat?.style.backgroundImage).toContain('/assets/pets/cat_nb3_4x4.png');
    expect(cat?.style.backgroundPosition).toBe('100% 0%');

    expect(document.querySelector('svg[shape-rendering="crispEdges"]')).toBeNull();
  });

  it('shows species-specific swatches in AdoptForm and updates active coat + NB3 preview live', async () => {
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));

    // Cat starts selected with all 6 cat swatches.
    expect(document.querySelectorAll('[data-coat-id]')).toHaveLength(PET_PALETTES.cat.length);
    expect(document.body.textContent).toContain('Coat · Ginger Marmalade');

    const tuxedoBtn = document.querySelector<HTMLButtonElement>('[data-coat-id="tuxedo-ink"]')!;
    await click(tuxedoBtn);

    expect(tuxedoBtn.getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain('Coat · Tuxedo Ink');
    const catPreview = document.querySelector<HTMLElement>('[data-nb3-pet="cat"]');
    expect(catPreview?.getAttribute('data-nb3-variant')).toBe('tuxedo-ink');

    // Switch species to Owl -> resets to Owl default coat and displays all 5 owl coats.
    const owlBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Owl')!;
    await click(owlBtn);

    expect(document.querySelectorAll('[data-coat-id]')).toHaveLength(PET_PALETTES.owl.length);
    expect(document.body.textContent).toContain('Coat · Tawny Bark');

    const duskBtn = document.querySelector<HTMLButtonElement>('[data-coat-id="dusk-slate"]')!;
    await click(duskBtn);
    expect(duskBtn.getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain('Coat · Dusk Slate');
    expect(document.querySelector<HTMLElement>('[data-nb3-pet="owl"]')?.getAttribute('data-nb3-variant')).toBe('dusk-slate');
  });

  it('highlights normalized legacy coats in PetCard edit form and applies coat changes live', async () => {
    // Hydrate a legacy DB row with variant='smoke' -> normalizes to 'silver-tabby'.
    const hydrated = normalizePetRow({
      id: 'legacy-cat-1',
      space_id: 'space',
      species: 'cat',
      name: 'Miso',
      variant: 'smoke',
    });
    usePetStore.setState({ pets: [hydrated] });

    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    expect(document.body.textContent).toContain('Silver Tabby cat');

    await click(byLabel('Edit Miso') as HTMLElement);
    expect(document.body.textContent).toContain('Coat · Silver Tabby');
    expect(document.querySelector<HTMLButtonElement>('[data-coat-id="silver-tabby"]')?.getAttribute('aria-pressed')).toBe('true');

    const calicoBtn = document.querySelector<HTMLButtonElement>('[data-coat-id="warm-calico"]')!;
    await click(calicoBtn);

    expect(usePetStore.getState().pets[0]!.variant).toBe('warm-calico');
    expect(calicoBtn.getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain('Coat · Warm Calico');
    expect(document.querySelector<HTMLElement>('[data-nb3-pet="cat"]')?.getAttribute('data-nb3-variant')).toBe('warm-calico');
  });

  it('switches Nb3PetPreview to a recolored data:image/png URL at 100% 100% for non-default coats once decoded', async () => {
    // Provide a minimal 2D canvas context in happy-dom so preview recoloring produces a data URL.
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      if (tagName.toLowerCase() === 'canvas') {
        let buf = new Uint8ClampedArray(PET_NB3_CELL_WIDTH * PET_NB3_CELL_HEIGHT * 4);
        const fakeCtx = {
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          imageSmoothingEnabled: false,
          clearRect: () => {
            buf = new Uint8ClampedArray(PET_NB3_CELL_WIDTH * PET_NB3_CELL_HEIGHT * 4);
          },
          drawImage: () => {
            for (let i = 0; i < buf.length; i += 4) {
              buf[i] = 228;
              buf[i + 1] = 163;
              buf[i + 2] = 89;
              buf[i + 3] = 255;
            }
          },
          getImageData: () => ({ data: new Uint8ClampedArray(buf), width: PET_NB3_CELL_WIDTH, height: PET_NB3_CELL_HEIGHT }),
          putImageData: (img: { data: Uint8ClampedArray }) => {
            buf = new Uint8ClampedArray(img.data);
          },
        };
        return {
          width: PET_NB3_CELL_WIDTH,
          height: PET_NB3_CELL_HEIGHT,
          getContext: () => fakeCtx,
          toDataURL: () => `data:image/png;base64,${Buffer.from(buf.subarray(0, 16)).toString('base64')}`,
        } as unknown as HTMLCanvasElement;
      }
      return origCreate(tagName, options);
    }) as typeof document.createElement);

    // Pre-populate the decoded cat sheet via getNb3PetPreviewDataUrl with a mock loader.
    const prewarmed = await getNb3PetPreviewDataUrl(
      'cat',
      'tuxedo-ink',
      'idle',
      async () =>
        ({
          width: PET_NB3_CELL_WIDTH * PET_NB3_SHEET_COLS,
          height: PET_NB3_CELL_HEIGHT * PET_NB3_SHEET_ROWS,
        }) as HTMLImageElement,
    );
    expect(prewarmed).toMatch(/^data:image\/png;base64,/);

    fundGuest(100);
    const store = usePetStore.getState();
    const pet = (await store.adoptPet({ species: 'cat', variant: 'tuxedo-ink', name: 'Inky' }))!;
    expect(pet.variant).toBe('tuxedo-ink');

    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    const catPreview = document.querySelector<HTMLElement>('[data-nb3-pet="cat"]');
    expect(catPreview?.getAttribute('data-nb3-variant')).toBe('tuxedo-ink');
    expect(catPreview?.style.backgroundImage).toContain('data:image/png;base64,');
    expect(catPreview?.style.backgroundSize).toBe('100% 100%');
    expect(catPreview?.style.backgroundPosition).toBe('0% 0%');

    vi.restoreAllMocks();
  });

  it('shows adoption cost, disables when loading/error/below 20, enables at 20, and plays sound once on confirmed adoption', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockImplementation(() => null as never);

    // 1. Below cost (19 coins): disabled with clear accessible explanation.
    fundGuest(19);
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    const submitBtn = () =>
      document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    expect(submitBtn().textContent).toContain(`Adopt Miso · ${PET_ADOPTION_COST} Sunlit Coins`);
    expect(submitBtn().disabled).toBe(true);
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      `You need ${PET_ADOPTION_COST} Sunlit Coins. Your planet has 19.`,
    );
    await view.unmount();

    // 2. Loading & unavailable remote states disable submit and offer retry on error.
    useWorldStore.setState({ spaceId: SCOPE.spaceId, userId: SCOPE.userId, worldId: SCOPE.worldId });
    usePlanetRewardsStore.getState().setScope({ spaceId: SCOPE.spaceId, userId: SCOPE.userId });
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') throw 503;
      return [];
    });
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    await vi.waitFor(() => {
      expect(button('Retry balance')).not.toBeNull();
    });
    expect(submitBtn().disabled).toBe(true);
    await view.unmount();

    // 3. Enabled at exactly 20 coins in guest preview -> adopts, charges 20, switches tab, plays sound once.
    useWorldStore.setState({ spaceId: null, userId: null, worldId: null });
    usePlanetRewardsStore.getState().reset();
    fundGuest(20);
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    expect(submitBtn().disabled).toBe(false);
    expect(submitBtn().textContent).toBe(`Adopt Miso · ${PET_ADOPTION_COST} Sunlit Coins`);
    expect(document.querySelector('form')?.textContent).not.toContain('Planet balance');
    expect(document.querySelector('form')?.textContent).not.toContain('Adoption cost');
    expect(document.querySelector('[role="status"]')).toBeNull();
    await click(submitBtn());
    expect(usePetStore.getState().pets).toHaveLength(1);
    expect(usePlanetRewardsStore.getState().balance).toBe(0);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalledWith('pet.adopt', { species: 'cat' });
    expect(document.body.textContent).toContain('At home (1)');
  });

  it('shows server INSUFFICIENT_COINS rejection after partner spend, keeps form intact, and supports same-key retry below 20', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockImplementation(() => null as never);
    let serverBalance = 25;
    let adoptAttempt = 0;
    const seenPetIds: string[] = [];

    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return serverBalance;
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        adoptAttempt += 1;
        seenPetIds.push(String(call.args?.p_pet_id));
        if (adoptAttempt === 1) {
          // Partner spent coins right before submit!
          serverBalance = 5;
          throw { status: 400, code: 'INSUFFICIENT_COINS', message: 'INSUFFICIENT_COINS' };
        }
        if (adoptAttempt === 2) {
          // Network hiccup after commit!
          serverBalance = 5;
          throw 503;
        }
        return {
          charged: false,
          balance: 5,
          pet: {
            id: call.args?.p_pet_id,
            space_id: SCOPE.spaceId,
            world_id: SCOPE.worldId,
            species: call.args?.p_species,
            species_id: call.args?.p_species,
            variant: call.args?.p_variant,
            name: call.args?.p_name,
            x: call.args?.p_x,
            y: call.args?.p_y,
            created_at: '2026-12-28T12:00:00Z',
            updated_at: '2026-12-28T12:00:00Z',
          },
        };
      }
      return [];
    });

    useWorldStore.setState({ spaceId: SCOPE.spaceId, userId: SCOPE.userId, worldId: SCOPE.worldId });
    await usePlanetRewardsStore.getState().hydrate(SCOPE);
    await usePetStore.getState().hydrate(SCOPE);

    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    const nameInput = document.querySelector<HTMLInputElement>('form input')!;
    await setInput(nameInput, 'Kuma');

    const submitBtn = () =>
      document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await click(submitBtn());

    // Form preserved, actionable alert shown, balance refetched to 5, zero sound played.
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Not enough Sunlit Coins');
    expect(nameInput.value).toBe('Kuma');
    expect(usePlanetRewardsStore.getState().balance).toBe(5);
    expect(playSpy).not.toHaveBeenCalled();

    // Now simulate funded balance (25) -> attempt 2 drops reply (503) -> balance falls to 5 ->
    // "Retry this adoption" button stays enabled even at 5 coins and replays the SAME petId!
    serverBalance = 25;
    await usePlanetRewardsStore.getState().refresh();
    await click(submitBtn());

    expect(usePetStore.getState().pendingAdoption?.status).toBe('uncertain');
    expect(submitBtn().textContent).toContain('Retry this adoption');
    expect(submitBtn().disabled).toBe(false);
    expect(playSpy).not.toHaveBeenCalled();

    await click(submitBtn());
    expect(seenPetIds[1]).toBe(seenPetIds[2]);
    expect(usePetStore.getState().pets).toHaveLength(1);
    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('does not resend an obsolete name when saving a coat-only edit after partner renamed the pet', async () => {
    let serverPet = normalizePetRow({
      id: 'pet-edit-1',
      space_id: SCOPE.spaceId,
      species: 'cat',
      name: 'Miso',
      variant: 'ginger-marmalade',
      updated_at: '2026-12-28T12:00:00Z',
    });
    const calls = mockProxy((call) => {
      if (call.table === 'pets' && call.method === 'select') return [serverPet];
      if (call.table === 'pets' && call.method === 'update') {
        serverPet = {
          ...serverPet,
          ...(call.values as Partial<typeof serverPet>),
          updated_at: '2026-12-28T12:02:00Z',
        };
        return [serverPet];
      }
      return [];
    });

    await usePetStore.getState().hydrate(SCOPE);
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    await click(byLabel('Edit Miso') as HTMLElement);

    // Partner renames Miso -> Matcha while user is only picking a new coat.
    serverPet = {
      ...serverPet,
      name: 'Matcha',
      updated_at: '2026-12-28T12:01:00Z',
    };
    await act(async () => {
      usePetStore.getState().applyRemoteUpdate(serverPet);
    });

    await click(document.querySelector<HTMLButtonElement>('[data-coat-id="tuxedo-ink"]')!);
    await click(button('Save')!);

    const updateBodies = calls
      .filter((c) => c.table === 'pets' && c.method === 'update')
      .map((c) => c.values);
    expect(updateBodies).toEqual([{ variant: 'tuxedo-ink' }]);
    expect(usePetStore.getState().pets[0]!.name).toBe('Matcha');
  });

  it('displays the dynamic adoption price on the button and insufficient-funds message, and refreshes on PRICE_CHANGED without tip text', async () => {
    let serverBalance = 25;
    let serverPrice = 30;
    const sentExpectedCosts: unknown[] = [];

    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return serverBalance;
      if (call.action === 'rpc' && call.name === 'get_pet_adoption_quote') {
        return {
          price: serverPrice,
          base_cost: 20,
          surcharge: 10,
          neglect_deaths: (serverPrice - 20) / 10,
          settled_count: 0,
          server_now: '2026-12-28T12:00:00.000Z',
        };
      }
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        sentExpectedCosts.push(call.args?.p_expected_cost);
        if (call.args?.p_expected_cost !== serverPrice) {
          throw { status: 400, code: 'PRICE_CHANGED', message: 'PRICE_CHANGED' };
        }
        serverBalance -= serverPrice;
        return {
          charged: true,
          cost: serverPrice,
          adoption_price: serverPrice,
          balance: serverBalance,
          pet: {
            id: call.args?.p_pet_id,
            space_id: SCOPE.spaceId,
            world_id: SCOPE.worldId,
            species: call.args?.p_species,
            species_id: call.args?.p_species,
            variant: call.args?.p_variant,
            name: call.args?.p_name,
            x: call.args?.p_x,
            y: call.args?.p_y,
            created_at: '2026-12-28T12:00:00.000Z',
            updated_at: '2026-12-28T12:00:00.000Z',
          },
        };
      }
      return [];
    });

    useWorldStore.setState({ spaceId: SCOPE.spaceId, userId: SCOPE.userId, worldId: SCOPE.worldId });
    await usePlanetRewardsStore.getState().hydrate(SCOPE);
    await usePetStore.getState().hydrate(SCOPE);

    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    const submitBtn = () =>
      document.querySelector<HTMLButtonElement>('form button[type="submit"]')!;

    // Balance 25 < dynamic price 30 -> disabled with dynamic button & status copy, no tip/explanatory cards.
    expect(submitBtn().textContent).toBe('Adopt Miso · 30 Sunlit Coins');
    expect(submitBtn().disabled).toBe(true);
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      'You need 30 Sunlit Coins. Your planet has 25.',
    );
    expect(document.querySelector('form')?.textContent).not.toContain('neglect');
    expect(document.querySelector('form')?.textContent).not.toContain('Tip');

    // Fund balance to 50 and simulate server price jumping to 40 before the user clicks Adopt at 30.
    serverBalance = 50;
    await usePlanetRewardsStore.getState().refresh();
    expect(submitBtn().disabled).toBe(false);

    serverPrice = 40;
    await click(submitBtn());

    // PRICE_CHANGED clears pending request, shows message, and updates button to 40 Sunlit Coins.
    expect(sentExpectedCosts).toEqual([30]);
    expect(usePetStore.getState().pendingAdoption).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'The adoption price changed. Review the new price and try again.',
    );
    expect(submitBtn().textContent).toBe('Adopt Miso · 40 Sunlit Coins');
    expect(submitBtn().disabled).toBe(false);

    // Tapping again adopts at 40 Sunlit Coins cleanly.
    await click(submitBtn());
    expect(sentExpectedCosts).toEqual([30, 40]);
    expect(usePetStore.getState().pets).toHaveLength(1);
    expect(serverBalance).toBe(10);
  });
});
