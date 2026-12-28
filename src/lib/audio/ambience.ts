/**
 * LIT-79 Phase 3 — Opt-in procedural Sunlit Conservatory ambience bed.
 *
 * 100% procedural Web Audio (zero external audio files, zero fetches):
 * - Gentle filtered breeze: looping pink noise through a slowly modulated bandpass filter.
 * - Warm coffee-loft resonance / espresso hum: low sine + triangle drone with a slow LFO.
 * - Sparse soft birdsong chirps on a gentle random timeout (paused while hidden/interrupted
 *   so background tabs never schedule bursts or leak timers).
 *
 * Uses a small fixed set of long-lived nodes, 800 ms fade-in / fade-out crossfades, and
 * guards against node duplication on repeated start/stop or visibility toggles.
 */
import { finite, getNoiseBuffer, Voice } from './synthSfx';
import type { AmbiencePreset, WeatherLayer } from './types';

export const AMBIENCE_FADE_SECONDS = 0.8;
export const AMBIENCE_TEARDOWN_MARGIN_SECONDS = 0.05;
export const AMBIENCE_CHIRP_MIN_MS = 4_500;
export const AMBIENCE_CHIRP_MAX_MS = 11_500;

interface PresetTuning {
  breezeFreqHz: number;
  breezeQ: number;
  breezeGain: number;
  humGain: number;
  chirpsEnabled: boolean;
}

const PRESET_TUNING: Readonly<Record<AmbiencePreset, PresetTuning>> = {
  sunlit_conservatory: {
    breezeFreqHz: 460,
    breezeQ: 0.9,
    breezeGain: 0.075,
    humGain: 0.8,
    chirpsEnabled: true,
  },
  cozy_loft: {
    breezeFreqHz: 340,
    breezeQ: 1.1,
    breezeGain: 0.055,
    humGain: 0.95,
    chirpsEnabled: false,
  },
  evening_garden: {
    breezeFreqHz: 540,
    breezeQ: 0.8,
    breezeGain: 0.085,
    humGain: 0.55,
    chirpsEnabled: true,
  },
};

export interface AmbienceStateSnapshot {
  running: boolean;
  paused: boolean;
  stopping: boolean;
  preset: AmbiencePreset;
  weather: WeatherLayer;
  weatherIntensity: number;
  bedCount: number;
}

export interface AmbienceControllerOptions {
  random?: () => number;
  chirpMinMs?: number;
  chirpMaxMs?: number;
}

interface AmbienceBedGraph {
  bedGain: GainNode;
  breezeFilter: BiquadFilterNode;
  breezeGain: GainNode;
  humOutGain: GainNode;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function rampLinear(param: AudioParam, target: number, now: number, durationSeconds: number): void {
  const safeTarget = Math.max(0, finite(target, 0));
  const safeNow = Math.max(0, finite(now, 0));
  const dur = Math.max(0.01, finite(durationSeconds, AMBIENCE_FADE_SECONDS));
  try {
    param.cancelScheduledValues(safeNow);
    param.setValueAtTime(Math.max(0, finite(param.value, 0)), safeNow);
    param.linearRampToValueAtTime(safeTarget, safeNow + dur);
  } catch {
    param.value = safeTarget;
  }
}

export class AmbienceController {
  private readonly random: () => number;
  private readonly chirpMinMs: number;
  private readonly chirpMaxMs: number;

  private ctx: AudioContext | null = null;
  private destination: AudioNode | null = null;
  private bed: AmbienceBedGraph | null = null;
  private active = false;
  private paused = false;
  private stopping = false;
  private bedCreations = 0;

  private preset: AmbiencePreset = 'sunlit_conservatory';
  private weather: WeatherLayer = 'none';
  private weatherIntensity = 0;

  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private chirpTimer: ReturnType<typeof setTimeout> | null = null;
  private activeChirp: Voice | null = null;

  constructor(options: AmbienceControllerOptions = {}) {
    this.random = options.random ?? Math.random;
    this.chirpMinMs = Math.max(50, options.chirpMinMs ?? AMBIENCE_CHIRP_MIN_MS);
    this.chirpMaxMs = Math.max(this.chirpMinMs, options.chirpMaxMs ?? AMBIENCE_CHIRP_MAX_MS);
  }

  getState(): AmbienceStateSnapshot {
    return {
      running: this.active && this.bed !== null,
      paused: this.paused,
      stopping: this.stopping,
      preset: this.preset,
      weather: this.weather,
      weatherIntensity: this.weatherIntensity,
      bedCount: this.bed ? 1 : 0,
    };
  }

  /** Total number of times the long-lived bed graph was built (for duplication tests). */
  get bedCreationCount(): number {
    return this.bedCreations;
  }

  /** True when a chirp timeout is currently armed. */
  get hasPendingChirpTimer(): boolean {
    return this.chirpTimer !== null;
  }

  /** Starts (or smoothly resumes/fades back in) the procedural bed routed to `destination`. */
  start(ctx: AudioContext, destination: AudioNode): void {
    this.clearStopTimer();

    if (this.bed && this.ctx === ctx && this.destination === destination) {
      if (this.active && !this.stopping) {
        if (this.paused) this.resume();
        return;
      }
      // Re-enabled mid fade-out: reuse the existing long-lived nodes without duplication.
      this.active = true;
      this.stopping = false;
      this.paused = false;
      rampLinear(this.bed.bedGain.gain, 1, ctx.currentTime, AMBIENCE_FADE_SECONDS);
      this.applyTuning(0.25);
      this.scheduleNextChirp();
      return;
    }

    if (this.bed) this.teardownBed();

    const bed = this.buildBed(ctx, destination);
    if (!bed) return;

    this.ctx = ctx;
    this.destination = destination;
    this.bed = bed;
    this.bedCreations += 1;
    this.active = true;
    this.stopping = false;
    this.paused = false;

    const now = ctx.currentTime;
    try {
      bed.bedGain.gain.cancelScheduledValues(now);
      bed.bedGain.gain.setValueAtTime(0, now);
      bed.bedGain.gain.linearRampToValueAtTime(1, now + AMBIENCE_FADE_SECONDS);
    } catch {
      bed.bedGain.gain.value = 1;
    }

    this.scheduleNextChirp();
  }

  /** Smoothly fades out over 800 ms and disconnects nodes (or tears down immediately). */
  stop(immediate = false): void {
    this.clearChirpTimer();
    this.cancelActiveChirp(immediate ? 0.01 : 0.08);

    if (!this.bed || !this.ctx) {
      this.clearStopTimer();
      this.active = false;
      this.stopping = false;
      this.paused = false;
      return;
    }

    if (immediate) {
      this.teardownBed();
      return;
    }

    if (this.stopping) return;

    this.active = false;
    this.stopping = true;
    this.paused = false;
    rampLinear(this.bed.bedGain.gain, 0, this.ctx.currentTime, AMBIENCE_FADE_SECONDS);
    this.clearStopTimer();
    this.stopTimer = setTimeout(
      () => this.teardownBed(),
      (AMBIENCE_FADE_SECONDS + AMBIENCE_TEARDOWN_MARGIN_SECONDS) * 1000,
    );
  }

  /** Pauses timers and transient chirps on hide/interrupt without duplicating bed nodes. */
  pause(): void {
    this.clearChirpTimer();
    this.cancelActiveChirp(0.02);
    if (this.active && !this.stopping) {
      this.paused = true;
    }
  }

  /** Resumes chirp scheduling after the context returns to `'running'`. */
  resume(): void {
    if (!this.active || this.stopping || !this.bed) return;
    this.paused = false;
    this.scheduleNextChirp();
  }

  /** Future hook for hub/time-of-day presets. Safe no-op when ambience is idle. */
  setPreset(preset: AmbiencePreset): void {
    this.preset = preset;
    this.applyTuning(0.6);
    if (this.active && !this.paused && !this.stopping) {
      if (PRESET_TUNING[this.preset].chirpsEnabled) this.scheduleNextChirp();
      else this.clearChirpTimer();
    }
  }

  /** Future hook for weather overlays (rain, breeze, evening). Safe no-op when idle. */
  setWeatherLayer(layer: WeatherLayer, intensity = 0.5): void {
    this.weather = layer;
    this.weatherIntensity = layer === 'none' ? 0 : clamp01(intensity);
    this.applyTuning(0.6);
  }

  dispose(): void {
    this.stop(true);
    this.ctx = null;
    this.destination = null;
  }

  // --- Internals -------------------------------------------------------------

  private computeTuning(): { breezeFreqHz: number; breezeQ: number; breezeGain: number; humGain: number } {
    const base = PRESET_TUNING[this.preset];
    let { breezeFreqHz, breezeQ, breezeGain, humGain } = base;
    if (this.weather === 'rain') {
      breezeFreqHz += 420 * this.weatherIntensity;
      breezeQ = Math.max(0.45, breezeQ - 0.35 * this.weatherIntensity);
      breezeGain += 0.045 * this.weatherIntensity;
    } else if (this.weather === 'breeze') {
      breezeFreqHz += 120 * this.weatherIntensity;
      breezeGain += 0.03 * this.weatherIntensity;
    } else if (this.weather === 'evening') {
      breezeFreqHz = Math.max(240, breezeFreqHz - 60 * this.weatherIntensity);
      humGain = Math.max(0.3, humGain - 0.15 * this.weatherIntensity);
    }
    return { breezeFreqHz, breezeQ, breezeGain, humGain };
  }

  private applyTuning(rampSeconds: number): void {
    if (!this.bed || !this.ctx) return;
    const now = this.ctx.currentTime;
    const { breezeFreqHz, breezeQ, breezeGain, humGain } = this.computeTuning();
    rampLinear(this.bed.breezeFilter.frequency, breezeFreqHz, now, rampSeconds);
    rampLinear(this.bed.breezeFilter.Q, breezeQ, now, rampSeconds);
    rampLinear(this.bed.breezeGain.gain, breezeGain, now, rampSeconds);
    rampLinear(this.bed.humOutGain.gain, humGain, now, rampSeconds);
  }

  private buildBed(ctx: AudioContext, destination: AudioNode): AmbienceBedGraph | null {
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    const track = <T extends AudioNode>(node: T): T => {
      nodes.push(node);
      return node;
    };

    try {
      const tuning = this.computeTuning();
      const now = ctx.currentTime;

      const bedGain = track(ctx.createGain());
      bedGain.gain.value = 0;
      bedGain.connect(destination);

      // 1. Gentle filtered breeze: looping pink noise -> slowly modulated bandpass -> gain.
      const breezeNoise = track(ctx.createBufferSource());
      breezeNoise.buffer = getNoiseBuffer(ctx, 'pink', this.random);
      breezeNoise.loop = true;

      const breezeFilter = track(ctx.createBiquadFilter());
      breezeFilter.type = 'bandpass';
      breezeFilter.frequency.value = tuning.breezeFreqHz;
      breezeFilter.Q.value = tuning.breezeQ;

      const breezeLfo = track(ctx.createOscillator());
      breezeLfo.type = 'sine';
      breezeLfo.frequency.value = 0.09;
      const breezeLfoDepth = track(ctx.createGain());
      breezeLfoDepth.gain.value = 110;
      breezeLfo.connect(breezeLfoDepth);
      breezeLfoDepth.connect(breezeFilter.frequency);

      const breezeGain = track(ctx.createGain());
      breezeGain.gain.value = tuning.breezeGain;

      breezeNoise.connect(breezeFilter);
      breezeFilter.connect(breezeGain);
      breezeGain.connect(bedGain);

      // 2. Warm coffee-loft resonance / espresso hum: soft sine + triangle drone with slow LFO.
      const humFilter = track(ctx.createBiquadFilter());
      humFilter.type = 'lowpass';
      humFilter.frequency.value = 250;
      humFilter.Q.value = 0.7;

      const humOsc1 = track(ctx.createOscillator());
      humOsc1.type = 'sine';
      humOsc1.frequency.value = 110;
      const humGain1 = track(ctx.createGain());
      humGain1.gain.value = 0.024;
      humOsc1.connect(humGain1);
      humGain1.connect(humFilter);

      const humOsc2 = track(ctx.createOscillator());
      humOsc2.type = 'triangle';
      humOsc2.frequency.value = 164.81;
      const humGain2 = track(ctx.createGain());
      humGain2.gain.value = 0.011;
      humOsc2.connect(humGain2);
      humGain2.connect(humFilter);

      const humOutGain = track(ctx.createGain());
      humOutGain.gain.value = tuning.humGain;
      humFilter.connect(humOutGain);
      humOutGain.connect(bedGain);

      const humLfo = track(ctx.createOscillator());
      humLfo.type = 'sine';
      humLfo.frequency.value = 0.07;
      const humLfoDepth = track(ctx.createGain());
      humLfoDepth.gain.value = 0.16;
      humLfo.connect(humLfoDepth);
      humLfoDepth.connect(humOutGain.gain);

      sources.push(breezeNoise, breezeLfo, humOsc1, humOsc2, humLfo);
      for (const source of sources) source.start(now);

      return { bedGain, breezeFilter, breezeGain, humOutGain, sources, nodes };
    } catch {
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore partial teardown errors.
        }
      }
      return null;
    }
  }

  private teardownBed(): void {
    this.clearStopTimer();
    this.clearChirpTimer();
    this.cancelActiveChirp(0.01);
    const bed = this.bed;
    this.bed = null;
    this.active = false;
    this.stopping = false;
    this.paused = false;
    if (!bed) return;
    for (const source of bed.sources) {
      try {
        source.stop(0);
      } catch {
        // Already stopped.
      }
    }
    for (const node of bed.nodes) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
  }

  private scheduleNextChirp(): void {
    if (this.chirpTimer !== null) return;
    if (!this.active || this.paused || this.stopping) return;
    if (!PRESET_TUNING[this.preset].chirpsEnabled) return;
    const span = this.chirpMaxMs - this.chirpMinMs;
    const delayMs = this.chirpMinMs + clamp01(this.random()) * span;
    this.chirpTimer = setTimeout(() => {
      this.chirpTimer = null;
      this.triggerBirdsongChirp();
    }, delayMs);
  }

  private triggerBirdsongChirp(): void {
    if (!this.active || this.paused || this.stopping || !this.bed || !this.ctx) return;
    if ((this.ctx.state as string) !== 'running') return;
    if (!PRESET_TUNING[this.preset].chirpsEnabled) return;

    this.cancelActiveChirp(0.02);

    const ctx = this.ctx;
    const at = ctx.currentTime + 0.01;
    const voice = new Voice(ctx, this.bed.bedGain, this.random);
    try {
      let target: AudioNode = voice.output;
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = voice.adopt(ctx.createStereoPanner());
        panner.pan.value = (this.random() * 2 - 1) * 0.52;
        panner.connect(target);
        target = panner;
      }
      const lp = voice.filter('lowpass', 5200, 0.7);
      lp.connect(target);

      const syllables = this.random() < 0.45 ? 3 : 2;
      const baseHz = 2500 + this.random() * 950;
      for (let i = 0; i < syllables; i += 1) {
        const when = at + i * (0.095 + this.random() * 0.035);
        const startHz = baseHz * (0.94 + i * 0.07);
        const peakHz = startHz * (1.16 + this.random() * 0.14);
        const endHz = startHz * (0.98 + this.random() * 0.1);
        const osc = voice.osc('sine', startHz);
        voice.glide(osc.frequency, when, [[0, startHz], [0.04, peakHz], [0.095, endHz]]);
        // Subtle FM trill gives a natural sunlit songbird texture.
        voice.lfo(osc.frequency, 24 + this.random() * 12, 42, when, when + 0.11);
        const amp = voice.gain(0);
        const end = voice.envelope(amp.gain, when, 0.01, 0.036 + this.random() * 0.012, 0.088);
        osc.connect(amp);
        amp.connect(lp);
        voice.play(osc, when, end + 0.015);
      }
    } catch {
      voice.cancel(0.01);
    }
    voice.seal();
    if (!voice.ended) {
      this.activeChirp = voice;
      voice.onEnded(() => {
        if (this.activeChirp === voice) this.activeChirp = null;
      });
    }

    this.scheduleNextChirp();
  }

  private cancelActiveChirp(fadeSeconds: number): void {
    const chirp = this.activeChirp;
    this.activeChirp = null;
    chirp?.cancel(fadeSeconds);
  }

  private clearStopTimer(): void {
    if (this.stopTimer !== null) clearTimeout(this.stopTimer);
    this.stopTimer = null;
  }

  private clearChirpTimer(): void {
    if (this.chirpTimer !== null) clearTimeout(this.chirpTimer);
    this.chirpTimer = null;
  }
}
