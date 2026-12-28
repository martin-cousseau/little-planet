// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNb3PetPreviewCache, getNb3PetPreviewDataUrl } from '@/engine/nb3PetRecolor';
import { defaultPetCoat, PET_PALETTES } from '@/engine/petPalettes';
import { PET_NB3_CELL_HEIGHT, PET_NB3_CELL_WIDTH, PET_NB3_SHEET_COLS, PET_NB3_SHEET_ROWS } from '@/engine/petSprites';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { normalizePetRow } from '@/lib/supabase/client';
import { PetsDrawer } from '../PetsDrawer';
import { usePetStore } from '../petStore';
import { PET_SPECIES } from '../species';

describe('PetsDrawer NB3 previews and species coat picker', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;

  beforeEach(() => {
    clearNb3PetPreviewCache();
    usePetStore.getState().reset();
  });

  afterEach(async () => {
    await view?.unmount();
    view = null;
    clearNb3PetPreviewCache();
    usePetStore.getState().reset();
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
});
