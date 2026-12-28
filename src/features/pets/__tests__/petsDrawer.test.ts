// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mount } from '@/features/shared/__tests__/dom';
import { PetsDrawer } from '../PetsDrawer';
import { usePetStore } from '../petStore';
import { PET_SPECIES } from '../species';

describe('PetsDrawer NB3 previews', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;

  beforeEach(() => {
    usePetStore.getState().reset();
  });

  afterEach(async () => {
    await view?.unmount();
    view = null;
    usePetStore.getState().reset();
  });

  it('renders crisp NB3 pet sprite crops for all 6 species in the adopt selector with zero pixelated SVG PetSprites', async () => {
    view = await mount(createElement(PetsDrawer, { onClose: () => {} }));

    for (const { id } of PET_SPECIES) {
      const preview = document.querySelector<HTMLElement>(`[data-nb3-pet="${id}"]`);
      expect(preview).not.toBeNull();
      expect(preview?.getAttribute('data-nb3-pose')).toBe('idle');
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
    expect(shiba?.style.backgroundImage).toContain('/assets/pets/shiba_nb3_4x4.png');
    expect(shiba?.style.backgroundPosition).toBe('0% 0%');

    expect(cat?.getAttribute('data-nb3-pose')).toBe('rest');
    expect(cat?.style.backgroundImage).toContain('/assets/pets/cat_nb3_4x4.png');
    expect(cat?.style.backgroundPosition).toBe('100% 0%');

    expect(document.querySelector('svg[shape-rendering="crispEdges"]')).toBeNull();
  });
});
