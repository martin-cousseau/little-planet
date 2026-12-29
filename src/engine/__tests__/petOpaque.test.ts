import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import { PET_DEFAULT_PALETTES } from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { PetDeathStage, PetEntity, PetSpecies } from '../types';

function makePet(id: string, species: PetSpecies, overrides: Partial<PetEntity> = {}): PetEntity {
  const pos = overrides.position ?? tileToWorldCenter(2, 2, 0);
  return {
    id,
    name: id,
    species,
    variant: 'classic',
    palette: PET_DEFAULT_PALETTES[species],
    mood: 'happy',
    routineState: 'idle',
    groundZ: overrides.groundZ ?? pos.z,
    arcOffsetZ: overrides.arcOffsetZ ?? 0,
    isPerched: overrides.isPerched ?? false,
    subAnimPhase: 0,
    position: pos,
    facing: 'SE',
    action: 'idle',
    animPhaseOffset: 0,
    ...overrides,
  };
}

interface RecordedDraw {
  image: { src?: string };
  globalAlpha: number;
  globalCompositeOperation: string;
}

describe('LIT-87: living pets must NEVER render transparent or see-through', () => {
  it('keeps living pets strictly opaque (globalAlpha === 1, source alpha 255) even when ctx had a leaked globalAlpha < 1 or stale deathStage beforehand', async () => {
    // The save and restore of this context do nothing, like after an error in a shadow or an overlay.
    const recorded: RecordedDraw[] = [];
    const ctx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      globalAlpha: 0.25,
      globalCompositeOperation: 'multiply',
      fillStyle: '',
      strokeStyle: '',
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      // Deliberately no-op save/restore so drawPetShadow's globalAlpha assignment leaks into the body draw if unguarded!
      save: vi.fn(),
      restore: vi.fn(),
      drawImage: vi.fn((image: RecordedDraw['image']) => {
        recorded.push({
          image,
          globalAlpha: ctx.globalAlpha,
          globalCompositeOperation: ctx.globalCompositeOperation,
        });
      }),
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => ctx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const livingPet = makePet('leaky-bunny', 'bunny', {
      arcOffsetZ: 0.4, // forces drawPetShadow to set globalAlpha < 1 right before the pet body draw!
      deathStage: 'invalid-stale' as unknown as PetDeathStage,
    });

    const renderer = new IsoRenderer(
      canvas,
      {
        hubId: 'lit87-leak',
        gridWidth: 6,
        gridHeight: 6,
        floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
        stairs: [],
        furniture: [],
        players: [],
        pets: [livingPet],
      },
      {
        imageLoader: async (src) => {
          if (src.startsWith('/assets/pets/')) {
            return { src, width: 512, height: 512 } as HTMLImageElement;
          }
          return { src, width: 160, height: 160 } as HTMLImageElement;
        },
      },
    );

    renderer.renderFrame(0);
    await Promise.resolve();
    recorded.length = 0;

    // Poison ctx right before the frame too.
    ctx.globalAlpha = 0.2;
    ctx.globalCompositeOperation = 'screen';
    renderer.renderFrame(16);

    const petDraws = recorded.filter((d) => d.image.src === '/assets/pets/bunny_nb3_4x4.png');

    expect(petDraws).toHaveLength(1);
    expect(petDraws[0]!.globalAlpha).toBe(1);
    expect(petDraws[0]!.globalCompositeOperation).toBe('source-over');

    renderer.destroy();
  });
});
