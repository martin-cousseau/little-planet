'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { worldToScreen } from '@/engine/isoMath';
import type { WalkGrid } from '@/engine/pathfinding';
import type { Pet, PetMood } from '@/lib/supabase/client';
import { useBuildStore } from '../build/buildStore';
import { WORLD_PIXELS } from '../build/furnitureArt';
import { depthOrder, withFurniture } from '../build/placement';
import { FilledHeart } from '../shared/icons';
import { callTo, createMotion, pat, stepPet, type PetMotion } from './petAi';
import { usePetStore } from './petStore';
import { PetSprite } from './PetSprite';
import { PET_CANVAS } from './species';

/** World pixels per pixel of the sprite. A cat reaches the knees of an avatar. */
const PIXEL = 2.4;
const WIDTH = PET_CANVAS.width * PIXEL;
const HEIGHT = PET_CANVAS.height * PIXEL;
/** From the top of the sprite to the ground under its paws. */
const FEET = 18.4 * PIXEL;
/** A tab that was in the background must not run the missed time in one step. */
const MAX_STEP_SECONDS = 0.1;
/** How often drifting energy is copied to the store, for the drawer. */
const VITALS_MS = 5000;

/** What is drawn differently. Positions change every frame and skip React. */
interface Look {
  activity: PetMotion['activity'];
  facing: PetMotion['facing'];
  mood: PetMood;
}

interface Roamer {
  motion: PetMotion;
  /** The last pat that it has reacted to. */
  petted: string | null;
  look: Look;
  synced: number;
}

function PetActor({
  pet, look, heart, interactive, onPat, register,
}: {
  pet: Pet;
  look: Look;
  /** Counts up with every pat. 0 shows no heart. */
  heart: number;
  interactive: boolean;
  onPat: (id: string) => void;
  register: (id: string, element: HTMLElement | null) => void;
}) {
  const loved = look.mood === 'loved';
  const pose = look.activity === 'walk' ? 'walk' : look.activity === 'rest' && !loved ? 'rest' : loved ? 'happy' : 'idle';
  return (
    <button
      type="button"
      ref={(element) => register(pet.id, element)}
      onClick={() => onPat(pet.id)}
      disabled={!interactive}
      aria-label={`Pet ${pet.name}`}
      data-activity={look.activity}
      data-named={loved}
      className={`lp-pet absolute left-0 top-0 h-0 w-0 ${interactive ? 'pointer-events-auto cursor-pointer' : ''}`}
    >
      {/* Big enough for a thumb, however far the camera is */}
      <span
        aria-hidden="true"
        className="absolute"
        style={{
          width: `max(${WIDTH}px, calc(44px / var(--lp-zoom, 1)))`,
          height: `max(${HEIGHT}px, calc(44px / var(--lp-zoom, 1)))`,
          left: 0, bottom: -4, transform: 'translateX(-50%)',
        }}
      />
      <span
        aria-hidden="true"
        className="absolute rounded-[50%] bg-[#180e0a]/25"
        style={{ width: WIDTH * 0.62, height: WIDTH * 0.24, left: -WIDTH * 0.31, top: -WIDTH * 0.12 }}
      />
      <span
        className="lp-pet-bob pointer-events-none absolute block"
        style={{ width: WIDTH, height: HEIGHT, left: -WIDTH / 2, top: -FEET }}
      >
        <PetSprite
          species={pet.species} variant={pet.variant} pose={pose} facing={look.facing}
          className="block h-full w-full"
        />
      </span>
      <span className="pointer-events-none absolute left-0" style={{ top: -FEET - 4 }}>
        <span className="lp-unzoom absolute block">
          {heart > 0 && (
            <span key={heart} className="lp-heart absolute -left-2.5 -top-9 block">
              <FilledHeart />
            </span>
          )}
          <span className="lp-pet-name lp-glass-panel absolute bottom-0 block w-max -translate-x-1/2 rounded-full px-2.5 py-1 text-[11px] font-semibold leading-none">
            {pet.name}
          </span>
        </span>
      </span>
    </button>
  );
}

/** The pets of the space, each roaming on its own. Goes inside `.lp-world`. */
export function PetsLayer({ grid, interactive = true }: { grid: WalkGrid; interactive?: boolean }) {
  const pets = usePetStore((state) => state.pets);
  const placements = useBuildStore((state) => state.placements);
  const floor = useMemo(() => withFurniture(grid, placements), [grid, placements]);
  const depth = useMemo(() => depthOrder(placements), [placements]);

  const roamers = useRef(new Map<string, Roamer>());
  const elements = useRef(new Map<string, HTMLElement>());
  const [looks, setLooks] = useState<Record<string, Look>>({});
  const [hearts, setHearts] = useState<Record<string, number>>({});

  useEffect(() => {
    let raf = 0;
    let previous: number | undefined;
    let handledCall = usePetStore.getState().call?.id;

    function frame(now: number) {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(MAX_STEP_SECONDS, Math.max(0, now - (previous ?? now)) / 1000);
      previous = now;
      const { pets: current, call, setVitals } = usePetStore.getState();
      const changed: Record<string, Look> = {};

      for (const pet of current) {
        let roamer = roamers.current.get(pet.id);
        if (!roamer) {
          const motion = createMotion(pet, floor);
          const { activity, facing, mood } = motion;
          roamer = { motion, petted: pet.last_petted_at, look: { activity, facing, mood }, synced: now };
          roamers.current.set(pet.id, roamer);
          changed[pet.id] = roamer.look;
        }
        if (pet.last_petted_at && pet.last_petted_at !== roamer.petted) {
          roamer.motion = pat(roamer.motion, pet.energy);
          setHearts((all) => ({ ...all, [pet.id]: (all[pet.id] ?? 0) + 1 }));
        }
        roamer.petted = pet.last_petted_at;
        if (call && call.id !== handledCall && call.petId === pet.id) {
          roamer.motion = callTo(roamer.motion, floor, call);
        }

        const motion = stepPet(roamer.motion, dt, floor);
        roamer.motion = motion;
        const { activity, facing, mood } = motion;
        const { look } = roamer;
        if (look.activity !== activity || look.facing !== facing || look.mood !== mood) {
          roamer.look = changed[pet.id] = { activity, facing, mood };
        }
        const drifted = Math.round(motion.energy) !== pet.energy && now - roamer.synced > VITALS_MS;
        if (mood !== pet.mood || drifted) {
          roamer.synced = now;
          setVitals(pet.id, motion);
        }

        const element = elements.current.get(pet.id);
        if (element) {
          const { x, y, z } = motion.position;
          const at = worldToScreen(motion.position, WORLD_PIXELS);
          element.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
          element.style.zIndex = String(depth.at(x, y, z));
        }
      }
      handledCall = call?.id;
      if (Object.keys(changed).length > 0) setLooks((all) => ({ ...all, ...changed }));
      for (const id of roamers.current.keys()) {
        if (!current.some((pet) => pet.id === id)) roamers.current.delete(id);
      }
    }
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [depth, floor]);

  const register = useCallback((id: string, element: HTMLElement | null) => {
    if (element) elements.current.set(id, element);
    else elements.current.delete(id);
  }, []);

  const handlePat = useCallback((id: string) => {
    usePetStore.getState().petInteraction(id, roamers.current.get(id)?.motion.position);
  }, []);

  return pets.map((pet) => {
    const look = looks[pet.id];
    // It has no place in the world before its first frame.
    return (
      <PetActor
        key={pet.id}
        pet={pet}
        look={look ?? { activity: 'idle', facing: 'right', mood: pet.mood }}
        heart={hearts[pet.id] ?? 0}
        interactive={interactive}
        onPat={handlePat}
        register={register}
      />
    );
  });
}
