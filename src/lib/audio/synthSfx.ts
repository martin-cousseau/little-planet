/**
 * Procedural, zero-asset sound recipes (LIT-79 §2.2).
 *
 * Every recipe builds its nodes through a `Voice`, which schedules an explicit
 * stop for each source and disconnects every node once all of them have ended.
 * All automation values pass through `finite()` so no NaN ever reaches an AudioParam.
 */
import { FOOTSTEP_RECIPES } from './footsteps';
import { PET_SOUND_RECIPES } from './petSounds';
import type { SoundId, SoundOptions, SourceBus } from './types';

type NoiseKind = 'white' | 'pink' | 'brown';

const SILENT = 0.0001;
const NOISE_SECONDS = 2;

export const finite = (value: number, fallback = 0): number => (Number.isFinite(value) ? value : fallback);
const positive = (value: number, fallback: number): number => {
  const safe = finite(value, fallback);
  return safe > SILENT ? safe : fallback;
};

// --- Noise buffers -------------------------------------------------------------

const noiseCache = new WeakMap<BaseAudioContext, Partial<Record<NoiseKind, AudioBuffer>>>();

function fillNoise(data: Float32Array, kind: NoiseKind, random: () => number): void {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let brown = 0;
  for (let i = 0; i < data.length; i += 1) {
    const white = random() * 2 - 1;
    if (kind === 'white') {
      data[i] = white * 0.9;
    } else if (kind === 'pink') {
      // Paul Kellet's refined pink filter.
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    } else {
      brown = (brown + 0.02 * white) / 1.02;
      data[i] = brown * 3.5;
    }
  }
}

/** One cached mono noise buffer per kind and context, generated on first use. */
export function getNoiseBuffer(ctx: BaseAudioContext, kind: NoiseKind, random: () => number = Math.random): AudioBuffer {
  let bank = noiseCache.get(ctx);
  if (!bank) {
    bank = {};
    noiseCache.set(ctx, bank);
  }
  const cached = bank[kind];
  if (cached) return cached;
  const length = Math.max(1, Math.floor(ctx.sampleRate * NOISE_SECONDS));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  fillNoise(buffer.getChannelData(0), kind, random);
  bank[kind] = buffer;
  return buffer;
}

// --- Voice ---------------------------------------------------------------------

/** Owns every node of one playing sound, and cleans them all up. */
export class Voice {
  readonly output: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  private pending = 0;
  private building = true;
  private disposed = false;
  private cancelled = false;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly endedListeners: Array<() => void> = [];
  endTime = 0;

  constructor(
    readonly ctx: BaseAudioContext,
    destination: AudioNode,
    readonly random: () => number = Math.random,
  ) {
    this.output = ctx.createGain();
    this.output.gain.value = 1;
    this.output.connect(destination);
    this.nodes.push(this.output);
  }

  get ended(): boolean {
    return this.disposed;
  }

  /** Registers an extra node (e.g. a spatial chain) to disconnect with the voice. */
  adopt<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

  onEnded(listener: () => void): void {
    if (this.disposed) listener();
    else this.endedListeners.push(listener);
  }

  /** Small random multiplier in [1 - amount, 1 + amount] for organic humanization. */
  jitter(amount: number): number {
    return 1 + (this.random() * 2 - 1) * amount;
  }

  gain(value = 1): GainNode {
    const node = this.adopt(this.ctx.createGain());
    node.gain.value = finite(value, 0);
    return node;
  }

  filter(type: BiquadFilterType, frequency: number, q = 0.7071): BiquadFilterNode {
    const node = this.adopt(this.ctx.createBiquadFilter());
    node.type = type;
    node.frequency.value = positive(frequency, 1000);
    node.Q.value = positive(q, 0.7071);
    return node;
  }

  osc(type: OscillatorType, frequency: number): OscillatorNode {
    const node = this.adopt(this.ctx.createOscillator());
    node.type = type;
    node.frequency.value = positive(frequency, 440);
    return node;
  }

  noise(kind: NoiseKind): AudioBufferSourceNode {
    const node = this.adopt(this.ctx.createBufferSource());
    node.buffer = getNoiseBuffer(this.ctx, kind, this.random);
    node.loop = true;
    return node;
  }

  /** Starts a source at `at` and schedules its stop. Disconnects on ended. */
  play(source: AudioScheduledSourceNode, at: number, stopAt: number, offset?: number): void {
    if (this.disposed) return;
    const start = Math.max(0, finite(at, this.ctx.currentTime));
    const stop = Math.max(start + 0.005, finite(stopAt, start + 0.1));
    this.sources.push(source);
    this.pending += 1;
    source.onended = () => this.sourceEnded();
    try {
      if (offset !== undefined && 'buffer' in source) {
        (source as AudioBufferSourceNode).start(start, Math.max(0, finite(offset, 0)));
      } else {
        source.start(start);
      }
      source.stop(stop);
    } catch {
      this.sourceEnded();
    }
    this.endTime = Math.max(this.endTime, stop);
  }

  /** Noise source starting at a random point in the cached buffer, so bursts never repeat. */
  playNoise(source: AudioBufferSourceNode, at: number, stopAt: number): void {
    this.play(source, at, stopAt, this.random() * (NOISE_SECONDS - 0.1));
  }

  /** Fades out and stops everything. Safe to call twice. */
  cancel(fadeSeconds = 0.05): void {
    if (this.disposed || this.cancelled) return;
    this.cancelled = true;
    const now = this.ctx.currentTime;
    const fade = Math.max(0.005, finite(fadeSeconds, 0.05));
    try {
      const param = this.output.gain;
      param.cancelScheduledValues(now);
      param.setValueAtTime(finite(param.value, 1), now);
      param.linearRampToValueAtTime(0, now + fade);
    } catch {
      // The context may be closed; the disconnect below still runs.
    }
    for (const source of this.sources) {
      try {
        source.stop(now + fade + 0.01);
      } catch {
        // Never started or already stopped.
      }
    }
    // `ended` does not fire while a context is suspended; never leak the graph.
    this.fallbackTimer = setTimeout(() => this.dispose(), (fade + 0.25) * 1000);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.fallbackTimer !== null) clearTimeout(this.fallbackTimer);
    for (const source of this.sources) source.onended = null;
    for (const node of this.nodes) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    for (const listener of this.endedListeners.splice(0)) listener();
  }

  private sourceEnded(): void {
    this.pending -= 1;
    if (this.pending <= 0 && !this.building) this.dispose();
  }

  /** Ends the build phase; a voice with nothing left to play is cleaned up at once. */
  seal(): void {
    this.building = false;
    if (this.pending <= 0) this.dispose();
  }

  // --- Building blocks ---------------------------------------------------------

  /** Exponential attack/decay envelope on a gain param. */
  envelope(param: AudioParam, at: number, attack: number, peak: number, decay: number): number {
    const top = positive(peak, SILENT * 2);
    const a = Math.max(0.001, finite(attack, 0.005));
    const d = Math.max(0.005, finite(decay, 0.1));
    param.setValueAtTime(SILENT, at);
    param.exponentialRampToValueAtTime(top, at + a);
    param.exponentialRampToValueAtTime(SILENT, at + a + d);
    return at + a + d;
  }

  /** Linear-ramp shape through `[time, value]` points (times relative to `at`). */
  shape(param: AudioParam, at: number, points: Array<[number, number]>): void {
    let first = true;
    for (const [time, value] of points) {
      const when = at + Math.max(0, finite(time, 0));
      const target = Math.max(0, finite(value, 0));
      if (first) param.setValueAtTime(target, when);
      else param.linearRampToValueAtTime(target, when);
      first = false;
    }
  }

  /** Exponential frequency glide through `[time, hz]` points (times relative to `at`). */
  glide(param: AudioParam, at: number, points: Array<[number, number]>): void {
    let first = true;
    for (const [time, hz] of points) {
      const when = at + Math.max(0, finite(time, 0));
      const target = positive(hz, 440);
      if (first) param.setValueAtTime(target, when);
      else param.exponentialRampToValueAtTime(target, when);
      first = false;
    }
  }

  /** A pitched tone with an exponential envelope. Returns its end time. */
  tone(spec: {
    type: OscillatorType;
    at: number;
    freq: Array<[number, number]> | number;
    peak: number;
    attack: number;
    decay: number;
    to: AudioNode;
  }): number {
    const start = Array.isArray(spec.freq) ? spec.freq[0]?.[1] ?? 440 : spec.freq;
    const osc = this.osc(spec.type, start);
    if (Array.isArray(spec.freq)) this.glide(osc.frequency, spec.at, spec.freq);
    const amp = this.gain(0);
    const end = this.envelope(amp.gain, spec.at, spec.attack, spec.peak, spec.decay);
    osc.connect(amp);
    amp.connect(spec.to);
    this.play(osc, spec.at, end + 0.02);
    return end;
  }

  /** A filtered noise burst with an exponential envelope. Returns its end time. */
  noiseBurst(spec: {
    kind: NoiseKind;
    at: number;
    filter: BiquadFilterType;
    freq: Array<[number, number]> | number;
    q?: number;
    peak: number;
    attack: number;
    decay: number;
    to: AudioNode;
  }): number {
    const start = Array.isArray(spec.freq) ? spec.freq[0]?.[1] ?? 1000 : spec.freq;
    const source = this.noise(spec.kind);
    const filter = this.filter(spec.filter, start, spec.q);
    if (Array.isArray(spec.freq)) this.glide(filter.frequency, spec.at, spec.freq);
    const amp = this.gain(0);
    const end = this.envelope(amp.gain, spec.at, spec.attack, spec.peak, spec.decay);
    source.connect(filter);
    filter.connect(amp);
    amp.connect(spec.to);
    this.playNoise(source, spec.at, end + 0.02);
    return end;
  }

  /** A low-frequency oscillator driving `param` by ±depth. */
  lfo(param: AudioParam, rate: number, depth: number, at: number, until: number, type: OscillatorType = 'sine'): void {
    const osc = this.osc(type, rate);
    const amount = this.gain(depth);
    osc.connect(amount);
    amount.connect(param);
    this.play(osc, at, until);
  }
}

// --- Recipes -------------------------------------------------------------------

export type SynthRecipe = (voice: Voice, at: number, options: SoundOptions) => void;

export interface SoundDefinition {
  bus: SourceBus;
  /** Higher survives voice-cap eviction longer. */
  priority: number;
  render: SynthRecipe;
}

const NOTE = {
  C5: 523.25, E5: 659.25, G5: 783.99, A5: 880, B5: 987.77,
  C6: 1046.5, D6: 1174.66, E6: 1318.51, Fs6: 1479.98, G6: 1567.98, A6: 1760, B6: 1975.53,
  D7: 2349.32,
};

const COIN_SCALE = [NOTE.G5, NOTE.A5, NOTE.B5, NOTE.D6, NOTE.E6, NOTE.G6, NOTE.A6, NOTE.B6];

export function coinClinkCount(coins: number | undefined): number {
  const safe = finite(coins ?? 25, 25);
  return Math.min(8, Math.max(3, Math.ceil(safe / 15)));
}

const inspectorTap: SynthRecipe = (v, at) => {
  const out = v.output;
  v.tone({ type: 'sine', at, freq: [[0, 820 * v.jitter(0.03)], [0.024, 540]], peak: 0.22, attack: 0.002, decay: 0.034, to: out });
  v.noiseBurst({ kind: 'white', at, filter: 'highpass', freq: 2200, q: 0.8, peak: 0.07, attack: 0.001, decay: 0.008, to: out });
};

function drawerWhisper(from: number, to: number, duration: number): SynthRecipe {
  return (v, at) => {
    const source = v.noise('pink');
    const band = v.filter('bandpass', from, 1.4);
    v.glide(band.frequency, at, [[0, from], [duration, to]]);
    const amp = v.gain(0);
    v.shape(amp.gain, at, [[0, 0], [duration * 0.38, 0.11], [duration, 0]]);
    source.connect(band);
    band.connect(amp);
    amp.connect(v.output);
    v.playNoise(source, at, at + duration + 0.01);
  };
}

const chatSend: SynthRecipe = (v, at) => {
  v.tone({ type: 'sine', at, freq: [[0, 380], [0.045, 620 * v.jitter(0.02)]], peak: 0.24, attack: 0.004, decay: 0.071, to: v.output });
};

const chatReceive: SynthRecipe = (v, at) => {
  const lowpass = v.filter('lowpass', 2400);
  lowpass.connect(v.output);
  for (const [index, hz] of [NOTE.E5, NOTE.A5].entries()) {
    const when = at + index * 0.045;
    v.tone({ type: 'triangle', at: when, freq: hz, peak: 0.16, attack: 0.003, decay: 0.075, to: lowpass });
    v.tone({ type: 'sine', at: when, freq: hz * 4, peak: 0.025, attack: 0.002, decay: 0.03, to: lowpass });
  }
};

/** A single soft brass coin strike for opening Planet rewards. */
const coinCling: SynthRecipe = (v, at) => {
  const warm = v.filter('lowpass', 6200, 0.7);
  warm.connect(v.output);

  // A tiny shared pitch variation keeps the metallic character stable.
  const pitch = v.jitter(0.002);

  v.noiseBurst({
    kind: 'white',
    at,
    filter: 'highpass',
    freq: 4800,
    q: 0.7,
    peak: 0.018,
    attack: 0.001,
    decay: 0.005,
    to: warm,
  });

  v.tone({
    type: 'sine',
    at,
    freq: 2637 * pitch,
    peak: 0.070,
    attack: 0.002,
    decay: 0.220,
    to: warm,
  });

  v.tone({
    type: 'sine',
    at,
    freq: 3951 * pitch,
    peak: 0.022,
    attack: 0.0015,
    decay: 0.180,
    to: warm,
  });

  v.tone({
    type: 'sine',
    at,
    freq: 5291 * pitch,
    peak: 0.007,
    attack: 0.001,
    decay: 0.085,
    to: warm,
  });
};

const coinCascade: SynthRecipe = (v, at, options) => {
  const count = coinClinkCount(options.coins);
  for (let index = 0; index < count; index += 1) {
    const when = at + index * (0.06 + v.random() * 0.015);
    const hz = (COIN_SCALE[index] ?? NOTE.B6) * v.jitter(0.004);
    const peak = 0.17 * v.jitter(0.08);
    v.tone({ type: 'sine', at: when, freq: hz, peak, attack: 0.002, decay: 0.16, to: v.output });
    v.tone({ type: 'sine', at: when, freq: hz * 2.756, peak: peak * 0.25, attack: 0.002, decay: 0.12, to: v.output });
  }
};

const giftSparkle: SynthRecipe = (v, at) => {
  const shimmer = v.gain(0.85);
  shimmer.connect(v.output);
  v.lfo(shimmer.gain, 4, 0.15, at, at + 0.7);
  [NOTE.D6, NOTE.Fs6, NOTE.A6, NOTE.D7].forEach((hz, index) => {
    const when = at + index * 0.055;
    v.tone({ type: 'sine', at: when, freq: hz, peak: 0.11, attack: 0.004, decay: 0.5 - index * 0.05, to: shimmer });
    v.tone({ type: 'triangle', at: when, freq: hz, peak: 0.04, attack: 0.004, decay: 0.3, to: shimmer });
  });
  v.noiseBurst({ kind: 'white', at: at + 0.18, filter: 'highpass', freq: 4500, q: 0.7, peak: 0.035, attack: 0.08, decay: 0.42, to: v.output });
};

const restTick: SynthRecipe = (v, at, options) => {
  const accent = options.secondsLeft === 1;
  v.noiseBurst({ kind: 'white', at, filter: 'bandpass', freq: 1200, q: 6, peak: 0.32, attack: 0.001, decay: 0.03, to: v.output });
  v.tone({ type: 'sine', at, freq: accent ? 880 : 784, peak: accent ? 0.2 : 0.16, attack: 0.002, decay: 0.025, to: v.output });
};

const restFinishBell: SynthRecipe = (v, at) => {
  for (const [index, hz] of [NOTE.E5, NOTE.B5].entries()) {
    const when = at + index * 0.16;
    v.tone({ type: 'sine', at: when, freq: hz, peak: 0.22, attack: 0.02, decay: 1.17, to: v.output });
    v.tone({ type: 'sine', at: when, freq: hz * 2, peak: 0.22 * 0.18, attack: 0.02, decay: 0.8, to: v.output });
  }
};

const workoutFanfare: SynthRecipe = (v, at) => {
  const warm = v.filter('lowpass', 2200);
  warm.connect(v.output);
  const note = (hz: number, when: number, decay: number, peak: number) => {
    v.tone({ type: 'triangle', at: when, freq: hz, peak, attack: 0.008, decay, to: v.output });
    v.tone({ type: 'sawtooth', at: when, freq: hz, peak: peak * 0.3, attack: 0.012, decay: decay * 0.8, to: warm });
  };
  [NOTE.C5, NOTE.E5, NOTE.G5].forEach((hz, index) => note(hz, at + index * 0.12, 0.2, 0.13));
  [NOTE.C6, NOTE.E6, NOTE.G6, NOTE.D7].forEach((hz, index) => note(hz, at + 0.38 + index * 0.012, 0.7, 0.075));
};

// --- Reaper (3-stage pet death) ----------------------------------------------------

const reaperLightning: SynthRecipe = (v, at) => {
  const out = v.output;
  // (0–60 ms) crack.
  v.noiseBurst({ kind: 'white', at, filter: 'highpass', freq: 1400, q: 0.9, peak: 0.5, attack: 0.001, decay: 0.06, to: out });
  const click = v.osc('square', 120);
  const clipped = v.gain(0);
  v.shape(clipped.gain, at, [[0, 0.22], [0.025, 0.22], [0.03, 0]]);
  click.connect(clipped);
  clipped.connect(out);
  v.play(click, at, at + 0.035);
  // (20–1200 ms) rolling thunder.
  const thunder = v.noise('brown');
  const lowpass = v.filter('lowpass', 480, 0.9);
  v.glide(lowpass.frequency, at + 0.02, [[0, 480], [1.15, 75]]);
  const rumble = v.gain(0);
  v.envelope(rumble.gain, at + 0.02, 0.08, 0.55, 1.08);
  thunder.connect(lowpass);
  lowpass.connect(rumble);
  rumble.connect(out);
  v.playNoise(thunder, at + 0.02, at + 1.2);
  v.tone({ type: 'sine', at: at + 0.02, freq: [[0, 95], [1.0, 32]], peak: 0.32, attack: 0.03, decay: 1.1, to: out });
  // Crackling sizzle gated by a fast random envelope.
  const sizzle = v.noise('white');
  const band = v.filter('bandpass', 3200, 4);
  const gate = v.gain(0);
  gate.gain.setValueAtTime(0, at);
  let t = 0.02;
  while (t < 0.7) {
    gate.gain.setValueAtTime(0.05 + v.random() * 0.09, at + t);
    gate.gain.setValueAtTime(0, at + t + 0.008 + v.random() * 0.02);
    t += 0.03 + v.random() * 0.05;
  }
  sizzle.connect(band);
  band.connect(gate);
  gate.connect(out);
  v.playNoise(sizzle, at + 0.02, at + 0.75);
};

const reaperBellDrone: SynthRecipe = (v, at) => {
  const out = v.output;
  // Tolling dark bronze bell: inharmonic partials of 110 Hz.
  const partials: Array<[number, number, number]> = [[1, 0.3, 2.2], [2, 0.16, 1.6], [2.76, 0.11, 1.2], [4.07, 0.07, 0.9]];
  for (const [ratio, peak, decay] of partials) {
    v.tone({ type: 'sine', at, freq: 110 * ratio, peak, attack: 0.004, decay, to: out });
  }
  // Ominous sub-drone: two detuned saws through a breathing low-pass.
  const droneFilter = v.filter('lowpass', 160, 1.2);
  v.lfo(droneFilter.frequency, 0.4, 40, at, at + 2.6);
  const drone = v.gain(0);
  v.shape(drone.gain, at, [[0, 0], [0.6, 0.13], [2.25, 0.13], [2.6, 0]]);
  droneFilter.connect(drone);
  drone.connect(out);
  for (const hz of [55, 55.7]) {
    const saw = v.osc('sawtooth', hz);
    saw.connect(droneFilter);
    v.play(saw, at, at + 2.6);
  }
  // Scythe sweep at +750 ms, with a ring-modulated shimmer.
  const scytheAt = at + 0.75;
  v.noiseBurst({
    kind: 'white', at: scytheAt, filter: 'bandpass', freq: [[0, 400], [0.4, 2800], [0.75, 600]], q: 5,
    peak: 0.2, attack: 0.25, decay: 0.5, to: out,
  });
  const carrier = v.osc('sine', 1800);
  const ring = v.gain(0);
  const ringDepth = v.gain(0);
  v.shape(ringDepth.gain, scytheAt, [[0.1, 0], [0.35, 0.05], [0.75, 0]]);
  v.lfo(ring.gain, 37, 1, scytheAt, scytheAt + 0.8);
  carrier.connect(ring);
  ring.connect(ringDepth);
  ringDepth.connect(out);
  v.play(carrier, scytheAt, scytheAt + 0.8);
};

const reaperPortalWhoosh: SynthRecipe = (v, at) => {
  const out = v.output;
  // Swirling fiery portal: pink noise through two resonant band-passes with an LFO swirl.
  const swirl = v.gain(0);
  v.shape(swirl.gain, at, [[0, 0], [0.3, 0.42], [1.1, 0.36], [1.42, 0]]);
  swirl.connect(out);
  [1, 1.5].forEach((ratio, index) => {
    const source = v.noise('pink');
    const band = v.filter('bandpass', 180 * ratio, 6);
    v.glide(band.frequency, at, [[0, 180 * ratio], [0.7, 520 * ratio], [1.4, 110 * ratio]]);
    v.lfo(band.frequency, 3.5 + index * 0.4, 60 * ratio, at, at + 1.45);
    source.connect(band);
    band.connect(swirl);
    v.playNoise(source, at, at + 1.45);
  });
  // Descending ghostly soul.
  v.tone({ type: 'sine', at: at + 0.05, freq: [[0, 880], [0.6, 523], [1.3, 330]], peak: 0.11, attack: 0.12, decay: 1.25, to: out });
  // Vacuum snap-shut: reverse-envelope noise into a punchy thump, then hard silence.
  const suck = v.noise('white');
  const suckFilter = v.filter('lowpass', 2400, 0.8);
  const suckAmp = v.gain(0);
  suckAmp.gain.setValueAtTime(SILENT, at + 1.45);
  suckAmp.gain.exponentialRampToValueAtTime(0.28, at + 1.6);
  suckAmp.gain.setValueAtTime(0, at + 1.6);
  suck.connect(suckFilter);
  suckFilter.connect(suckAmp);
  suckAmp.connect(out);
  v.playNoise(suck, at + 1.45, at + 1.61);
  v.tone({ type: 'sine', at: at + 1.6, freq: [[0, 90], [0.09, 50]], peak: 0.55, attack: 0.003, decay: 0.095, to: out });
};

// --- Build Mode foley (plan §2.2) ------------------------------------------

const buildPlace: SynthRecipe = (v, at, options) => {
  const out = v.output;
  const p = v.jitter(0.03);
  // Warm wood weight thud common to every furniture placement.
  v.tone({ type: 'sine', at, freq: [[0, 140 * p], [0.07, 55 * p]], peak: 0.24, attack: 0.003, decay: 0.085, to: out });
  v.noiseBurst({ kind: 'pink', at, filter: 'bandpass', freq: 360 * p, q: 2, peak: 0.13, attack: 0.003, decay: 0.055, to: out });

  switch (options.category) {
    case 'tables':
      v.noiseBurst({ kind: 'pink', at, filter: 'bandpass', freq: 320 * p, q: 2.6, peak: 0.18, attack: 0.002, decay: 0.055, to: out });
      v.tone({ type: 'triangle', at, freq: [[0, 190 * p], [0.04, 110 * p]], peak: 0.11, attack: 0.002, decay: 0.048, to: out });
      break;
    case 'seating':
      v.noiseBurst({ kind: 'pink', at, filter: 'lowpass', freq: 260 * p, q: 0.7, peak: 0.18, attack: 0.012, decay: 0.082, to: out });
      break;
    case 'plants':
      v.tone({ type: 'sine', at, freq: 920 * p, peak: 0.11, attack: 0.002, decay: 0.032, to: out });
      v.noiseBurst({ kind: 'pink', at: at + 0.008, filter: 'bandpass', freq: 2400 * p, q: 1.6, peak: 0.08, attack: 0.008, decay: 0.078, to: out });
      break;
    case 'lighting':
      v.tone({ type: 'sine', at, freq: 1480 * p, peak: 0.11, attack: 0.002, decay: 0.055, to: out });
      v.tone({ type: 'sine', at, freq: 2960 * p, peak: 0.03, attack: 0.002, decay: 0.028, to: out });
      break;
    default:
      v.noiseBurst({ kind: 'pink', at, filter: 'bandpass', freq: 480 * p, q: 2.2, peak: 0.15, attack: 0.003, decay: 0.05, to: out });
      break;
  }
};

const buildRotate: SynthRecipe = (v, at) => {
  const out = v.output;
  const p = v.jitter(0.025);
  v.noiseBurst({ kind: 'pink', at, filter: 'bandpass', freq: 900 * p, q: 3, peak: 0.14, attack: 0.001, decay: 0.012, to: out });
  v.noiseBurst({ kind: 'pink', at: at + 0.022, filter: 'bandpass', freq: 1250 * p, q: 3, peak: 0.15, attack: 0.001, decay: 0.014, to: out });
  v.tone({ type: 'triangle', at: at + 0.01, freq: 440 * p, peak: 0.09, attack: 0.002, decay: 0.035, to: out });
};

const buildRemove: SynthRecipe = (v, at) => {
  const out = v.output;
  const p = v.jitter(0.025);
  v.tone({ type: 'sine', at, freq: [[0, 460 * p], [0.095, 180 * p]], peak: 0.17, attack: 0.003, decay: 0.095, to: out });
  v.noiseBurst({
    kind: 'pink', at, filter: 'highpass', freq: [[0, 1200 * p], [0.09, 500 * p]], q: 0.8,
    peak: 0.08, attack: 0.008, decay: 0.09, to: out,
  });
};

const buildRefuse: SynthRecipe = (v, at) => {
  const lp = v.filter('lowpass', 500, 0.8);
  lp.connect(v.output);
  v.tone({ type: 'triangle', at, freq: 190, peak: 0.15, attack: 0.002, decay: 0.038, to: lp });
  v.tone({ type: 'triangle', at: at + 0.04, freq: 150, peak: 0.14, attack: 0.002, decay: 0.042, to: lp });
};

/**
 * Warm tactile parchment/paper unfold for 24h pinned map notes (~370 ms, quiet).
 * Layers a filtered rustle crease, a gentle crisp high-shelf swell, and a soft woody settle.
 */
const pinUnwrap: SynthRecipe = (v, at) => {
  const out = v.output;
  const p = v.jitter(0.035);

  // (0–160 ms) Tactile parchment crease rustle burst gliding upward.
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: [[0, 760 * p], [0.14, 1720 * p]],
    q: 1.7,
    peak: 0.085,
    attack: 0.014,
    decay: 0.145,
    to: out,
  });

  // (40–290 ms) Gentle crisp high-shelf swell as the note opens flat.
  const crispAt = at + 0.04;
  const crispSource = v.noise('white');
  const crispBand = v.filter('bandpass', 2450 * p, 1.05);
  v.glide(crispBand.frequency, crispAt, [[0, 2450 * p], [0.22, 3900 * p]]);
  const highShelf = v.filter('highshelf', 2800 * p, 0.7071);
  v.shape(highShelf.gain, crispAt, [[0, 1], [0.09, 5.5], [0.24, 2]]);
  const crispAmp = v.gain(0);
  v.shape(crispAmp.gain, crispAt, [[0, 0], [0.065, 0.048], [0.24, 0]]);
  crispSource.connect(crispBand);
  crispBand.connect(highShelf);
  highShelf.connect(crispAmp);
  crispAmp.connect(out);
  v.playNoise(crispSource, crispAt, crispAt + 0.25);

  // (140–370 ms) Soft parchment-to-wood settle with gentle brush tail.
  const warmSettle = v.filter('lowpass', 1550 * p, 0.75);
  warmSettle.connect(out);
  v.tone({
    type: 'triangle',
    at: at + 0.155,
    freq: [[0, 310 * p], [0.095, 205 * p]],
    peak: 0.052,
    attack: 0.008,
    decay: 0.135,
    to: warmSettle,
  });
  v.tone({
    type: 'sine',
    at: at + 0.165,
    freq: [[0, 520 * p], [0.11, 440 * p]],
    peak: 0.026,
    attack: 0.01,
    decay: 0.16,
    to: warmSettle,
  });
  v.noiseBurst({
    kind: 'pink',
    at: at + 0.145,
    filter: 'bandpass',
    freq: [[0, 1220 * p], [0.18, 720 * p]],
    q: 1.4,
    peak: 0.038,
    attack: 0.022,
    decay: 0.175,
    to: out,
  });
};
// --- Goals & Daily Tasks SFX (LIT-115 §3.3) ------------------------------------

const clampPitch = (pitch: number | undefined): number =>
  Math.min(2.0, Math.max(0.5, finite(pitch ?? 1, 1)));

/** Warm marimba pop on Quick-Add or inline goal task submit (~65ms, 1 voice). */
const tasksQuickAddPop: SynthRecipe = (v, at) => {
  const osc = v.osc('sine', 420);
  v.glide(osc.frequency, at, [[0, 420], [0.055, 680]]);
  const amp = v.gain(0);
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(0.18, at + 0.003);
  amp.gain.exponentialRampToValueAtTime(0.001, at + 0.065);
  osc.connect(amp);
  amp.connect(v.output);
  v.play(osc, at, at + 0.07);
};

/** Warm marimba fifth dyad on task check-off with pitch-escalation streak (~220ms, 2 voices). */
const tasksCheckChime: SynthRecipe = (v, at, options) => {
  const pitch = clampPitch(options.pitch);
  const lp = v.filter('lowpass', 2400, 1.2);
  lp.connect(v.output);
  v.tone({
    type: 'triangle',
    at,
    freq: 587.33 * pitch,
    peak: 0.22,
    attack: 0.004,
    decay: 0.2,
    to: lp,
  });
  v.tone({
    type: 'sine',
    at: at + 0.018,
    freq: 880 * pitch,
    peak: 0.14,
    attack: 0.004,
    decay: 0.2,
    to: lp,
  });
};

/** Soft non-punitive tactile tick on task uncheck (~50ms, 1 voice). */
const tasksUncheckTick: SynthRecipe = (v, at) => {
  const lp = v.filter('lowpass', 900);
  lp.connect(v.output);
  v.tone({
    type: 'triangle',
    at,
    freq: [[0, 360], [0.045, 240]],
    peak: 0.11,
    attack: 0.002,
    decay: 0.048,
    to: lp,
  });
};

/** Kalimba harmonic pluck scaling from C5 toward G5 as goal progress fills (~95ms, 1 voice). */
const tasksGoalProgressTick: SynthRecipe = (v, at, options) => {
  const scale =
    options.progressPct !== undefined
      ? 1 + Math.min(100, Math.max(0, finite(options.progressPct, 0))) / 200
      : clampPitch(options.pitch);
  v.tone({
    type: 'sine',
    at,
    freq: NOTE.C5 * scale,
    peak: 0.13,
    attack: 0.003,
    decay: 0.09,
    to: v.output,
  });
};

/** Warm celesta Major-9th arpeggio when a goal reaches 100% / done (~780ms). */
const tasksGoalCompleteFanfare: SynthRecipe = (v, at) => {
  const lp = v.filter('lowpass', 3200);
  lp.connect(v.output);
  const notes: ReadonlyArray<readonly [number, number, number]> = [
    [NOTE.C5, 0, 0.18],
    [NOTE.E5, 0.07, 0.2],
    [NOTE.G5, 0.14, 0.24],
    [NOTE.D6, 0.22, 0.55],
  ];
  for (const [hz, offset, decay] of notes) {
    const when = at + offset;
    v.tone({ type: 'triangle', at: when, freq: hz, peak: 0.15, attack: 0.005, decay, to: lp });
    v.tone({ type: 'sine', at: when, freq: hz, peak: 0.09, attack: 0.005, decay: decay * 0.9, to: lp });
  }
};

/** Sunlit wind-chime triad when Today hits All Clear (~520ms, 3 voices). */
const tasksAllClearSparkle: SynthRecipe = (v, at) => {
  const air = v.filter('highshelf', 3200);
  air.gain.value = 3;
  air.connect(v.output);
  const notes: ReadonlyArray<readonly [number, number]> = [
    [NOTE.C6, 0],
    [NOTE.E6, 0.055],
    [NOTE.G6, 0.11],
  ];
  for (const [hz, offset] of notes) {
    v.tone({
      type: 'sine',
      at: at + offset,
      freq: hz,
      peak: 0.18,
      attack: 0.005,
      decay: 0.4,
      to: air,
    });
  }
};

// --- Daily Check-in Prompt SFX (LIT-142) ---------------------------------------

/** Gentle two-tone morning chime when the daily check-in prompt appears (~380ms, 2 voices). */
const checkinPromptChime: SynthRecipe = (v, at, options) => {
  const pitch = clampPitch(options.pitch);
  const lp = v.filter('lowpass', 2200, 1.0);
  lp.connect(v.output);
  v.tone({
    type: 'triangle',
    at,
    freq: NOTE.C5 * pitch,
    peak: 0.16,
    attack: 0.008,
    decay: 0.24,
    to: lp,
  });
  v.tone({
    type: 'sine',
    at: at + 0.075,
    freq: NOTE.G5 * pitch,
    peak: 0.13,
    attack: 0.008,
    decay: 0.28,
    to: lp,
  });
};

export const SOUND_DEFINITIONS: Record<SoundId, SoundDefinition> = {
  'ui.inspectorTap': { bus: 'ui', priority: 1, render: inspectorTap },
  'ui.drawerOpen': { bus: 'ui', priority: 1, render: drawerWhisper(380, 1150, 0.09) },
  'ui.drawerClose': { bus: 'ui', priority: 1, render: drawerWhisper(950, 340, 0.07) },
  'ui.chatSend': { bus: 'ui', priority: 2, render: chatSend },
  'ui.chatReceive': { bus: 'ui', priority: 2, render: chatReceive },
  'reward.coinCling': { bus: 'sfx', priority: 1, render: coinCling },
  'reward.coinCascade': { bus: 'sfx', priority: 2, render: coinCascade },
  'reward.giftSparkle': { bus: 'sfx', priority: 2, render: giftSparkle },
  'gym.restTick': { bus: 'sfx', priority: 2, render: restTick },
  'gym.restFinishBell': { bus: 'sfx', priority: 3, render: restFinishBell },
  'gym.workoutFanfare': { bus: 'sfx', priority: 3, render: workoutFanfare },
  'reaper.stage1_lightning': { bus: 'sfx', priority: 4, render: reaperLightning },
  'reaper.stage2_bell_drone': { bus: 'sfx', priority: 4, render: reaperBellDrone },
  'reaper.stage3_portal_whoosh': { bus: 'sfx', priority: 4, render: reaperPortalWhoosh },
  'step.wood': { bus: 'sfx', priority: 0, render: FOOTSTEP_RECIPES['step.wood'] },
  'build.place': { bus: 'sfx', priority: 2, render: buildPlace },
  'build.rotate': { bus: 'sfx', priority: 2, render: buildRotate },
  'build.remove': { bus: 'sfx', priority: 2, render: buildRemove },
  'build.refuse': { bus: 'ui', priority: 1, render: buildRefuse },
  'pin.unwrap': { bus: 'sfx', priority: 2, render: pinUnwrap },
  'pet.cat': { bus: 'sfx', priority: 2, render: PET_SOUND_RECIPES['pet.cat'] },
  'pet.dog': { bus: 'sfx', priority: 2, render: PET_SOUND_RECIPES['pet.dog'] },
  'pet.bunny': { bus: 'sfx', priority: 2, render: PET_SOUND_RECIPES['pet.bunny'] },
  'pet.fox': { bus: 'sfx', priority: 2, render: PET_SOUND_RECIPES['pet.fox'] },
  'pet.shiba': { bus: 'sfx', priority: 2, render: PET_SOUND_RECIPES['pet.shiba'] },
  'pet.owl': { bus: 'sfx', priority: 2, render: PET_SOUND_RECIPES['pet.owl'] },
  'pet.adopt': { bus: 'sfx', priority: 3, render: PET_SOUND_RECIPES['pet.adopt'] },
  'tasks.quickAddPop': { bus: 'ui', priority: 2, render: tasksQuickAddPop },
  'tasks.checkChime': { bus: 'sfx', priority: 2, render: tasksCheckChime },
  'tasks.uncheckTick': { bus: 'ui', priority: 1, render: tasksUncheckTick },
  'tasks.goalProgressTick': { bus: 'ui', priority: 2, render: tasksGoalProgressTick },
  'tasks.goalCompleteFanfare': { bus: 'sfx', priority: 3, render: tasksGoalCompleteFanfare },
  'tasks.allClearSparkle': { bus: 'sfx', priority: 3, render: tasksAllClearSparkle },
  'checkin.promptChime': { bus: 'sfx', priority: 2, render: checkinPromptChime },
};

export const SOUND_IDS = Object.keys(SOUND_DEFINITIONS) as SoundId[];

/** Renders `id` into a fresh voice connected to `destination`. */
export function renderSound(
  ctx: BaseAudioContext,
  destination: AudioNode,
  id: SoundId,
  at: number,
  options: SoundOptions = {},
  random: () => number = Math.random,
): Voice {
  const voice = new Voice(ctx, destination, random);
  if (options.gain !== undefined) voice.output.gain.value = Math.min(1, Math.max(0, finite(options.gain, 1)));
  try {
    SOUND_DEFINITIONS[id].render(voice, Math.max(0, finite(at, ctx.currentTime)), options);
  } catch {
    voice.cancel(0.005);
  }
  voice.seal();
  return voice;
}
