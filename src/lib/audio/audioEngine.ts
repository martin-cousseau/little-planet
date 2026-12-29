/**
 * LIT-79 AudioEngine: one lazy Web Audio graph for the whole app.
 *
 * - Never builds an AudioContext at import time or during SSR; only inside a user
 *   gesture or an explicit `unlock()` call.
 * - iOS Safari / standalone PWA first-gesture unlock (touchend, click, pointerdown, keydown;
 *   WebKit only grants user activation on touchend/click) with a 1-sample silent buffer kick,
 *   a coalesced, never-rejecting resume, the iOS 17+ audioSession playback hint and a silent
 *   inline <audio> kick so the hardware mute switch does not silence Web Audio.
 * - A gesture-triggered play() while the context is not running unlocks synchronously and
 *   plays once resume settles (within a short staleness window) instead of being dropped.
 * - Suspends when the page is hidden, resumes when it comes back, and recovers from
 *   WebKit's non-standard `'interrupted'` state.
 * - Mixer: ambience / sfx / ui → duck → master → soft limiter → destination.
 */
import { AmbienceController, type AmbienceControllerOptions } from './ambience';
import {
  AUDIO_PREFS_STORAGE_KEY, applyPrefsPatch, clamp01, DEFAULT_AUDIO_PREFS, loadPrefs, prefsEqual, savePrefs,
} from './prefs';
import { ReaperAudioController } from './reaper';
import { computeSpatialGainPan, type SpatialResult } from './spatial';
import { renderSound, SOUND_DEFINITIONS, type Voice } from './synthSfx';
import type {
  AmbiencePreset, AudioEngineMode, AudioPrefs, AudioPrefsPatch, ExtendedAudioContextState, PlayingSound,
  SoundId, SoundOptions, SourceBus, WeatherLayer, WorldPosition,
} from './types';

export const MAX_CONCURRENT_VOICES = 16;
export const UNLOCK_EVENTS = ['touchend', 'click', 'pointerdown', 'touchstart', 'keydown'] as const;
export const LIMITER_SETTINGS = Object.freeze({ threshold: -3, knee: 6, ratio: 6, attack: 0.003, release: 0.12 });
export const GYM_FANFARE_AMBIENCE_DUCK_TOKEN = 'gym-fanfare';
export const GYM_FANFARE_AMBIENCE_DUCK_LEVEL = 0.35;
export const GYM_FANFARE_DUCK_HOLD_MS = 2500;

/** Default de-click ramp (setTargetAtTime time constant = seconds / 3). */
const GAIN_RAMP_SECONDS = 0.045;
const HIDE_FADE_SECONDS = 0.02;
const RESTORE_FADE_SECONDS = 0.04;
const SUSPEND_DELAY_MS = 30;
/** A resume that has been pending this long (e.g. no user activation) is retried on the next gesture. */
const RESUME_STALE_MS = 1500;
const START_LOOKAHEAD = 0.005;
/** A play() deferred until resume settles is dropped if the resume took longer than this. */
const DEFERRED_PLAY_MAX_MS = 500;
/** 1-sample silent PCM WAV; played through an inline <audio> to select iOS's playback route. */
export const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
const MAX_DELAY_SECONDS = 4;

const CAPTURE_PASSIVE: AddEventListenerOptions = { capture: true, passive: true };
const noop = () => {};

/** Perceptual slider curve: v^1.8, exactly 0 at (or below) 0.001. */
export function perceptualGain(value: number): number {
  if (Number.isNaN(value)) return 0;
  const v = clamp01(value);
  return v <= 0.001 ? 0 : v ** 1.8;
}

export interface BusTargets {
  master: number;
  ambience: number;
  sfx: number;
  ui: number;
}

export function computeBusTargets(prefs: Readonly<AudioPrefs>): BusTargets {
  return {
    master: prefs.muted ? 0 : perceptualGain(prefs.master),
    ambience: perceptualGain(prefs.ambience),
    sfx: perceptualGain(prefs.sfx),
    ui: perceptualGain(prefs.ui),
  };
}

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

export function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function stateOf(ctx: BaseAudioContext): ExtendedAudioContextState {
  return ctx.state as ExtendedAudioContextState;
}

function rampParam(param: AudioParam, target: number, now: number, seconds = GAIN_RAMP_SECONDS): void {
  const value = Number.isFinite(target) ? Math.max(0, target) : 0;
  try {
    param.cancelScheduledValues(now);
    param.setValueAtTime(Number.isFinite(param.value) ? param.value : 0, now);
    param.setTargetAtTime(value, now, Math.max(0.001, seconds / 3));
  } catch {
    param.value = value;
  }
}

interface MixerGraph {
  master: GainNode;
  duck: GainNode;
  ambience: GainNode;
  sfx: GainNode;
  ui: GainNode;
  ambienceDuck: GainNode;
  limiter: DynamicsCompressorNode | null;
}

interface ActiveVoice {
  voice: Voice;
  priority: number;
  seq: number;
}

export interface AudioEngineOptions {
  random?: () => number;
  ambience?: Omit<AmbienceControllerOptions, 'random'>;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private graph: MixerGraph | null = null;
  private mode: AudioEngineMode = 'idle';
  private prefs: AudioPrefs | null = null;
  private readonly prefListeners = new Set<() => void>();
  private gestureArmed = false;
  private lifecycleInstalled = false;
  private storageInstalled = false;
  private resumePromise: Promise<boolean> | null = null;
  private resumeFromGesture = false;
  private resumeStartedAt = 0;
  private suspendedByVisibility = false;
  private needsRecovery = false;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  private gymFanfareDuckTimer: ReturnType<typeof setTimeout> | null = null;
  private voices: ActiveVoice[] = [];
  private voiceSeq = 0;
  private readonly duckLevels = new Map<string, number>();
  private readonly ambienceDuckLevels = new Map<string, number>();
  private listenerState: { position: WorldPosition; zoom: number } | null = null;
  private silentMedia: HTMLAudioElement | null = null;
  private readonly random: () => number;

  /** Per-pet 3-stage death audio. Feed it `onDeathStagesChange` snapshots via `sync()`. */
  readonly reaper: ReaperAudioController;
  /** Opt-in procedural Sunlit Conservatory ambience bed routed through `ambienceDuck -> ambience`. */
  readonly ambience: AmbienceController;

  constructor(options: AudioEngineOptions = {}) {
    this.random = options.random ?? Math.random;
    this.reaper = new ReaperAudioController(this);
    this.ambience = new AmbienceController({ ...options.ambience, random: this.random });
  }

  // --- State -----------------------------------------------------------------------

  getMode(): AudioEngineMode {
    return this.mode;
  }

  getContextState(): ExtendedAudioContextState | 'none' {
    return this.ctx ? stateOf(this.ctx) : 'none';
  }

  isRecoveryPending(): boolean {
    return this.needsRecovery;
  }

  isGestureArmed(): boolean {
    return this.gestureArmed;
  }

  get activeVoiceCount(): number {
    return this.voices.length;
  }

  // --- Preferences -------------------------------------------------------------------

  /** Stable snapshot (same object until something changes), for useSyncExternalStore. */
  getPrefs = (): AudioPrefs => {
    if (this.prefs) return this.prefs;
    if (typeof window === 'undefined') return DEFAULT_AUDIO_PREFS;
    this.prefs = loadPrefs();
    this.installStorageListener();
    return this.prefs;
  };

  getServerPrefs = (): AudioPrefs => DEFAULT_AUDIO_PREFS;

  subscribe = (listener: () => void): (() => void) => {
    this.prefListeners.add(listener);
    this.installStorageListener();
    return () => {
      this.prefListeners.delete(listener);
    };
  };

  setPrefs(patch: AudioPrefsPatch): AudioPrefs {
    const current = this.getPrefs();
    const next = applyPrefsPatch(current, patch, Date.now());
    if (prefsEqual(current, next)) return current;
    this.prefs = next;
    savePrefs(next);
    this.applyGains();
    this.syncAmbience();
    this.emitPrefs();
    return next;
  }

  private emitPrefs(): void {
    for (const listener of [...this.prefListeners]) listener();
  }

  private installStorageListener(): void {
    if (this.storageInstalled || typeof window === 'undefined') return;
    this.storageInstalled = true;
    window.addEventListener('storage', this.handleStorage);
  }

  private readonly handleStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== AUDIO_PREFS_STORAGE_KEY) return;
    const current = this.getPrefs();
    const next = loadPrefs();
    if (prefsEqual(current, next)) return;
    this.prefs = next;
    this.applyGains();
    this.syncAmbience();
    this.emitPrefs();
  };

  // --- Unlock & lifecycle --------------------------------------------------------------

  /** Arms first-gesture unlock and page lifecycle handling. Idempotent; call from a root client mount. */
  installUnlockListeners(): void {
    if (typeof window === 'undefined' || this.mode === 'unsupported') return;
    this.installLifecycle();
    if (this.ctx && stateOf(this.ctx) === 'running') return;
    this.armGesture();
  }

  /** Explicit unlock (call from a tap). Resolves true once audio is running; never rejects. */
  unlock(options?: { fromGesture?: boolean }): Promise<boolean> {
    const fromGesture = options?.fromGesture ?? true;
    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve(false);
    if (fromGesture) {
      this.applyPlaybackAudioSession();
      this.kickSilentBuffer(ctx);
      this.kickSilentMediaElement();
    }
    if (stateOf(ctx) === 'running') {
      this.onRunning();
      return Promise.resolve(true);
    }
    return this.safeResume(fromGesture);
  }

  private readonly handleGesture = (): void => {
    const ctx = this.ensureContext();
    if (!ctx) return;
    // Everything below runs synchronously inside the gesture: iOS only honours
    // resume()/start()/play() while the user activation is still on the stack.
    this.applyPlaybackAudioSession();
    this.kickSilentBuffer(ctx);
    this.kickSilentMediaElement();
    if (stateOf(ctx) === 'running') this.onRunning();
    else void this.safeResume(true);
  };

  private armGesture(): void {
    if (this.gestureArmed || typeof window === 'undefined' || this.mode === 'unsupported') return;
    this.gestureArmed = true;
    for (const type of UNLOCK_EVENTS) window.addEventListener(type, this.handleGesture, CAPTURE_PASSIVE);
  }

  private disarmGesture(): void {
    if (!this.gestureArmed || typeof window === 'undefined') return;
    this.gestureArmed = false;
    for (const type of UNLOCK_EVENTS) window.removeEventListener(type, this.handleGesture, CAPTURE_PASSIVE);
  }

  private installLifecycle(): void {
    if (this.lifecycleInstalled || typeof window === 'undefined') return;
    this.lifecycleInstalled = true;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.handleVisibility);
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('pageshow', this.handleWake);
    window.addEventListener('focus', this.handleWake);
    this.installStorageListener();
  }

  private readonly handleVisibility = (): void => {
    if (this.isHidden()) this.onHidden(false);
    else this.onVisible();
  };

  private readonly handlePageHide = (): void => this.onHidden(true);

  private readonly handleWake = (): void => this.onVisible();

  private isHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private onHidden(immediate: boolean): void {
    this.clearSuspendTimer();
    this.ambience.pause();
    const ctx = this.ctx;
    if (!ctx || stateOf(ctx) === 'closed') return;
    this.suspendedByVisibility = true;
    if (this.graph) rampParam(this.graph.master.gain, 0, ctx.currentTime, HIDE_FADE_SECONDS);
    if (immediate) this.suspendNow(true);
    else this.suspendTimer = setTimeout(() => this.suspendNow(false), SUSPEND_DELAY_MS);
  }

  private suspendNow(force: boolean): void {
    this.suspendTimer = null;
    const ctx = this.ctx;
    if (!ctx || stateOf(ctx) === 'closed') return;
    if (!force && !this.isHidden()) return;
    try {
      void Promise.resolve(ctx.suspend()).catch(noop);
    } catch {
      // Nothing to do; the master is already faded out.
    }
  }

  private clearSuspendTimer(): void {
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
  }

  private onVisible(): void {
    this.clearSuspendTimer();
    const ctx = this.ctx;
    if (!ctx || this.isHidden()) return;
    const state = stateOf(ctx);
    if (state === 'closed') return;
    if (state === 'running') {
      if (this.suspendedByVisibility || this.needsRecovery) this.onRunning();
      return;
    }
    // iOS cannot resume an interrupted context without a fresh gesture: be ready for the next tap.
    this.armGesture();
    if (this.suspendedByVisibility || state === 'suspended' || state === 'interrupted' || this.needsRecovery) {
      void this.safeResume(false);
    }
  }

  private readonly handleStateChange = (): void => {
    const ctx = this.ctx;
    if (!ctx) return;
    const state = stateOf(ctx);
    if (state === 'running') {
      this.onRunning();
    } else if (state !== 'closed') {
      if (state === 'interrupted') this.needsRecovery = true;
      this.ambience.pause();
      this.armGesture();
    }
  };

  /** Coalesced resume. Never rejects; resolves whether the context ended up running. */
  private safeResume(fromGesture: boolean): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(false);
    const state = stateOf(ctx);
    if (state === 'closed') return Promise.resolve(false);
    if (state === 'running') {
      this.onRunning();
      return Promise.resolve(true);
    }
    const fresh = Date.now() - this.resumeStartedAt < RESUME_STALE_MS;
    if (this.resumePromise && (!fromGesture || (this.resumeFromGesture && fresh))) return this.resumePromise;

    let attempt: Promise<unknown>;
    try {
      // Called synchronously so it still counts as part of the user gesture on iOS.
      attempt = Promise.resolve(ctx.resume());
    } catch (error) {
      attempt = Promise.reject(error);
    }
    this.resumeFromGesture = fromGesture;
    this.resumeStartedAt = Date.now();
    const pending: Promise<boolean> = attempt
      .then(
        () => stateOf(ctx) === 'running',
        () => false,
      )
      .then((running) => {
        if (this.resumePromise === pending) {
          this.resumePromise = null;
          this.resumeFromGesture = false;
        }
        if (this.ctx !== ctx) return false;
        if (running) this.onRunning();
        else if (stateOf(ctx) !== 'closed') this.armGesture();
        return running;
      });
    this.resumePromise = pending;
    return pending;
  }

  private onRunning(): void {
    this.needsRecovery = false;
    this.disarmGesture();
    if (this.isHidden()) return;
    const restoring = this.suspendedByVisibility;
    this.suspendedByVisibility = false;
    this.applyGains(restoring ? RESTORE_FADE_SECONDS : GAIN_RAMP_SECONDS);
    this.syncAmbience();
  }

  private kickSilentBuffer(ctx: AudioContext): void {
    try {
      const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        try {
          source.disconnect();
        } catch {
          // Already gone.
        }
      };
      source.start(0);
    } catch {
      // Some engines refuse before resume; the resume below still unlocks.
    }
  }

  /** iOS 17+: route Web Audio through the playback session so the ringer/silent switch is ignored. */
  private applyPlaybackAudioSession(): void {
    try {
      if (typeof navigator === 'undefined' || !('audioSession' in navigator)) return;
      const session = (navigator as Navigator & { audioSession?: { type?: string } }).audioSession;
      if (session && session.type !== 'playback') session.type = 'playback';
    } catch {
      // Unsupported or read-only; the silent <audio> kick below is the fallback.
    }
  }

  /**
   * Plays a 1-sample silent WAV through a hidden inline <audio>. On iOS standalone PWAs this
   * moves the page onto the media playback route, which is audible even with the mute switch on.
   */
  private kickSilentMediaElement(): void {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    try {
      let media = this.silentMedia;
      if (!media) {
        media = document.createElement('audio');
        media.setAttribute('playsinline', '');
        media.setAttribute('webkit-playsinline', '');
        media.setAttribute('aria-hidden', 'true');
        (media as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
        media.preload = 'auto';
        media.src = SILENT_WAV_DATA_URI;
        media.style.display = 'none';
        this.silentMedia = media;
      }
      const result = media.play() as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') result.catch(noop);
    } catch {
      // Non-browser / test environments without media playback.
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.mode === 'unsupported' || typeof window === 'undefined') return null;
    if (this.ctx && stateOf(this.ctx) !== 'closed') return this.ctx;
    const Ctor = resolveAudioContextCtor();
    if (!Ctor) return this.markUnsupported();
    let ctx: AudioContext;
    try {
      ctx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      try {
        ctx = new Ctor();
      } catch {
        return this.markUnsupported();
      }
    }
    try {
      this.graph = this.buildGraph(ctx);
    } catch {
      try {
        void Promise.resolve(ctx.close()).catch(noop);
      } catch {
        // Ignore.
      }
      return this.markUnsupported();
    }
    if (this.ctx) {
      if (typeof this.ctx.removeEventListener === 'function') {
        this.ctx.removeEventListener('statechange', this.handleStateChange);
      }
      if (this.ctx.onstatechange === this.handleStateChange) this.ctx.onstatechange = null;
      this.ctx = null;
      this.graph = null;
    }
    this.ctx = ctx;
    this.mode = 'ready';
    if (typeof ctx.addEventListener === 'function') ctx.addEventListener('statechange', this.handleStateChange);
    else ctx.onstatechange = this.handleStateChange;
    this.installLifecycle();
    return ctx;
  }

  private markUnsupported(): null {
    this.mode = 'unsupported';
    this.disarmGesture();
    return null;
  }

  private buildGraph(ctx: AudioContext): MixerGraph {
    const targets = computeBusTargets(this.getPrefs());
    const gain = (value: number) => {
      const node = ctx.createGain();
      node.gain.value = value;
      return node;
    };
    const master = gain(targets.master);
    const duck = gain(this.duckTarget());
    const ambience = gain(targets.ambience);
    const sfx = gain(targets.sfx);
    const ui = gain(targets.ui);
    const ambienceDuck = gain(this.ambienceDuckTarget());
    ambienceDuck.connect(ambience);
    ambience.connect(duck);
    sfx.connect(duck);
    ui.connect(duck);
    duck.connect(master);
    let limiter: DynamicsCompressorNode | null = null;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = LIMITER_SETTINGS.threshold;
      limiter.knee.value = LIMITER_SETTINGS.knee;
      limiter.ratio.value = LIMITER_SETTINGS.ratio;
      limiter.attack.value = LIMITER_SETTINGS.attack;
      limiter.release.value = LIMITER_SETTINGS.release;
      master.connect(limiter);
      limiter.connect(ctx.destination);
    } else {
      master.connect(ctx.destination);
    }
    return { master, duck, ambience, sfx, ui, ambienceDuck, limiter };
  }

  // --- Mixer ---------------------------------------------------------------------------

  private applyGains(seconds = GAIN_RAMP_SECONDS): void {
    const ctx = this.ctx;
    const graph = this.graph;
    if (!ctx || !graph) return;
    const targets = computeBusTargets(this.getPrefs());
    const now = ctx.currentTime;
    const hidden = this.suspendedByVisibility || this.isHidden();
    rampParam(graph.master.gain, hidden ? 0 : targets.master, now, seconds);
    rampParam(graph.ambience.gain, targets.ambience, now);
    rampParam(graph.sfx.gain, targets.sfx, now);
    rampParam(graph.ui.gain, targets.ui, now);
    rampParam(graph.duck.gain, this.duckTarget(), now);
  }

  private duckTarget(): number {
    let level = 1;
    for (const value of this.duckLevels.values()) level = Math.min(level, value);
    return level;
  }

  /** Ducks the mix to `level` (0..1) while `token` is held; overlapping tokens use the lowest. */
  duck(token: string, level: number): void {
    this.duckLevels.set(token, clamp01(level));
    if (this.ctx && this.graph) rampParam(this.graph.duck.gain, this.duckTarget(), this.ctx.currentTime, 0.25);
  }

  releaseDuck(token: string): void {
    if (!this.duckLevels.delete(token)) return;
    if (this.ctx && this.graph) rampParam(this.graph.duck.gain, this.duckTarget(), this.ctx.currentTime, 1.2);
  }

  private ambienceDuckTarget(): number {
    let level = 1;
    for (const value of this.ambienceDuckLevels.values()) level = Math.min(level, value);
    return level;
  }

  getAmbienceDuckLevel(): number {
    return this.ambienceDuckTarget();
  }

  /** Ducks ONLY the ambience bed to `level` (0..1) while `token` is held. */
  duckAmbience(token: string, level: number): void {
    this.ambienceDuckLevels.set(token, clamp01(level));
    if (this.ctx && this.graph) {
      rampParam(this.graph.ambienceDuck.gain, this.ambienceDuckTarget(), this.ctx.currentTime, 0.25);
    }
  }

  releaseAmbienceDuck(token: string): void {
    if (!this.ambienceDuckLevels.delete(token)) return;
    if (this.ctx && this.graph) {
      rampParam(this.graph.ambienceDuck.gain, this.ambienceDuckTarget(), this.ctx.currentTime, 1.2);
    }
  }

  /** Future hook for hub ambience presets. Safe no-op when ambience is off. */
  setAmbiencePreset(preset: AmbiencePreset): void {
    this.ambience.setPreset(preset);
  }

  /** Future hook for weather ambience layers. Safe no-op when ambience is off. */
  setWeatherLayer(layer: WeatherLayer, intensity?: number): void {
    this.ambience.setWeatherLayer(layer, intensity);
  }

  private syncAmbience(): void {
    const prefs = this.getPrefs();
    if (!prefs.ambienceEnabled || prefs.muted) {
      this.ambience.stop();
      return;
    }
    const ctx = this.ctx;
    const graph = this.graph;
    const canRun =
      this.mode === 'ready' &&
      ctx !== null &&
      graph !== null &&
      stateOf(ctx) === 'running' &&
      !this.isHidden() &&
      !this.suspendedByVisibility &&
      !this.needsRecovery;
    if (canRun) {
      this.ambience.start(ctx, graph.ambienceDuck);
    } else {
      this.ambience.pause();
    }
  }

  private clearGymFanfareDuckTimer(): void {
    if (this.gymFanfareDuckTimer !== null) clearTimeout(this.gymFanfareDuckTimer);
    this.gymFanfareDuckTimer = null;
  }

  // --- Playback --------------------------------------------------------------------------

  /** Where the local listener stands, for `playSpatial` without an explicit listener. */
  setListener(position: WorldPosition | null, zoom = 1): void {
    this.listenerState = position ? { position: { ...position }, zoom } : null;
  }

  /**
   * Plays a one-shot. Returns null when audio is muted, hidden or unsupported. When the context
   * is missing or not running, unlocks synchronously (so a tap-triggered call counts as the
   * gesture) and plays once the resume settles shortly afterwards.
   */
  play(id: SoundId, options: SoundOptions = {}): PlayingSound | null {
    if (!this.ensureRunningForPlay(() => this.playNow(id, options, null))) return null;
    return this.playNow(id, options, null);
  }

  private playNow(id: SoundId, options: SoundOptions, spatial: SpatialResult | null): PlayingSound | null {
    const target = this.prepare(id, options);
    return target ? this.startVoice(id, target.bus, options, spatial) : null;
  }

  /**
   * Returns true when playback can start now. Otherwise kicks a synchronous unlock and replays
   * the sound via replay() once the context is running within the staleness window.
   */
  private ensureRunningForPlay(replay: () => void): boolean {
    if (this.mode === 'unsupported' || typeof window === 'undefined') return false;
    if (this.ctx && stateOf(this.ctx) === 'running') return true;
    const requestedAt = Date.now();
    const pending = this.unlock();
    if (this.ctx && stateOf(this.ctx) === 'running') return true;
    if (!this.ctx || this.isHidden()) return false;
    if (computeBusTargets(this.getPrefs()).master <= 0) return false;
    void pending.then((running) => {
      if (!running || Date.now() - requestedAt > DEFERRED_PLAY_MAX_MS) return;
      if (!this.ctx || stateOf(this.ctx) !== 'running' || this.isHidden()) return;
      if (computeBusTargets(this.getPrefs()).master <= 0) return;
      try {
        replay();
      } catch {
        // Never let a deferred replay surface as an error.
      }
    }, noop);
    return false;
  }

  /** Plays a one-shot at a world position, attenuated and panned from the listener. */
  playSpatial(
    id: SoundId,
    position: WorldPosition,
    listener?: WorldPosition | null,
    options: SoundOptions & { zoom?: number } = {},
  ): PlayingSound | null {
    const from = listener ?? this.listenerState?.position ?? null;
    if (!from) return this.play(id, options);
    const spatial = computeSpatialGainPan(position, from, {
      zoom: options.zoom ?? this.listenerState?.zoom ?? 1,
      spatialEnabled: this.getPrefs().spatialEnabled,
    });
    if (!spatial.audible) return null;
    if (!this.ensureRunningForPlay(() => this.playNow(id, options, spatial))) return null;
    return this.playNow(id, options, spatial);
  }

  private prepare(id: SoundId, options: SoundOptions): { bus: GainNode } | null {
    const definition = SOUND_DEFINITIONS[id];
    const ctx = this.ctx;
    const graph = this.graph;
    if (!definition || !ctx || !graph || this.mode !== 'ready') return null;
    const busName: SourceBus = options.bus ?? definition.bus;
    const targets = computeBusTargets(this.getPrefs());
    if (targets.master <= 0 || targets[busName] <= 0) return null;
    if (this.isHidden()) return null;
    const state = stateOf(ctx);
    if (state !== 'running') {
      // Drop ephemeral sounds rather than queueing a burst for when WebKit wakes up.
      if (state === 'suspended' || state === 'interrupted') void this.safeResume(false);
      return null;
    }
    return { bus: graph[busName] };
  }

  private startVoice(id: SoundId, bus: GainNode, options: SoundOptions, spatial: SpatialResult | null): PlayingSound {
    const ctx = this.ctx!;
    const definition = SOUND_DEFINITIONS[id];
    this.makeRoom();

    const chain: AudioNode[] = [];
    let destination: AudioNode = bus;
    if (spatial) {
      const level = ctx.createGain();
      level.gain.value = spatial.gain;
      level.connect(destination);
      chain.push(level);
      destination = level;
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.value = spatial.pan;
        panner.connect(destination);
        chain.push(panner);
        destination = panner;
      }
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = spatial.lowpassHz;
      lowpass.connect(destination);
      chain.push(lowpass);
      destination = lowpass;
    }

    const delay = Math.min(MAX_DELAY_SECONDS, Math.max(0, Number.isFinite(options.delay) ? options.delay! : 0));
    if (id === 'gym.workoutFanfare') {
      this.duckAmbience(GYM_FANFARE_AMBIENCE_DUCK_TOKEN, GYM_FANFARE_AMBIENCE_DUCK_LEVEL);
      this.clearGymFanfareDuckTimer();
      this.gymFanfareDuckTimer = setTimeout(() => {
        this.gymFanfareDuckTimer = null;
        this.releaseAmbienceDuck(GYM_FANFARE_AMBIENCE_DUCK_TOKEN);
      }, GYM_FANFARE_DUCK_HOLD_MS);
    }
    const voice = renderSound(ctx, destination, id, ctx.currentTime + START_LOOKAHEAD + delay, options, this.random);
    for (const node of chain) voice.adopt(node);
    if (voice.ended) {
      for (const node of chain) {
        try {
          node.disconnect();
        } catch {
          // Ignore.
        }
      }
    }

    const entry: ActiveVoice = { voice, priority: definition.priority, seq: ++this.voiceSeq };
    if (!voice.ended) {
      this.voices.push(entry);
      voice.onEnded(() => {
        this.voices = this.voices.filter((item) => item !== entry);
      });
    }
    return {
      id,
      get ended() {
        return voice.ended;
      },
      stop: (fadeSeconds = 0.05) => voice.cancel(fadeSeconds),
    };
  }

  /** Evicts the oldest lowest-priority voice(s) so a new one fits under the cap. */
  private makeRoom(): void {
    while (this.voices.length >= MAX_CONCURRENT_VOICES) {
      let victim = this.voices[0]!;
      for (const item of this.voices) {
        if (item.priority < victim.priority || (item.priority === victim.priority && item.seq < victim.seq)) {
          victim = item;
        }
      }
      this.voices = this.voices.filter((item) => item !== victim);
      victim.voice.cancel(0.02);
    }
  }

  /** Stops everything and forgets the context. Mainly for tests and hot reloads. */
  dispose(): void {
    this.reaper.stopAll(0.01);
    this.clearGymFanfareDuckTimer();
    this.ambience.dispose();
    for (const item of this.voices) item.voice.dispose();
    this.voices = [];
    this.disarmGesture();
    this.clearSuspendTimer();
    if (typeof window !== 'undefined') {
      if (this.lifecycleInstalled) {
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.handleVisibility);
        window.removeEventListener('pagehide', this.handlePageHide);
        window.removeEventListener('pageshow', this.handleWake);
        window.removeEventListener('focus', this.handleWake);
      }
      if (this.storageInstalled) window.removeEventListener('storage', this.handleStorage);
    }
    this.lifecycleInstalled = false;
    this.storageInstalled = false;
    const ctx = this.ctx;
    this.ctx = null;
    this.graph = null;
    this.prefs = null;
    this.resumePromise = null;
    this.resumeFromGesture = false;
    this.resumeStartedAt = 0;
    this.suspendedByVisibility = false;
    this.needsRecovery = false;
    this.silentMedia = null;
    this.duckLevels.clear();
    this.ambienceDuckLevels.clear();
    this.listenerState = null;
    this.mode = 'idle';
    if (ctx) {
      if (typeof ctx.removeEventListener === 'function') ctx.removeEventListener('statechange', this.handleStateChange);
      if (ctx.onstatechange === this.handleStateChange) ctx.onstatechange = null;
      try {
        void Promise.resolve(ctx.close()).catch(noop);
      } catch {
        // Ignore.
      }
    }
  }
}

/** The app-wide engine. Constructing it touches no browser API. */
export const audioEngine = new AudioEngine();
