// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckInPanel } from '@/features/life/CheckInPanel';
import { useLifeStore } from '@/features/life/lifeStore';
import { createPetDeathMachine, PET_DEATH_TIMINGS } from '@/features/pets/petDeath';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { SettingsSheet } from '@/hud/SettingsSheet';
import { useWorldStore } from '@/store/worldStore';
import {
  AudioEngine,
  audioEngine,
  AUDIO_PREFS_STORAGE_KEY,
  computeBusTargets,
  computeSpatialGainPan,
  DEFAULT_AUDIO_PREFS,
  LIMITER_SETTINGS,
  loadPrefs,
  MAX_CONCURRENT_VOICES,
  perceptualGain,
  ReaperAudioController,
  REAPER_STAGE_SOUNDS,
  sanitizePrefs,
  savePrefs,
  SOUND_IDS,
  SPATIAL_DEFAULTS,
  UNLOCK_EVENTS,
  type PlayingSound,
  type SoundId,
} from '../index';
import { renderSound, SOUND_DEFINITIONS } from '../synthSfx';
import {
  installMockAudioContext,
  MockAudioContext,
  type InstalledMockAudio,
  type MockAudioContextConfig,
} from './mockAudioContext';

const flushMicrotasks = async (turns = 4) => {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
};

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function dispatchUnlockEvent(type: (typeof UNLOCK_EVENTS)[number]): void {
  if (type === 'keydown') {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
  } else {
    window.dispatchEvent(new Event(type, { bubbles: true }));
  }
}

let unhandledRejections: unknown[] = [];
const onUnhandledRejection = (reason: unknown) => {
  unhandledRejections.push(reason);
};

let installedMock: InstalledMockAudio | null = null;
let engine: AudioEngine | null = null;

function setupAudio(factory: () => MockAudioContextConfig = () => ({}), opts?: { webkitOnly?: boolean }) {
  installedMock?.restore();
  installedMock = installMockAudioContext(factory, opts);
  engine?.dispose();
  engine = new AudioEngine({ random: () => 0.5 });
  return { mock: installedMock, engine };
}

beforeEach(() => {
  unhandledRejections = [];
  process.on('unhandledRejection', onUnhandledRejection);
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  });
  try {
    window.localStorage.clear();
  } catch {
    // Some tests override localStorage.
  }
});

afterEach(async () => {
  await flushMicrotasks(6);
  engine?.dispose();
  engine = null;
  audioEngine.dispose();
  installedMock?.restore();
  installedMock = null;
  useLifeStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
  useWorldStore.getState().resetStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.off('unhandledRejection', onUnhandledRejection);
  expect(unhandledRejections).toEqual([]);
});

// ---------------------------------------------------------------------------
// 1. Lazy AudioContext construction
// ---------------------------------------------------------------------------

describe('lazy AudioContext initialization', () => {
  it('never constructs an AudioContext on module import or before a user gesture', async () => {
    const spy = installMockAudioContext();
    try {
      vi.resetModules();
      const mod = await import('../audioEngine');
      expect(spy.instances).toHaveLength(0);
      expect(mod.audioEngine.getMode()).toBe('idle');
      expect(mod.audioEngine.getContextState()).toBe('none');

      // installUnlockListeners() before any gesture stays lazy.
      mod.audioEngine.installUnlockListeners();
      expect(spy.instances).toHaveLength(0);
      mod.audioEngine.dispose();
    } finally {
      spy.restore();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. iOS first-gesture unlock & silent buffer kick
// ---------------------------------------------------------------------------

describe('iOS first-gesture unlock', () => {
  it.each(UNLOCK_EVENTS)(
    'unlocks on first %s with a 1-sample silent buffer kick and removes listeners once running',
    async (eventType) => {
      const { mock, engine: eng } = setupAudio();
      eng.installUnlockListeners();
      expect(eng.isGestureArmed()).toBe(true);
      expect(mock.instances).toHaveLength(0);

      dispatchUnlockEvent(eventType);
      await flushMicrotasks();

      expect(mock.instances).toHaveLength(1);
      expect(mock.optionsReceived[0]).toEqual({ latencyHint: 'interactive' });

      const ctx = mock.latest();
      expect(ctx.state).toBe('running');
      expect(eng.getMode()).toBe('ready');
      expect(eng.getContextState()).toBe('running');
      expect(eng.isGestureArmed()).toBe(false);
      expect(ctx.resumeCalls).toBe(1);

      // 1-sample silent buffer connected straight to destination and started at 0.
      const silentBuffer = ctx.buffers.find((buf) => buf.numberOfChannels === 1 && buf.length === 1);
      expect(silentBuffer).toBeDefined();
      const silentSource = ctx.bufferSources.find((src) => src.buffer === silentBuffer);
      expect(silentSource).toBeDefined();
      expect(silentSource!.startTime).toBe(0);
      expect(silentSource!.connections).toContain(ctx.destination);

      // Listeners were removed: subsequent gestures do not kick or resume again.
      const bufferCountBefore = ctx.bufferSources.length;
      dispatchUnlockEvent('pointerdown');
      dispatchUnlockEvent('touchstart');
      dispatchUnlockEvent('keydown');
      await flushMicrotasks();
      expect(ctx.resumeCalls).toBe(1);
      expect(ctx.bufferSources.length).toBe(bufferCountBefore);
    },
  );

  it('supports webkitAudioContext when standard AudioContext is absent', async () => {
    const { mock, engine: eng } = setupAudio(() => ({}), { webkitOnly: true });
    const unlocked = await eng.unlock();
    expect(unlocked).toBe(true);
    expect(mock.instances).toHaveLength(1);
    expect(eng.getContextState()).toBe('running');
  });

  it('keeps listeners armed if resume() rejects and succeeds on a later gesture', async () => {
    let attempts = 0;
    const { mock, engine: eng } = setupAudio(() => ({
      resumeBehavior: (ctx) => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(new DOMException('User activation required', 'NotAllowedError'));
        }
        ctx.simulateStateChange('running');
        return Promise.resolve();
      },
    }));

    eng.installUnlockListeners();
    dispatchUnlockEvent('touchstart');
    await flushMicrotasks();

    const ctx = mock.latest();
    expect(ctx.state).toBe('suspended');
    expect(eng.isGestureArmed()).toBe(true);
    expect(ctx.resumeCalls).toBe(1);

    // Next tap retries and succeeds.
    dispatchUnlockEvent('pointerdown');
    await flushMicrotasks();
    expect(ctx.state).toBe('running');
    expect(eng.isGestureArmed()).toBe(false);
    expect(ctx.resumeCalls).toBe(2);
  });

  it('allows a user gesture to call resume() even when an earlier non-gesture wake resume is still pending', async () => {
    let call = 0;
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    // Simulate a non-gesture wake resume that never resolves on Safari without activation.
    ctx.simulateStateChange('suspended');
    ctx.setResumeBehavior((c) => {
      call += 1;
      if (call === 1) return new Promise<void>(() => {});
      c.simulateStateChange('running');
      return Promise.resolve();
    });

    setVisibility('visible');
    await flushMicrotasks();
    expect(call).toBe(1);
    expect(ctx.state).toBe('suspended');

    // A user tap arrives immediately and starts a gesture-backed resume().
    dispatchUnlockEvent('pointerdown');
    await flushMicrotasks();
    expect(call).toBe(2);
    expect(ctx.state).toBe('running');
    expect(eng.isGestureArmed()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Visibility & pagehide/pageshow suspend/resume
// ---------------------------------------------------------------------------

describe('visibilitychange and pagehide/pageshow lifecycle', () => {
  it('fades master and suspends on hidden, then resumes and restores on visible', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();
    const masterGain = ctx.gains[0]!;
    const expectedMaster = computeBusTargets(eng.getPrefs()).master;

    setVisibility('hidden');
    expect(masterGain.gain.lastTarget()).toBe(0);
    // Suspends after the 20ms fade window.
    await vi.advanceTimersByTimeAsync(40);
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe('suspended');

    setVisibility('visible');
    await flushMicrotasks();
    expect(ctx.resumeCalls).toBe(2);
    expect(ctx.state).toBe('running');
    expect(masterGain.gain.lastTarget()).toBeCloseTo(expectedMaster, 6);
  });

  it('suspends immediately on pagehide and resumes on pageshow', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();
    const masterGain = ctx.gains[0]!;
    const expectedMaster = computeBusTargets(eng.getPrefs()).master;

    window.dispatchEvent(new Event('pagehide'));
    await flushMicrotasks();
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe('suspended');
    expect(masterGain.gain.lastTarget()).toBe(0);

    // Changing prefs while hidden keeps master faded to 0 until pageshow.
    eng.setPrefs({ sfx: 0.5 });
    expect(masterGain.gain.lastTarget()).toBe(0);

    window.dispatchEvent(new Event('pageshow'));
    await flushMicrotasks();
    expect(ctx.state).toBe('running');
    expect(masterGain.gain.lastTarget()).toBeCloseTo(expectedMaster, 6);
  });

  it('re-arms gesture listeners if resume() rejects on wake and recovers on next gesture', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(40);
    expect(ctx.state).toBe('suspended');

    // Safari rejects resume() during visibilitychange because it is not a user gesture.
    ctx.setResumeBehavior(() => Promise.reject(new DOMException('NotAllowed', 'NotAllowedError')));
    setVisibility('visible');
    await flushMicrotasks();

    expect(ctx.state).toBe('suspended');
    expect(eng.isGestureArmed()).toBe(true);

    // Next tap succeeds.
    ctx.setResumeBehavior((c) => {
      c.simulateStateChange('running');
    });
    dispatchUnlockEvent('pointerdown');
    await flushMicrotasks();

    expect(ctx.state).toBe('running');
    expect(eng.isGestureArmed()).toBe(false);
    expect(eng.play('ui.inspectorTap')).not.toBeNull();
  });

  it('produces zero unhandled rejections when suspend() or resume() rejects', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    ctx.setSuspendBehavior(() => Promise.reject(new Error('suspend blocked')));
    ctx.setResumeBehavior(() => Promise.reject(new Error('resume blocked')));

    window.dispatchEvent(new Event('pagehide'));
    await flushMicrotasks();

    ctx.simulateStateChange('suspended');
    window.dispatchEvent(new Event('pageshow'));
    await flushMicrotasks();

    expect(await eng.unlock()).toBe(false);
    expect(eng.isGestureArmed()).toBe(true);
    expect(unhandledRejections).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 4. Safari 'interrupted' state recovery
// ---------------------------------------------------------------------------

describe("Safari 'interrupted' recovery", () => {
  it('marks recovery, drops plays without throwing, and recovers on visible, focus, or gesture', async () => {
    const recoveryTriggers: Array<{ name: string; trigger: () => void }> = [
      { name: 'visibilitychange(visible)', trigger: () => setVisibility('visible') },
      { name: 'window focus', trigger: () => window.dispatchEvent(new Event('focus')) },
      { name: 'pointerdown gesture', trigger: () => dispatchUnlockEvent('pointerdown') },
    ];

    for (const { trigger } of recoveryTriggers) {
      const { mock, engine: eng } = setupAudio();
      await eng.unlock();
      const ctx = mock.latest();

      // Interruption starts: resume fails while interrupted (e.g., Siri or phone call active).
      ctx.setResumeBehavior(() => Promise.reject(new DOMException('Interrupted', 'InvalidStateError')));
      ctx.simulateStateChange('interrupted');

      expect(eng.isRecoveryPending()).toBe(true);
      expect(eng.isGestureArmed()).toBe(true);

      // play() now attempts a gesture-style unlock (silent 1-sample kick allowed); no voice may start.
      const voicesBefore = ctx.oscillators.length;
      expect(() => eng.play('ui.inspectorTap')).not.toThrow();
      expect(eng.play('ui.chatSend')).toBeNull();
      await flushMicrotasks();
      expect(ctx.oscillators.length).toBe(voicesBefore);
      expect(eng.activeVoiceCount).toBe(0);
      await flushMicrotasks();
      expect(eng.isRecoveryPending()).toBe(true);

      // Interruption ends: trigger recovers the context.
      ctx.setResumeBehavior((c) => {
        c.simulateStateChange('running');
      });
      trigger();
      await flushMicrotasks();

      expect(ctx.state).toBe('running');
      expect(eng.isRecoveryPending()).toBe(false);
      expect(eng.isGestureArmed()).toBe(false);
      expect(eng.play('ui.inspectorTap')).not.toBeNull();

      eng.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Missing / broken AudioContext degrades to silent no-op
// ---------------------------------------------------------------------------

describe('missing AudioContext graceful degradation', () => {
  it('degrades to silent no-op when AudioContext and webkitAudioContext are missing', async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const prevAudio = scope.AudioContext;
    const prevWebkit = scope.webkitAudioContext;
    scope.AudioContext = undefined;
    scope.webkitAudioContext = undefined;

    const eng = new AudioEngine();
    try {
      eng.installUnlockListeners();
      dispatchUnlockEvent('pointerdown');
      await flushMicrotasks();

      expect(eng.getMode()).toBe('unsupported');
      expect(eng.isGestureArmed()).toBe(false);
      expect(await eng.unlock()).toBe(false);
      expect(eng.play('ui.inspectorTap')).toBeNull();
      expect(eng.playSpatial('ui.chatReceive', { x: 1, y: 1 }, { x: 0, y: 0 })).toBeNull();
      expect(() => eng.reaper.sync({ p1: 'lightning' })).not.toThrow();
      expect(() => eng.reaper.sync({})).not.toThrow();
      expect(() => eng.setPrefs({ muted: true })).not.toThrow();
    } finally {
      eng.dispose();
      scope.AudioContext = prevAudio;
      scope.webkitAudioContext = prevWebkit;
    }
  });

  it('degrades to unsupported when the AudioContext constructor throws', async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const prevAudio = scope.AudioContext;
    const prevWebkit = scope.webkitAudioContext;
    scope.AudioContext = class {
      constructor() {
        throw new DOMException('Hardware unavailable', 'NotSupportedError');
      }
    };
    scope.webkitAudioContext = undefined;

    const eng = new AudioEngine();
    try {
      expect(await eng.unlock()).toBe(false);
      expect(eng.getMode()).toBe('unsupported');
      expect(eng.play('gym.restFinishBell')).toBeNull();
    } finally {
      eng.dispose();
      scope.AudioContext = prevAudio;
      scope.webkitAudioContext = prevWebkit;
    }
  });
});

// ---------------------------------------------------------------------------
// 6. 4-bus mixer, limiter, perceptual gain math, mute, clamping, ducking, cap
// ---------------------------------------------------------------------------

describe('4-bus mixer, limiter, gain math and voice management', () => {
  it('computes v^1.8 perceptual gain with exact 0 at/below 0.001 and clamps -1/2/NaN/Infinity', () => {
    expect(perceptualGain(0)).toBe(0);
    expect(perceptualGain(0.0005)).toBe(0);
    expect(perceptualGain(0.001)).toBe(0);
    expect(perceptualGain(0.25)).toBeCloseTo(0.25 ** 1.8, 10);
    expect(perceptualGain(0.5)).toBeCloseTo(0.5 ** 1.8, 10);
    expect(perceptualGain(1)).toBe(1);

    // Out-of-range and non-finite inputs clamp cleanly into [0, 1].
    expect(perceptualGain(-1)).toBe(0);
    expect(perceptualGain(2)).toBe(1);
    expect(perceptualGain(Number.NaN)).toBe(0);
    expect(perceptualGain(Number.POSITIVE_INFINITY)).toBe(1);
    expect(perceptualGain(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('builds 4-bus graph with soft limiter, handles mute without losing slider values, and clamps bad setPrefs', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    // Graph nodes created in buildGraph order: master, duck, ambience, sfx, ui + limiter.
    const [master, duck, ambience, sfx, ui] = ctx.gains;
    const limiter = ctx.compressors[0]!;
    expect(limiter).toBeDefined();
    expect(limiter.threshold.value).toBe(LIMITER_SETTINGS.threshold);
    expect(limiter.knee.value).toBe(LIMITER_SETTINGS.knee);
    expect(limiter.ratio.value).toBe(LIMITER_SETTINGS.ratio);
    expect(limiter.attack.value).toBe(LIMITER_SETTINGS.attack);
    expect(limiter.release.value).toBe(LIMITER_SETTINGS.release);
    expect(ambience!.connections).toContain(duck);
    expect(sfx!.connections).toContain(duck);
    expect(ui!.connections).toContain(duck);
    expect(duck!.connections).toContain(master);
    expect(master!.connections).toContain(limiter);
    expect(limiter.connections).toContain(ctx.destination);

    // Set distinct bus volumes and verify perceptual targets.
    eng.setPrefs({ master: 0.5, ambience: 0.25, sfx: 1, ui: 0.001 });
    expect(master!.gain.lastTarget()).toBeCloseTo(0.5 ** 1.8, 8);
    expect(ambience!.gain.lastTarget()).toBeCloseTo(0.25 ** 1.8, 8);
    expect(sfx!.gain.lastTarget()).toBeCloseTo(1, 8);
    expect(ui!.gain.lastTarget()).toBe(0);

    // Mute sets master gain to 0 while keeping slider values intact in prefs.
    eng.setPrefs({ muted: true });
    expect(master!.gain.lastTarget()).toBe(0);
    expect(eng.getPrefs()).toMatchObject({ muted: true, master: 0.5, ambience: 0.25, sfx: 1, ui: 0.001 });
    expect(eng.play('reward.coinCascade')).toBeNull();

    // Unmute restores previous master gain.
    eng.setPrefs({ muted: false });
    expect(master!.gain.lastTarget()).toBeCloseTo(0.5 ** 1.8, 8);

    // Clamping / sanitizing -1, 2, NaN, Infinity on setPrefs.
    eng.setPrefs({ master: 0.4, sfx: 0.6 });
    const clamped = eng.setPrefs({
      master: -1,
      sfx: 2,
      ui: Number.NaN,
      ambience: Number.POSITIVE_INFINITY,
    });
    expect(clamped.master).toBe(0);
    expect(clamped.sfx).toBe(1);
    expect(clamped.ui).toBe(0.001);
    expect(clamped.ambience).toBe(0.25);
    expect(Number.isFinite(master!.gain.lastTarget())).toBe(true);
    expect(Number.isFinite(ui!.gain.lastTarget())).toBe(true);
    expect(Number.isFinite(ambience!.gain.lastTarget())).toBe(true);

    // Overlapping duck tokens use the lowest level and restore cleanly on release.
    eng.duck('gym', 0.35);
    expect(duck!.gain.lastTarget()).toBeCloseTo(0.35, 6);
    eng.duck('reaper', 0.25);
    expect(duck!.gain.lastTarget()).toBeCloseTo(0.25, 6);
    eng.releaseDuck('reaper');
    expect(duck!.gain.lastTarget()).toBeCloseTo(0.35, 6);
    eng.releaseDuck('gym');
    expect(duck!.gain.lastTarget()).toBeCloseTo(1, 6);
  });

  it('caps concurrent voices at MAX_CONCURRENT_VOICES by evicting oldest low-priority voices', async () => {
    const { engine: eng } = setupAudio();
    await eng.unlock();

    const handles: PlayingSound[] = [];
    for (let i = 0; i < MAX_CONCURRENT_VOICES + 5; i += 1) {
      const playing = eng.play('ui.inspectorTap');
      expect(playing).not.toBeNull();
      handles.push(playing!);
    }
    expect(eng.activeVoiceCount).toBe(MAX_CONCURRENT_VOICES);
  });

  it('falls back to mono spatial chain when createStereoPanner is unavailable', async () => {
    const { mock, engine: eng } = setupAudio(() => ({ omitStereoPanner: true }));
    await eng.unlock();
    const ctx = mock.latest();

    const playing = eng.playSpatial('ui.chatReceive', { x: 6, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    expect(playing).not.toBeNull();
    expect(ctx.panners).toHaveLength(0);
    // Out-of-range spatial sound is culled before allocating any nodes.
    const nodesBefore = ctx.allSources().length;
    expect(eng.playSpatial('ui.chatReceive', { x: 40, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBeNull();
    expect(ctx.allSources().length).toBe(nodesBefore);
  });
});

// ---------------------------------------------------------------------------
// 7. Spatial attenuation & isometric stereo panning
// ---------------------------------------------------------------------------

describe('computeSpatialGainPan', () => {
  const origin = { x: 0, y: 0, z: 0 };

  it('keeps full gain within 2.5 tiles and culls at/beyond 26 tiles', () => {
    for (const d of [0, 1.2, SPATIAL_DEFAULTS.refDistance]) {
      const res = computeSpatialGainPan({ x: d, y: 0, z: 0 }, origin);
      expect(res.gain).toBe(1);
      expect(res.audible).toBe(true);
    }

    for (const d of [SPATIAL_DEFAULTS.maxDistance, 30, 100]) {
      const res = computeSpatialGainPan({ x: d, y: 0, z: 0 }, origin);
      expect(res.gain).toBe(0);
      expect(res.audible).toBe(false);
    }
  });

  it('decays monotonically with distance between refDistance and maxDistance', () => {
    const distances = [2.5, 4, 6, 10, 14, 18, 22, 25.5, 26];
    const gains = distances.map((x) => computeSpatialGainPan({ x, y: 0, z: 0 }, origin).gain);
    for (let i = 1; i < gains.length; i += 1) {
      expect(gains[i]!).toBeLessThan(gains[i - 1]!);
    }
    expect(gains[0]).toBe(1);
    expect(gains.at(-1)).toBe(0);
  });

  it('pans symmetrically along the isometric screen X axis, clamps to +-0.82, and centers (+6,+6)', () => {
    const rightMid = computeSpatialGainPan({ x: 3, y: -3, z: 0 }, origin);
    const leftMid = computeSpatialGainPan({ x: -3, y: 3, z: 0 }, origin);
    expect(rightMid.pan).toBeCloseTo(0.5, 6);
    expect(leftMid.pan).toBeCloseTo(-0.5, 6);
    expect(rightMid.pan).toBeCloseTo(-leftMid.pan, 10);

    const rightFar = computeSpatialGainPan({ x: 6, y: -6, z: 0 }, origin);
    const leftFar = computeSpatialGainPan({ x: -6, y: 6, z: 0 }, origin);
    expect(rightFar.pan).toBeCloseTo(SPATIAL_DEFAULTS.maxPan, 6);
    expect(leftFar.pan).toBeCloseTo(-SPATIAL_DEFAULTS.maxPan, 6);

    // Purely south on isometric screen (+6, +6) has dx - dy = 0 -> centered pan.
    const south = computeSpatialGainPan({ x: 6, y: 6, z: 0 }, origin);
    expect(south.pan).toBe(0);

    // Disabling spatial keeps distance attenuation while centering pan.
    const mono = computeSpatialGainPan({ x: 6, y: -6, z: 0 }, origin, { spatialEnabled: false });
    expect(mono.pan).toBe(0);
    expect(mono.gain).toBeCloseTo(rightFar.gain, 10);
  });

  it('applies 0.68 muffle and lower lowpass cutoff when crossing floors (|dz| >= 2)', () => {
    // Compare same 3D distance on the same floor vs across floors (|dz| = 4.899, mezzanine).
    const crossFloor = computeSpatialGainPan({ x: 0, y: 0, z: 4.899 }, origin);
    const sameFloorSameDist = computeSpatialGainPan({ x: crossFloor.distance, y: 0, z: 0 }, origin);

    expect(crossFloor.gain).toBeCloseTo(sameFloorSameDist.gain * SPATIAL_DEFAULTS.verticalMuffleGain, 6);
    expect(crossFloor.lowpassHz).toBeLessThan(sameFloorSameDist.lowpassHz);
    expect(crossFloor.lowpassHz).toBeCloseTo(sameFloorSameDist.lowpassHz * 0.65, 6);

    // Boundary check: |dz| = 2.0 applies muffle; |dz| = 1.9 does not.
    const atBoundary = computeSpatialGainPan({ x: 0, y: 0, z: 2 }, origin);
    const belowBoundary = computeSpatialGainPan({ x: 0, y: 0, z: 1.9 }, origin);
    expect(atBoundary.gain).toBeCloseTo(0.68, 6);
    expect(belowBoundary.gain).toBe(1);
    expect(atBoundary.lowpassHz).toBeLessThan(belowBoundary.lowpassHz);
  });
});

// ---------------------------------------------------------------------------
// 8. Preference persistence & storage error tolerance
// ---------------------------------------------------------------------------

describe('preference persistence', () => {
  it('round-trips AudioPrefs through localStorage', () => {
    const custom = sanitizePrefs({
      muted: true,
      master: 0.65,
      ambience: 0.3,
      sfx: 0.9,
      ui: 0.55,
      ambienceEnabled: true,
      spatialEnabled: false,
      updatedAt: 1700000000000,
    });
    expect(savePrefs(custom)).toBe(true);
    expect(loadPrefs()).toEqual(custom);
  });

  it('recovers safely from corrupt JSON and partially invalid stored fields', () => {
    window.localStorage.setItem(AUDIO_PREFS_STORAGE_KEY, '{not-json');
    expect(loadPrefs()).toEqual(DEFAULT_AUDIO_PREFS);

    window.localStorage.setItem(AUDIO_PREFS_STORAGE_KEY, 'null');
    expect(loadPrefs()).toEqual(DEFAULT_AUDIO_PREFS);

    window.localStorage.setItem(
      AUDIO_PREFS_STORAGE_KEY,
      JSON.stringify({ master: 'loud', sfx: 0.4, ui: -2, ambience: 5, muted: 'nope', spatialEnabled: false }),
    );
    expect(loadPrefs()).toMatchObject({
      version: 1,
      muted: DEFAULT_AUDIO_PREFS.muted,
      master: DEFAULT_AUDIO_PREFS.master,
      sfx: 0.4,
      ui: 0,
      ambience: 1,
      spatialEnabled: false,
    });
  });

  it('tolerates localStorage throwing on read/write without throwing or losing in-memory updates', () => {
    const throwingStorage: Storage = {
      length: 0,
      clear: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      getItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      key: () => null,
      removeItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };
    const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => throwingStorage });
    try {
      expect(loadPrefs()).toEqual(DEFAULT_AUDIO_PREFS);
      expect(savePrefs({ ...DEFAULT_AUDIO_PREFS, muted: true })).toBe(false);

      const eng = new AudioEngine();
      try {
        expect(eng.getPrefs()).toEqual(DEFAULT_AUDIO_PREFS);
        const updated = eng.setPrefs({ muted: true, sfx: 0.35 });
        expect(updated.muted).toBe(true);
        expect(updated.sfx).toBe(0.35);
      } finally {
        eng.dispose();
      }
    } finally {
      if (descriptor) Object.defineProperty(window, 'localStorage', descriptor);
    }
  });

  it('syncs preferences across tabs via storage events', () => {
    const { engine: eng } = setupAudio();
    const listener = vi.fn();
    const unsubscribe = eng.subscribe(listener);

    expect(eng.getPrefs().muted).toBe(false);
    savePrefs({ ...DEFAULT_AUDIO_PREFS, muted: true, master: 0.4 });
    window.dispatchEvent(new StorageEvent('storage', { key: AUDIO_PREFS_STORAGE_KEY }));

    expect(eng.getPrefs().muted).toBe(true);
    expect(eng.getPrefs().master).toBe(0.4);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});

// ---------------------------------------------------------------------------
// 9. Procedural synth scheduling validity for every SoundId
// ---------------------------------------------------------------------------

describe('procedural synth scheduling validity', () => {
  const cases: Array<{ id: SoundId; label: string; options?: Parameters<typeof renderSound>[4] }> = [
    ...SOUND_IDS.map((id) => ({ id, label: id })),
    { id: 'reward.coinCascade', label: 'reward.coinCascade (150 coins)', options: { coins: 150 } },
    { id: 'reward.coinCascade', label: 'reward.coinCascade (NaN coins)', options: { coins: Number.NaN } },
    { id: 'gym.restTick', label: 'gym.restTick (secondsLeft=1 accent)', options: { secondsLeft: 1 } },
    { id: 'gym.restTick', label: 'gym.restTick (secondsLeft=3)', options: { secondsLeft: 3 } },
  ];

  it.each(cases)('schedules valid finite positive frequencies, stop > start, and zero NaNs for $label', ({ id, options }) => {
    const ctx = new MockAudioContext({ initialState: 'running' });
    ctx.currentTime = 1.25;
    const voice = renderSound(
      ctx as unknown as BaseAudioContext,
      ctx.destination as unknown as AudioNode,
      id,
      ctx.currentTime + 0.005,
      options,
      () => 0.5,
    );

    const sources = ctx.allSources();
    expect(sources.length).toBeGreaterThan(0);

    for (const source of sources) {
      expect(source.startTime).not.toBeNull();
      expect(source.stopTime).not.toBeNull();
      expect(Number.isFinite(source.startTime)).toBe(true);
      expect(Number.isFinite(source.stopTime)).toBe(true);
      expect(source.startTime!).toBeGreaterThanOrEqual(0);
      expect(source.stopTime!).toBeGreaterThan(source.startTime!);
    }

    for (const osc of ctx.oscillators) {
      expect(Number.isFinite(osc.frequency.value)).toBe(true);
      expect(osc.frequency.value).toBeGreaterThan(0);
      for (const event of osc.frequency.events) {
        expect(Number.isFinite(event.time)).toBe(true);
        if (event.type !== 'cancelScheduledValues') {
          expect(Number.isFinite(event.value)).toBe(true);
          expect(event.value).toBeGreaterThan(0);
        }
      }
    }

    for (const filter of ctx.filters) {
      expect(Number.isFinite(filter.frequency.value)).toBe(true);
      expect(filter.frequency.value).toBeGreaterThan(0);
      expect(Number.isFinite(filter.Q.value)).toBe(true);
      expect(filter.Q.value).toBeGreaterThan(0);
      for (const event of filter.frequency.events) {
        expect(Number.isFinite(event.time)).toBe(true);
        if (event.type !== 'cancelScheduledValues') {
          expect(Number.isFinite(event.value)).toBe(true);
          expect(event.value).toBeGreaterThan(0);
        }
      }
    }

    for (const { param } of ctx.allParams()) {
      expect(Number.isFinite(param.value)).toBe(true);
      for (const event of param.events) {
        expect(Number.isFinite(event.time)).toBe(true);
        if (event.type !== 'cancelScheduledValues') {
          expect(Number.isFinite(event.value)).toBe(true);
        }
        if (event.type === 'exponentialRampToValueAtTime') {
          expect(event.value).toBeGreaterThan(0);
        }
      }
    }

    // Cancelling and disposing cleans up every created node.
    voice.dispose();
    expect(voice.ended).toBe(true);
    for (const node of [...ctx.gains, ...ctx.oscillators, ...ctx.bufferSources, ...ctx.filters]) {
      expect(node.disconnected).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 10. 3-stage Reaper audio choreography & cancellation
// ---------------------------------------------------------------------------

describe('ReaperAudioController choreography', () => {
  it('transitions lightning -> reaper -> portal_descent -> gone with handover stops and cleanup', () => {
    const played: SoundId[] = [];
    const stopped: Array<{ id: SoundId; fade?: number }> = [];
    const controller = new ReaperAudioController({
      play(id) {
        played.push(id);
        let ended = false;
        return {
          id,
          get ended() {
            return ended;
          },
          stop(fade) {
            ended = true;
            stopped.push({ id, fade });
          },
        };
      },
    });

    const completed: string[] = [];
    const machine = createPetDeathMachine((id) => completed.push(id));

    // Stage 1: lightning
    machine.start('pet-1');
    controller.sync(machine.getSnapshot());
    expect(played).toEqual([REAPER_STAGE_SOUNDS.lightning]);
    expect(controller.getStage('pet-1')).toBe('lightning');
    expect(controller.activeCount).toBe(1);

    // Stage 2: reaper (hands over from lightning)
    machine.step(PET_DEATH_TIMINGS.lightningEndMs);
    controller.sync(machine.getSnapshot());
    expect(played).toEqual([REAPER_STAGE_SOUNDS.lightning, REAPER_STAGE_SOUNDS.reaper]);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.id).toBe(REAPER_STAGE_SOUNDS.lightning);
    expect(controller.getStage('pet-1')).toBe('reaper');

    // Stage 3: portal_descent (hands over from reaper)
    machine.step(PET_DEATH_TIMINGS.reaperEndMs - PET_DEATH_TIMINGS.lightningEndMs);
    controller.sync(machine.getSnapshot());
    expect(played).toEqual([
      REAPER_STAGE_SOUNDS.lightning,
      REAPER_STAGE_SOUNDS.reaper,
      REAPER_STAGE_SOUNDS.portal_descent,
    ]);
    expect(stopped).toHaveLength(2);
    expect(stopped[1]!.id).toBe(REAPER_STAGE_SOUNDS.reaper);
    expect(controller.getStage('pet-1')).toBe('portal_descent');

    // Stage 4: gone (removed from snapshot -> stops portal_descent and clears state)
    machine.step(PET_DEATH_TIMINGS.totalDurationMs - PET_DEATH_TIMINGS.reaperEndMs);
    controller.sync(machine.getSnapshot());
    expect(completed).toEqual(['pet-1']);
    expect(stopped).toHaveLength(3);
    expect(stopped[2]!.id).toBe(REAPER_STAGE_SOUNDS.portal_descent);
    expect(controller.getStage('pet-1')).toBe('alive');
    expect(controller.activeCount).toBe(0);
  });

  it('cleans up voices on mid-sequence cancellation, explicit gone, or pet removal, and allows re-trigger', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    eng.reaper.sync({ 'pet-a': 'lightning', 'pet-b': 'reaper' });
    expect(eng.reaper.activeCount).toBe(2);
    expect(eng.activeVoiceCount).toBe(2);

    // Mid-sequence cancel of pet-a via stop(), and explicit gone for pet-b.
    eng.reaper.stop('pet-a');
    eng.reaper.sync({ 'pet-b': 'gone' });
    expect(eng.reaper.activeCount).toBe(0);

    // Fallback cleanup timer disconnects all reaper voice nodes even without audio clock firing onended.
    await vi.advanceTimersByTimeAsync(500);
    expect(eng.activeVoiceCount).toBe(0);
    for (const osc of ctx.oscillators) expect(osc.disconnected).toBe(true);

    // Re-triggering lightning for pet-a works cleanly after cancel.
    eng.reaper.sync({ 'pet-a': 'lightning' });
    expect(eng.reaper.activeCount).toBe(1);
    expect(eng.reaper.getStage('pet-a')).toBe('lightning');
    eng.reaper.stopAll();
    expect(eng.reaper.activeCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 11. Settings Sound section & Check-In coin cascade integration
// ---------------------------------------------------------------------------

describe('Settings Sound section and Check-In reward hook', () => {
  it('renders Sound toggle and 4 volume sliders in SettingsSheet and updates audioEngine', async () => {
    installedMock = installMockAudioContext();
    const view = await mount(createElement(SettingsSheet, { onClose: () => {} }));
    try {
      const soundSwitch = document.querySelector<HTMLButtonElement>('[role="switch"]');
      expect(soundSwitch).not.toBeNull();
      expect(soundSwitch!.getAttribute('aria-checked')).toBe('true');

      const masterSlider = byLabel('Master volume') as HTMLInputElement | null;
      const sfxSlider = byLabel('Sound effects volume') as HTMLInputElement | null;
      const uiSlider = byLabel('Interface volume') as HTMLInputElement | null;
      const ambienceSlider = byLabel('Ambience volume') as HTMLInputElement | null;
      expect(masterSlider).not.toBeNull();
      expect(sfxSlider).not.toBeNull();
      expect(uiSlider).not.toBeNull();
      expect(ambienceSlider).not.toBeNull();

      // Mute keeps stored slider values and disables the range inputs.
      await click(soundSwitch);
      expect(audioEngine.getPrefs().muted).toBe(true);
      expect(audioEngine.getPrefs().master).toBe(DEFAULT_AUDIO_PREFS.master);
      expect(masterSlider!.disabled).toBe(true);

      // Unmute re-enables sliders.
      await click(soundSwitch);
      expect(audioEngine.getPrefs().muted).toBe(false);
      expect(masterSlider!.disabled).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('plays coinCascade only when coins are awarded on CheckInPanel, never on same-day edits', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play');
    const view = await mount(createElement(CheckInPanel));
    try {
      // First check-in today awards +25 coins -> plays reward.coinCascade once.
      await click(button('Check in'));
      expect(playSpy).toHaveBeenCalledWith('reward.coinCascade', { coins: 25 });
      expect(playSpy.mock.calls.filter(([id]) => id === 'reward.coinCascade')).toHaveLength(1);

      // Same-day edit must NOT replay reward.coinCascade.
      playSpy.mockClear();
      await click(button('Radiant'));
      await click(button('Update check-in'));
      expect(playSpy).not.toHaveBeenCalledWith('reward.coinCascade', expect.anything());
    } finally {
      await view.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// 12. LIT-92: iOS standalone PWA unlock reliability
// ---------------------------------------------------------------------------

describe('LIT-92 iOS standalone PWA audio unlock', () => {
  const nav = navigator as Navigator & { audioSession?: { type: string } };

  afterEach(() => {
    try {
      delete nav.audioSession;
    } catch {
      // Ignore.
    }
  });

  it.each(['touchend', 'click'] as const)(
    'unlocks the AudioContext synchronously on %s',
    (eventType) => {
      const { mock, engine: eng } = setupAudio();
      eng.installUnlockListeners();
      expect(UNLOCK_EVENTS).toContain(eventType);

      window.dispatchEvent(new Event(eventType, { bubbles: true }));

      // No await: the context must be created and resume() called inside the gesture callback.
      expect(mock.instances).toHaveLength(1);
      const ctx = mock.latest();
      expect(ctx.resumeCalls).toBe(1);
      expect(ctx.state).toBe('running');
      const silentBuffer = ctx.buffers.find((buf) => buf.length === 1);
      expect(ctx.bufferSources.some((src) => src.buffer === silentBuffer && src.startTime === 0)).toBe(true);
    },
  );

  it("sets navigator.audioSession.type to 'playback' when supported", async () => {
    const session = { type: 'ambient' };
    Object.defineProperty(nav, 'audioSession', { configurable: true, writable: true, value: session });
    const { engine: eng } = setupAudio();
    eng.installUnlockListeners();
    window.dispatchEvent(new Event('touchend', { bubbles: true }));
    await flushMicrotasks();
    expect(session.type).toBe('playback');
  });

  it('plays a hidden inline silent <audio> element on the first gesture without errors', async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    const { engine: eng } = setupAudio();
    eng.installUnlockListeners();
    window.dispatchEvent(new Event('touchend', { bubbles: true }));
    await flushMicrotasks();
    expect(playSpy).toHaveBeenCalled();
    const media = playSpy.mock.instances[0] as HTMLAudioElement;
    expect(media.getAttribute('playsinline')).not.toBeNull();
    expect(media.src.startsWith('data:audio/wav;base64,')).toBe(true);
  });

  it('does not throw when media playback is unavailable', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => {
      throw new Error('Not implemented');
    });
    const { engine: eng } = setupAudio();
    await expect(eng.unlock()).resolves.toBe(true);
  });

  it('calls resume() and plays once resolved when play() is called while suspended', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();
    ctx.simulateStateChange('suspended');

    let release: (() => void) | null = null;
    ctx.setResumeBehavior(
      (c) =>
        new Promise<void>((resolve) => {
          release = () => {
            c.simulateStateChange('running');
            resolve();
          };
        }),
    );
    const resumeBefore = ctx.resumeCalls;
    const oscBefore = ctx.oscillators.length;

    expect(eng.play('reward.coinCascade', { coins: 8 })).toBeNull();
    expect(ctx.resumeCalls).toBe(resumeBefore + 1);
    expect(ctx.oscillators.length).toBe(oscBefore);

    release!();
    await flushMicrotasks();
    expect(ctx.state).toBe('running');
    expect(ctx.oscillators.length).toBeGreaterThan(oscBefore);
    expect(eng.activeVoiceCount).toBeGreaterThan(0);
  });

  it('creates and unlocks the context when play() is called from a tap before any gesture unlock', async () => {
    const { mock, engine: eng } = setupAudio();
    eng.installUnlockListeners();
    expect(mock.instances).toHaveLength(0);
    expect(eng.play('ui.chatSend')).not.toBeNull();
    expect(mock.instances).toHaveLength(1);
    expect(mock.latest().state).toBe('running');
  });

  it('drops a deferred play() whose resume settles after the staleness window', async () => {
    vi.useFakeTimers();
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();
    ctx.simulateStateChange('suspended');
    let release: (() => void) | null = null;
    ctx.setResumeBehavior(
      (c) =>
        new Promise<void>((resolve) => {
          release = () => {
            c.simulateStateChange('running');
            resolve();
          };
        }),
    );
    const oscBefore = ctx.oscillators.length;
    eng.play('ui.inspectorTap');
    await vi.advanceTimersByTimeAsync(800);
    release!();
    await flushMicrotasks();
    expect(ctx.oscillators.length).toBe(oscBefore);
  });

  it.each(['touchend', 'click'] as const)(
    "re-attaches gesture unlock listeners after 'interrupted' and recovers on the next %s",
    async (eventType) => {
      const { mock, engine: eng } = setupAudio();
      await eng.unlock();
      const ctx = mock.latest();
      expect(eng.isGestureArmed()).toBe(false);

      ctx.setResumeBehavior(() => Promise.reject(new DOMException('Interrupted', 'InvalidStateError')));
      ctx.simulateStateChange('interrupted');
      expect(eng.isGestureArmed()).toBe(true);

      // Coming back to the foreground cannot resume without a gesture; listeners stay armed.
      window.dispatchEvent(new Event('pageshow'));
      await flushMicrotasks();
      expect(eng.isGestureArmed()).toBe(true);

      ctx.setResumeBehavior((c) => {
        c.simulateStateChange('running');
      });
      window.dispatchEvent(new Event(eventType, { bubbles: true }));
      expect(ctx.state).toBe('running');
      await flushMicrotasks();
      expect(eng.isRecoveryPending()).toBe(false);
      expect(eng.isGestureArmed()).toBe(false);
      expect(eng.play('ui.inspectorTap')).not.toBeNull();
    },
  );

  it('renders a "Test sound" button in the Settings Sound section that unlocks and plays a chime', async () => {
    installedMock = installMockAudioContext();
    const unlockSpy = vi.spyOn(audioEngine, 'unlock');
    const playSpy = vi.spyOn(audioEngine, 'play');
    const view = await mount(createElement(SettingsSheet, { onClose: () => {} }));
    try {
      const testButton = button('Test sound');
      expect(testButton).not.toBeNull();
      playSpy.mockClear();
      await click(testButton);
      expect(unlockSpy).toHaveBeenCalled();
      expect(playSpy).toHaveBeenCalledWith('reward.coinCascade', { coins: 8 });
    } finally {
      await view.unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// 13. LIT-99: Procedural metallic coin cling (reward.coinCling)
// ---------------------------------------------------------------------------

describe('LIT-99 reward.coinCling registration, recipe, and mixer routing', () => {
  it('registers reward.coinCling on the SFX bus with priority 1', () => {
    expect(SOUND_IDS).toContain('reward.coinCling');
    expect(SOUND_DEFINITIONS['reward.coinCling']).toMatchObject({
      bus: 'sfx',
      priority: 1,
    });
  });

  it('builds 3 simultaneous sine partials + 1 high-passed white-noise strike through a 6.2kHz low-pass (~240ms)', () => {
    const ctx = new MockAudioContext({ initialState: 'running' });
    ctx.currentTime = 1.25;
    const startAt = ctx.currentTime + 0.005;

    const voice = renderSound(
      ctx as unknown as BaseAudioContext,
      ctx.destination as unknown as AudioNode,
      'reward.coinCling',
      startAt,
      {},
      () => 0.5,
    );

    // 3 sine partials and 1 noise strike.
    expect(ctx.oscillators).toHaveLength(3);
    expect(ctx.bufferSources).toHaveLength(1);
    for (const osc of ctx.oscillators) {
      expect(osc.type).toBe('sine');
    }

    const freqs = ctx.oscillators.map((osc) => osc.frequency.value).sort((a, b) => a - b);
    expect(freqs[0]).toBeCloseTo(2637, 1);
    expect(freqs[1]).toBeCloseTo(3951, 1);
    expect(freqs[2]).toBeCloseTo(5291, 1);

    // Shared 6,200 Hz low-pass + 4,800 Hz high-pass strike filter.
    const highpass = ctx.filters.find((f) => f.type === 'highpass');
    const lowpass = ctx.filters.find((f) => f.type === 'lowpass');
    expect(highpass).toBeDefined();
    expect(lowpass).toBeDefined();
    expect(highpass!.frequency.value).toBeCloseTo(4800, 1);
    expect(lowpass!.frequency.value).toBeCloseTo(6200, 1);

    // All sources start simultaneously and stop within ~180–260 ms.
    const sources = ctx.allSources();
    expect(sources).toHaveLength(4);
    for (const src of sources) {
      expect(src.startTime).toBeCloseTo(startAt, 6);
      expect(src.stopTime).not.toBeNull();
      expect(src.stopTime!).toBeGreaterThan(startAt);
    }
    const maxDuration = Math.max(...sources.map((src) => src.stopTime! - startAt));
    expect(maxDuration).toBeGreaterThanOrEqual(0.18);
    expect(maxDuration).toBeLessThanOrEqual(0.26);

    // Finite positive exponential peaks match the cozy tactile recipe.
    const peaks = ctx.gains
      .flatMap((g) => g.gain.events)
      .flatMap((e) =>
        e.type === 'exponentialRampToValueAtTime' && e.value > 0.001 ? [e.value] : [],
      )
      .sort((a, b) => a - b);
    expect(peaks).toHaveLength(4);
    expect(peaks[0]).toBeCloseTo(0.007, 4);
    expect(peaks[1]).toBeCloseTo(0.018, 4);
    expect(peaks[2]).toBeCloseTo(0.022, 4);
    expect(peaks[3]).toBeCloseTo(0.07, 4);

    // Disposes completely after 300ms.
    ctx.advanceTime(0.3);
    expect(voice.ended).toBe(true);
    for (const node of [...ctx.gains, ...ctx.oscillators, ...ctx.bufferSources, ...ctx.filters]) {
      expect(node.disconnected).toBe(true);
    }
  });

  it('routes reward.coinCling through the SFX bus and respects mute, master, sfx, ui, and visibility', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();

    // Normal master + SFX plays one voice.
    const playing = eng.play('reward.coinCling');
    expect(playing).not.toBeNull();
    expect(eng.activeVoiceCount).toBe(1);
    ctx.advanceTime(0.3);
    expect(eng.activeVoiceCount).toBe(0);

    // Muted suppresses playback.
    eng.setPrefs({ muted: true });
    expect(eng.play('reward.coinCling')).toBeNull();
    expect(eng.activeVoiceCount).toBe(0);
    eng.setPrefs({ muted: false });

    // Master 0 suppresses playback.
    eng.setPrefs({ master: 0 });
    expect(eng.play('reward.coinCling')).toBeNull();
    eng.setPrefs({ master: 0.8 });

    // SFX 0 suppresses playback.
    eng.setPrefs({ sfx: 0 });
    expect(eng.play('reward.coinCling')).toBeNull();
    eng.setPrefs({ sfx: 0.85 });

    // UI 0 still allows SFX coin cling to play.
    eng.setPrefs({ ui: 0 });
    const withZeroUi = eng.play('reward.coinCling');
    expect(withZeroUi).not.toBeNull();
    expect(eng.activeVoiceCount).toBe(1);
    ctx.advanceTime(0.3);
    expect(eng.activeVoiceCount).toBe(0);

    // Hidden document suppresses playback.
    setVisibility('hidden');
    expect(eng.play('reward.coinCling')).toBeNull();
    expect(eng.activeVoiceCount).toBe(0);
  });

  it('plays reward.coinCling once after a short resume when triggered while suspended', async () => {
    const { mock, engine: eng } = setupAudio();
    await eng.unlock();
    const ctx = mock.latest();
    ctx.simulateStateChange('suspended');

    let release: (() => void) | null = null;
    ctx.setResumeBehavior(
      (c) =>
        new Promise<void>((resolve) => {
          release = () => {
            c.simulateStateChange('running');
            resolve();
          };
        }),
    );
    const oscBefore = ctx.oscillators.length;

    expect(eng.play('reward.coinCling')).toBeNull();
    expect(ctx.oscillators.length).toBe(oscBefore);

    release!();
    await flushMicrotasks();
    expect(ctx.state).toBe('running');
    expect(ctx.oscillators.length).toBe(oscBefore + 3);
    expect(eng.activeVoiceCount).toBe(1);
  });
});
