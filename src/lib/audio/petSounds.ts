/**
 * LIT-79 Phase 2 — 6-species procedural pet micro-sounds & ambient chatter controller.
 *
 * Covers all 6 PetSpecies (`cat`, `dog`, `bunny`, `fox`, `shiba`, `owl`) plus `pet.adopt`:
 * - Care triggers (`pet`, `call`) spatialized from pet position to the local listener.
 * - Quiet autonomous ambient routine vocalizations (28–50 s per-pet cooldown, only while
 *   awake/non-resting and alive, within 14 tiles of the listener, low ~0.45 gain).
 * - Global anti-spam throttling: at most one ambient vocalization per 4 s globally and
 *   at most 2 concurrent pet voices at any time.
 */
import type { SynthRecipe } from './synthSfx';
import type {
  PetExcitement,
  PetSoundSpecies,
  PetSpeciesSoundId,
  PlayingSound,
  SoundId,
  SoundOptions,
  WorldPosition,
} from './types';

export const PET_SOUND_SPECIES: readonly PetSoundSpecies[] = [
  'cat',
  'dog',
  'bunny',
  'fox',
  'shiba',
  'owl',
];

export const PET_AMBIENT_MIN_COOLDOWN_MS = 28_000;
export const PET_AMBIENT_MAX_COOLDOWN_MS = 50_000;
export const PET_AMBIENT_GLOBAL_COOLDOWN_MS = 4_000;
export const PET_AMBIENT_MAX_DISTANCE_TILES = 14;
export const PET_AMBIENT_GAIN = 0.45;
export const MAX_CONCURRENT_PET_VOICES = 2;

export function petSoundIdForSpecies(species: PetSoundSpecies): PetSpeciesSoundId {
  return `pet.${species}`;
}

// --- Procedural recipes for all 6 species + adopt (plan §2.2) --------------

function excitementPitch(excitement: PetExcitement | undefined): number {
  if (excitement === 'loved') return 1.05;
  if (excitement === 'attention') return 1.03;
  return 0.97;
}

/** Soft trill-purr + rising chirp with 26 Hz AM tremolo through LP 1.8 kHz. */
const petCat: SynthRecipe = (v, at, options) => {
  const p = excitementPitch(options.excitement) * v.jitter(0.04);
  const lp = v.filter('lowpass', 1800, 0.8);
  const tremolo = v.gain(0.75);
  v.lfo(tremolo.gain, 26, 0.25, at, at + 0.25);
  tremolo.connect(lp);
  lp.connect(v.output);

  v.tone({
    type: 'sine',
    at,
    freq: [[0, 520 * p], [0.11, 780 * p], [0.22, 640 * p]],
    peak: 0.17,
    attack: 0.015,
    decay: 0.225,
    to: tremolo,
  });
  v.tone({
    type: 'triangle',
    at,
    freq: [[0, 520 * p], [0.11, 780 * p], [0.22, 640 * p]],
    peak: 0.08,
    attack: 0.02,
    decay: 0.2,
    to: tremolo,
  });
};

/** Warm cozy mini-woof: sawtooth through sweeping LP + breathy pink-noise onset. */
const petDog: SynthRecipe = (v, at, options) => {
  const p = excitementPitch(options.excitement) * v.jitter(0.04);
  const lp = v.filter('lowpass', 900 * p, 1.1);
  v.glide(lp.frequency, at, [[0, 900 * p], [0.14, 380 * p]]);
  lp.connect(v.output);

  v.tone({
    type: 'sawtooth',
    at,
    freq: [[0, 210 * p], [0.045, 290 * p], [0.15, 165 * p]],
    peak: 0.16,
    attack: 0.008,
    decay: 0.16,
    to: lp,
  });
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: 520 * p,
    q: 1.5,
    peak: 0.08,
    attack: 0.005,
    decay: 0.045,
    to: v.output,
  });
};

/** Soft rapid double nose-squeak + faint cushion hop thump. */
const petBunny: SynthRecipe = (v, at, options) => {
  const p = excitementPitch(options.excitement) * v.jitter(0.04);
  for (const offset of [0, 0.045]) {
    v.tone({
      type: 'sine',
      at: at + offset,
      freq: [[0, 880 * p], [0.032, 1040 * p]],
      peak: 0.11,
      attack: 0.005,
      decay: 0.034,
      to: v.output,
    });
  }
  v.tone({
    type: 'sine',
    at: at + 0.01,
    freq: [[0, 95 * p], [0.06, 58 * p]],
    peak: 0.14,
    attack: 0.006,
    decay: 0.065,
    to: v.output,
  });
};

/** Bright playful yip-trill: triangle with gentle 45 Hz FM + warm formant filter. */
const petFox: SynthRecipe = (v, at, options) => {
  const p = excitementPitch(options.excitement) * v.jitter(0.04);
  const formant = v.filter('bandpass', 1400 * p, 1.4);
  formant.connect(v.output);
  const osc = v.osc('triangle', 660 * p);
  v.glide(osc.frequency, at, [[0, 660 * p], [0.085, 1120 * p], [0.19, 820 * p]]);
  v.lfo(osc.frequency, 45, 25, at, at + 0.22);
  const amp = v.gain(0);
  const end = v.envelope(amp.gain, at, 0.01, 0.17, 0.2);
  osc.connect(amp);
  amp.connect(formant);
  v.play(osc, at, end + 0.02);

  // Soft warm fundamental body so the trill feels cozy, not thin.
  v.tone({
    type: 'sine',
    at,
    freq: [[0, 660 * p], [0.085, 1120 * p], [0.19, 820 * p]],
    peak: 0.075,
    attack: 0.01,
    decay: 0.19,
    to: v.output,
  });
};

/** Crisp cheerful double-bark-chirp through warm LP 1.6 kHz. */
const petShiba: SynthRecipe = (v, at, options) => {
  const p = excitementPitch(options.excitement) * v.jitter(0.04);
  const lp = v.filter('lowpass', 1600, 0.9);
  lp.connect(v.output);

  const chirps: Array<[number, number]> = [[0, 1], [0.085, 1.07]];
  for (const [offset, mult] of chirps) {
    const when = at + offset;
    v.tone({
      type: 'triangle',
      at: when,
      freq: [[0, 340 * p * mult], [0.055, 520 * p * mult]],
      peak: 0.16,
      attack: 0.006,
      decay: 0.072,
      to: lp,
    });
    v.tone({
      type: 'sine',
      at: when,
      freq: [[0, 680 * p * mult], [0.045, 860 * p * mult]],
      peak: 0.07,
      attack: 0.005,
      decay: 0.05,
      to: lp,
    });
  }
};

/** Cozy soft double hoot ("hoo-hooo"): pure sine + 10% 2nd harmonic + breath air. */
const petOwl: SynthRecipe = (v, at, options) => {
  const p = excitementPitch(options.excitement) * v.jitter(0.03);
  // First short "hoo" (440 Hz, 90 ms)
  v.tone({ type: 'sine', at, freq: 440 * p, peak: 0.16, attack: 0.018, decay: 0.085, to: v.output });
  v.tone({ type: 'sine', at, freq: 880 * p, peak: 0.016, attack: 0.018, decay: 0.075, to: v.output });
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: 700 * p,
    q: 2.2,
    peak: 0.025,
    attack: 0.015,
    decay: 0.07,
    to: v.output,
  });

  // 70 ms gap -> longer warm "hooo" (392 -> 370 Hz, 190 ms)
  const secondAt = at + 0.16;
  v.tone({
    type: 'sine',
    at: secondAt,
    freq: [[0, 392 * p], [0.18, 370 * p]],
    peak: 0.18,
    attack: 0.018,
    decay: 0.19,
    to: v.output,
  });
  v.tone({
    type: 'sine',
    at: secondAt,
    freq: [[0, 784 * p], [0.18, 740 * p]],
    peak: 0.018,
    attack: 0.018,
    decay: 0.16,
    to: v.output,
  });
  v.noiseBurst({
    kind: 'pink',
    at: secondAt,
    filter: 'bandpass',
    freq: 700 * p,
    q: 2.2,
    peak: 0.025,
    attack: 0.018,
    decay: 0.16,
    to: v.output,
  });
};

const ADOPT_NOTES = [523.25, 659.25, 783.99, 987.77] as const; // C5 E5 G5 B5 (Cmaj7)

/** Warm Cmaj7 arpeggio followed by the adopted species' micro-sound (if provided). */
const petAdopt: SynthRecipe = (v, at, options) => {
  const lp = v.filter('lowpass', 2600, 0.7);
  lp.connect(v.output);
  ADOPT_NOTES.forEach((hz, index) => {
    const when = at + index * 0.075;
    v.tone({ type: 'triangle', at: when, freq: hz, peak: 0.13, attack: 0.006, decay: 0.26, to: lp });
    v.tone({ type: 'sine', at: when, freq: hz, peak: 0.08, attack: 0.006, decay: 0.3, to: lp });
  });
  if (options.species) {
    const speciesRecipe = PET_SPECIES_RECIPES[petSoundIdForSpecies(options.species)];
    speciesRecipe?.(v, at + 0.32, { ...options, excitement: 'loved' });
  }
};

export const PET_SPECIES_RECIPES: Readonly<Record<PetSpeciesSoundId, SynthRecipe>> = {
  'pet.cat': petCat,
  'pet.dog': petDog,
  'pet.bunny': petBunny,
  'pet.fox': petFox,
  'pet.shiba': petShiba,
  'pet.owl': petOwl,
};

export const PET_SOUND_RECIPES: Readonly<Record<PetSpeciesSoundId | 'pet.adopt', SynthRecipe>> = {
  ...PET_SPECIES_RECIPES,
  'pet.adopt': petAdopt,
};

// --- PetSoundController (care triggers + throttled ambient chatter) --------

export interface PetSoundPlayer {
  play(id: SoundId, options?: SoundOptions): PlayingSound | null;
  playSpatial(
    id: SoundId,
    position: WorldPosition,
    listener?: WorldPosition | null,
    options?: SoundOptions & { zoom?: number },
  ): PlayingSound | null;
}

export interface PetCareSoundEvent {
  petId: string;
  species: PetSoundSpecies;
  kind: 'pet' | 'call';
  position: WorldPosition;
  nowMs?: number;
}

export interface AmbientPetSnapshot {
  id: string;
  species: PetSoundSpecies;
  position: WorldPosition;
  routineState?: string;
  action?: string;
  deathStage?: string;
  resting?: boolean;
  dying?: boolean;
}

export interface AmbientPetsFrameInput {
  pets: readonly AmbientPetSnapshot[];
  listener: WorldPosition | null;
  nowMs: number;
  zoom?: number;
}

export interface PetSoundControllerOptions {
  random?: () => number;
  minCooldownMs?: number;
  maxCooldownMs?: number;
  globalCooldownMs?: number;
  maxDistanceTiles?: number;
  ambientGain?: number;
  maxConcurrentVoices?: number;
}

interface ActivePetVoice {
  kind: 'care' | 'ambient';
  sound: PlayingSound;
}

/**
 * Coordinates spatialized pet care micro-sounds and rate-limited ambient routine chirps.
 */
export class PetSoundController {
  private readonly random: () => number;
  private readonly minCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly globalCooldownMs: number;
  private readonly maxDistanceTiles: number;
  private readonly ambientGain: number;
  private readonly maxConcurrentVoices: number;

  private readonly nextAmbientAt = new Map<string, number>();
  private activeVoices: ActivePetVoice[] = [];
  private lastGlobalAmbientMs = -Infinity;

  constructor(
    private readonly player: PetSoundPlayer,
    options: PetSoundControllerOptions = {},
  ) {
    this.random = options.random ?? Math.random;
    this.minCooldownMs = options.minCooldownMs ?? PET_AMBIENT_MIN_COOLDOWN_MS;
    this.maxCooldownMs = Math.max(this.minCooldownMs, options.maxCooldownMs ?? PET_AMBIENT_MAX_COOLDOWN_MS);
    this.globalCooldownMs = options.globalCooldownMs ?? PET_AMBIENT_GLOBAL_COOLDOWN_MS;
    this.maxDistanceTiles = options.maxDistanceTiles ?? PET_AMBIENT_MAX_DISTANCE_TILES;
    this.ambientGain = options.ambientGain ?? PET_AMBIENT_GAIN;
    this.maxConcurrentVoices = Math.max(1, options.maxConcurrentVoices ?? MAX_CONCURRENT_PET_VOICES);
  }

  get activePetVoiceCount(): number {
    this.pruneVoices();
    return this.activeVoices.length;
  }

  /** Plays a spatialized pet sound on pat or call-over, resetting its ambient cooldown. */
  handleCareEvent(event: PetCareSoundEvent, listener?: WorldPosition | null, zoom?: number): PlayingSound | null {
    this.pruneVoices();
    // Care interactions take precedence over quiet ambient chirps when the voice cap is full.
    if (this.activeVoices.length >= this.maxConcurrentVoices) {
      const ambientIdx = this.activeVoices.findIndex((entry) => entry.kind === 'ambient');
      const victimIdx = ambientIdx >= 0 ? ambientIdx : 0;
      const [victim] = this.activeVoices.splice(victimIdx, 1);
      victim?.sound.stop(0.03);
    }

    const soundId = petSoundIdForSpecies(event.species);
    const excitement: PetExcitement = event.kind === 'pet' ? 'loved' : 'attention';
    const sound = this.player.playSpatial(soundId, event.position, listener, { excitement, zoom });
    if (sound) this.activeVoices.push({ kind: 'care', sound });

    if (event.nowMs !== undefined && Number.isFinite(event.nowMs)) {
      this.nextAmbientAt.set(event.petId, event.nowMs + this.nextCooldown());
    }
    return sound;
  }

  /** Plays the warm adoption chime followed by the new pet's species micro-sound. */
  playAdopt(species: PetSoundSpecies): PlayingSound | null {
    return this.player.play('pet.adopt', { species });
  }

  /**
   * Checks alive, awake pets near the listener and plays at most one quiet ambient
   * vocalization per global cooldown window. Returns the pet ID that vocalized, if any.
   */
  updateAmbient(input: AmbientPetsFrameInput): string | null {
    const { pets, listener, nowMs, zoom } = input;
    this.pruneVoices();

    const presentIds = new Set<string>();
    for (const pet of pets) presentIds.add(pet.id);
    for (const id of this.nextAmbientAt.keys()) {
      if (!presentIds.has(id)) this.nextAmbientAt.delete(id);
    }

    if (pets.length === 0 || !listener) return null;

    // Lazily seed per-pet cooldowns so joining a room never triggers a frame-1 chorus.
    for (const pet of pets) {
      if (!this.nextAmbientAt.has(pet.id)) {
        this.nextAmbientAt.set(pet.id, nowMs + this.nextCooldown());
      }
    }

    if (nowMs - this.lastGlobalAmbientMs < this.globalCooldownMs) return null;
    if (this.activeVoices.length >= this.maxConcurrentVoices) return null;

    for (const pet of pets) {
      const dying =
        pet.dying === true ||
        pet.routineState === 'dying' ||
        (pet.deathStage !== undefined && pet.deathStage !== 'alive');
      if (dying) continue;

      const resting =
        pet.resting === true ||
        pet.routineState === 'nap' ||
        pet.action === 'sleep';
      if (resting) continue;

      const dueAt = this.nextAmbientAt.get(pet.id) ?? Infinity;
      if (nowMs < dueAt) continue;

      const dx = pet.position.x - listener.x;
      const dy = pet.position.y - listener.y;
      if (Math.hypot(dx, dy) > this.maxDistanceTiles) continue;

      const soundId = petSoundIdForSpecies(pet.species);
      const sound = this.player.playSpatial(soundId, pet.position, listener, {
        excitement: 'ambient',
        gain: this.ambientGain,
        zoom,
      });

      this.nextAmbientAt.set(pet.id, nowMs + this.nextCooldown());
      this.lastGlobalAmbientMs = nowMs;
      if (sound) this.activeVoices.push({ kind: 'ambient', sound });
      return pet.id;
    }

    return null;
  }

  reset(): void {
    for (const entry of this.activeVoices) entry.sound.stop(0.02);
    this.activeVoices = [];
    this.nextAmbientAt.clear();
    this.lastGlobalAmbientMs = -Infinity;
  }

  private pruneVoices(): void {
    this.activeVoices = this.activeVoices.filter((entry) => !entry.sound.ended);
  }

  private nextCooldown(): number {
    const span = this.maxCooldownMs - this.minCooldownMs;
    const roll = Math.min(1, Math.max(0, this.random()));
    return this.minCooldownMs + roll * span;
  }
}
