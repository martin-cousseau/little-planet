import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter, worldToScreen } from '../isoMath';
import { PET_DEFAULT_PALETTES, PET_NB3_CELL_WIDTH } from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, PetAnchor, PetEntity, PetSpecies, PlayerEntity, WorldSceneState } from '../types';

const FULL_WALL_URL = 'full-wall.png';

const OUTFIT: OutfitConfig = {
  body: 'body_studio64_neutral',
  skin: 'warm-honey',
  pants: 'camel-chinos',
  shoes: 'atrium-loafers',
  top: 'denim-overshirt',
  hair: 'messy-crop',
  hat: null,
};

function makePet(id: string, species: PetSpecies, x: number, y: number, overrides: Partial<PetEntity> = {}): PetEntity {
  const z = overrides.groundZ ?? 0;
  const arcOffsetZ = overrides.arcOffsetZ ?? 0;
  return {
    id,
    name: id,
    species,
    variant: 'classic',
    palette: PET_DEFAULT_PALETTES[species],
    mood: 'happy',
    routineState: 'idle',
    position: { x, y, z: z + arcOffsetZ },
    groundZ: z,
    arcOffsetZ,
    depthBaseZ: overrides.depthBaseZ ?? z,
    isPerched: overrides.isPerched ?? false,
    subAnimPhase: 0,
    facing: 'SE',
    action: 'idle',
    animPhaseOffset: 0,
    ...overrides,
  };
}

function makePlayer(id: string, x: number, y: number, isLocal = true): PlayerEntity {
  return {
    id,
    displayName: isLocal ? 'You' : 'Partner',
    isLocal,
    position: { x, y, z: 0 },
    velocity: { vx: 0, vy: 0 },
    action: 'idle',
    facing: 'SE',
    animPhaseOffset: 0,
    outfit: OUTFIT,
  };
}

function makePixelCanvasFactory() {
  return (width: number, height: number) => {
    let pixels = new Uint8ClampedArray(width * height * 4);
    const ctx = {
      imageSmoothingEnabled: false,
      fillStyle: '',
      clearRect: () => { pixels = new Uint8ClampedArray(width * height * 4); },
      fillRect: (x: number, y: number, w: number, h: number) => {
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(width, Math.ceil(x + w));
        const y1 = Math.min(height, Math.ceil(y + h));
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const o = (py * width + px) * 4;
            pixels[o] = 200;
            pixels[o + 1] = 160;
            pixels[o + 2] = 120;
            pixels[o + 3] = 255;
          }
        }
      },
      drawImage: vi.fn((image: { src?: string }) => {
        if (image.src !== FULL_WALL_URL) return;
        // Massive foreground depth value occluding every pixel across the entire depth map.
        for (let o = 0; o < pixels.length; o += 4) {
          pixels.set([255, 0, 255, 255], o);
        }
      }),
      getImageData: () => ({ data: pixels, width, height }),
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: (img: { data: Uint8ClampedArray }) => { pixels = new Uint8ClampedArray(img.data); },
      save: vi.fn(),
      restore: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
    };
    return { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
  };
}

function makeRenderer(scene: Partial<WorldSceneState> = {}, onPetAnchors?: (anchors: PetAnchor[]) => void) {
  const ctx = {
    imageSmoothingEnabled: true,
    setTransform: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    strokeText: vi.fn(),
    fillText: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    fillStyle: '',
  };
  const canvas = {
    clientWidth: 800,
    clientHeight: 600,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as HTMLCanvasElement;

  const fullScene: WorldSceneState = {
    hubId: 'pick-test',
    renderMode: 'modular_grid',
    gridWidth: 12,
    gridHeight: 12,
    floorHeightmap: Array.from({ length: 12 }, () => Array(12).fill(0)),
    stairs: [],
    furniture: [],
    players: [],
    pets: [],
    ...scene,
  };

  const renderer = new IsoRenderer(canvas, fullScene, {
    onPetAnchors,
    imageLoader: async (src) => ({ src, width: 256, height: 256 }) as HTMLImageElement,
    canvasFactory: makePixelCanvasFactory(),
  });
  return { renderer, canvas, ctx };
}

describe('IsoRenderer.pickPet & PetAnchor emission', () => {
  it('returns null when there are 0 pets', () => {
    const onPetAnchors = vi.fn();
    const { renderer } = makeRenderer({ pets: [] }, onPetAnchors);
    renderer.renderFrame(16);
    expect(renderer.pickPet({ x: 400, y: 300 })).toBeNull();
    expect(renderer.getPetAnchors()).toEqual([]);
    expect(onPetAnchors).toHaveBeenLastCalledWith([]);
    renderer.destroy();
  });

  it('picks a pet on direct hit and returns the frontmost pet when overlapping in painter order', () => {
    const backCat = makePet('back-cat', 'cat', 4.5, 4.5);
    const frontDog = makePet('front-dog', 'dog', 4.9, 4.9);
    const { renderer } = makeRenderer({ pets: [frontDog, backCat] });
    renderer.renderFrame(16);

    const frontScreen = worldToScreen(frontDog.position, renderer.camera);
    const backScreen = worldToScreen(backCat.position, renderer.camera);

    // Point near frontDog's body hits frontDog even though backCat is nearby.
    expect(renderer.pickPet({ x: frontScreen.x, y: frontScreen.y - 16 * renderer.camera.zoom })).toBe('front-dog');
    // Point clearly on backCat away from frontDog's tight box hits backCat.
    const solo = makeRenderer({ pets: [backCat] });
    solo.renderer.renderFrame(16);
    const soloScreen = worldToScreen(backCat.position, solo.renderer.camera);
    expect(solo.renderer.pickPet({ x: soloScreen.x, y: soloScreen.y - 16 * solo.renderer.camera.zoom })).toBe('back-cat');
    // Tap far away returns null.
    expect(solo.renderer.pickPet({ x: backScreen.x + 260, y: backScreen.y + 200 })).toBeNull();

    solo.renderer.destroy();
    renderer.destroy();
  });

  it('blocks taps onto a pet when a player stands directly in front of it', () => {
    const petBehind = makePet('hidden-cat', 'cat', 5.0, 5.0);
    const playerInFront = makePlayer('local', 5.4, 5.4, true);
    const { renderer } = makeRenderer({ players: [playerInFront], pets: [petBehind] });
    renderer.renderFrame(16);

    const petScreen = worldToScreen(petBehind.position, renderer.camera);
    // Tap directly where the foreground player stands in front of the pet -> returns null so we don't pet through the avatar.
    expect(renderer.pickPet({ x: petScreen.x, y: petScreen.y - 18 * renderer.camera.zoom })).toBeNull();

    // Reverse order: pet in front of player -> pet wins!
    renderer.setScene({
      hubId: 'pick-test',
      renderMode: 'modular_grid',
      gridWidth: 12,
      gridHeight: 12,
      floorHeightmap: Array.from({ length: 12 }, () => Array(12).fill(0)),
      stairs: [],
      furniture: [],
      players: [makePlayer('local', 4.5, 4.5, true)],
      pets: [makePet('front-cat', 'cat', 5.6, 5.6)],
    });
    renderer.renderFrame(32);
    const frontPetScreen = worldToScreen({ x: 5.6, y: 5.6, z: 0 }, renderer.camera);
    expect(renderer.pickPet({ x: frontPetScreen.x, y: frontPetScreen.y - 14 * renderer.camera.zoom })).toBe('front-cat');
    renderer.destroy();
  });

  it('provides at least a 44x44 CSS-px mobile touch target even at low zoom (0.6)', () => {
    const bunny = makePet('tiny-bunny', 'bunny', 6.0, 6.0);
    const { renderer } = makeRenderer({ pets: [bunny] });
    renderer.setZoom(0.6);
    for (let t = 0; t <= 1200; t += 16) renderer.renderFrame(t);
    expect(renderer.camera.zoom).toBeCloseTo(0.6, 1);

    const anchor = renderer.getPetAnchors()[0]!;
    // Center of bunny sprite is ~20 world px above feet. At zoom 0.6, tight width is ~28px (< 44px),
    // so an offset of +19 CSS px from center is outside tight bounds yet inside the 44px padded touch target.
    const centerY = anchor.screenY - 20 * 0.96 * renderer.camera.zoom;
    expect(renderer.pickPet({ x: anchor.screenX + 19, y: centerY })).toBe('tiny-bunny');
    expect(renderer.pickPet({ x: anchor.screenX - 19, y: centerY })).toBe('tiny-bunny');
    // Well outside 44px padded box misses cleanly.
    expect(renderer.pickPet({ x: anchor.screenX + 35, y: centerY })).toBeNull();
    renderer.destroy();
  });

  it('ignores dying pets and fully depth-occluded pets', async () => {
    const dyingCat = makePet('dying-cat', 'cat', 5.5, 5.5, {
      routineState: 'dying',
      deathStage: 'lightning',
      deathElapsedMs: 200,
    });
    const { renderer } = makeRenderer({ pets: [dyingCat] });
    renderer.renderFrame(16);
    const pt = worldToScreen(dyingCat.position, renderer.camera);
    expect(renderer.pickPet({ x: pt.x, y: pt.y - 16 * renderer.camera.zoom })).toBeNull();
    renderer.destroy();

    // Fully occluded pet behind a solid wall in 16-bit depth map cannot be tapped through the wall.
    const occludedCat = makePet('wall-cat', 'cat', 2.5, 2.5, { position: tileToWorldCenter(2, 2, 0) });
    const occluded = makeRenderer({
      hubId: 'pick-occluded',
      renderMode: 'shell_hybrid',
      gridWidth: 6,
      gridHeight: 6,
      cleanPlateUrl: 'plate.png',
      depthMapUrl: FULL_WALL_URL,
      plate: {
        width: 256,
        height: 256,
        originX: 128,
        originY: 64,
        scale: 1,
        building: { left: 0, top: 0, right: 256, bottom: 256 },
      },
      pets: [occludedCat],
    });
    occluded.renderer.renderFrame(0);
    await Promise.resolve();
    occluded.renderer.renderFrame(16);
    const occAnchor = occluded.renderer.getPetAnchors()[0]!;
    expect(occAnchor.visible).toBe(false);
    expect(occluded.renderer.pickPet({ x: occAnchor.screenX, y: occAnchor.screenY - 12 })).toBeNull();
    occluded.renderer.destroy();
  });

  it('emits DPR-independent CSS-pixel PetAnchor coordinates across DPR 1, 2, 3 and zoom changes', () => {
    const hoppingBunny = makePet('hop-bunny', 'bunny', 5.5, 5.5, {
      groundZ: 1.0,
      arcOffsetZ: 0.35,
      routineState: 'hop',
    });
    const emitted: PetAnchor[][] = [];
    const { renderer } = makeRenderer({ pets: [hoppingBunny] }, (list) => emitted.push([...list]));

    const anchorsByDpr: PetAnchor[] = [];
    for (const dpr of [1, 2, 3]) {
      renderer.resize(800, 600, dpr);
      renderer.renderFrame(16 * dpr);
      anchorsByDpr.push(renderer.getPetAnchors()[0]!);
    }

    // CSS-pixel coordinates stay consistent across DPR 1, 2, and 3 (within sub-pixel camera rounding).
    for (const anchor of anchorsByDpr) {
      const expectedBody = worldToScreen(hoppingBunny.position, renderer.camera);
      const expectedGround = worldToScreen({ x: 5.5, y: 5.5, z: 1.0 }, renderer.camera);
      expect(anchor.petId).toBe('hop-bunny');
      expect(anchor.screenX).toBeCloseTo(expectedBody.x, 0);
      expect(anchor.screenY).toBeCloseTo(expectedBody.y, 0);
      expect(anchor.groundScreenX).toBeCloseTo(expectedGround.x, 0);
      expect(anchor.groundScreenY).toBeCloseTo(expectedGround.y, 0);
      expect(anchor.screenY).toBeLessThan(anchor.groundScreenY); // Airborne body sits above ground shadow
      expect(anchor.zoom).toBeCloseTo(renderer.camera.zoom, 4);
      expect(PET_NB3_CELL_WIDTH).toBe(128);
    }
    expect(emitted.length).toBeGreaterThanOrEqual(3);
    renderer.destroy();
  });
});
