/**
 * Deterministic Web Audio test double for Vitest.
 *
 * Records every node, graph edge, scheduled source, and AudioParam automation
 * call, and exposes controls for state changes (including WebKit's non-standard
 * `'interrupted'`), custom resume/suspend behavior, and stereo-panner omission.
 */
import type { ExtendedAudioContextState } from '../types';

export type ParamAutomation =
  | { type: 'setValueAtTime'; value: number; time: number }
  | { type: 'linearRampToValueAtTime'; value: number; time: number }
  | { type: 'exponentialRampToValueAtTime'; value: number; time: number }
  | { type: 'setTargetAtTime'; value: number; time: number; timeConstant: number }
  | { type: 'cancelScheduledValues'; time: number };

export class MockAudioParam {
  value: number;
  readonly events: ParamAutomation[] = [];

  constructor(initialValue = 0) {
    this.value = initialValue;
  }

  setValueAtTime(value: number, startTime: number): this {
    this.events.push({ type: 'setValueAtTime', value, time: startTime });
    this.value = value;
    return this;
  }

  linearRampToValueAtTime(value: number, endTime: number): this {
    this.events.push({ type: 'linearRampToValueAtTime', value, time: endTime });
    this.value = value;
    return this;
  }

  exponentialRampToValueAtTime(value: number, endTime: number): this {
    if (!(value > 0) || !Number.isFinite(value)) {
      throw new RangeError(`exponentialRampToValueAtTime requires a positive finite value, got ${value}`);
    }
    this.events.push({ type: 'exponentialRampToValueAtTime', value, time: endTime });
    this.value = value;
    return this;
  }

  setTargetAtTime(target: number, startTime: number, timeConstant: number): this {
    this.events.push({ type: 'setTargetAtTime', value: target, time: startTime, timeConstant });
    this.value = target;
    return this;
  }

  cancelScheduledValues(cancelTime: number): this {
    this.events.push({ type: 'cancelScheduledValues', time: cancelTime });
    return this;
  }

  /** Latest scheduled target value, or the initial value if never automated. */
  lastTarget(): number {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      const event = this.events[i]!;
      if (event.type !== 'cancelScheduledValues') return event.value;
    }
    return this.value;
  }
}

export class MockAudioNode {
  readonly connections: Array<MockAudioNode | MockAudioParam> = [];
  disconnected = false;
  disconnectCount = 0;

  connect(destination: MockAudioNode | MockAudioParam): MockAudioNode | void {
    this.connections.push(destination);
    if (destination instanceof MockAudioNode) return destination;
    return undefined;
  }

  disconnect(): void {
    this.disconnected = true;
    this.disconnectCount += 1;
    this.connections.length = 0;
  }
}

export class MockGainNode extends MockAudioNode {
  readonly gain = new MockAudioParam(1);
}

export class MockBiquadFilterNode extends MockAudioNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new MockAudioParam(350);
  readonly Q = new MockAudioParam(1);
  readonly detune = new MockAudioParam(0);
  readonly gain = new MockAudioParam(0);
}

export class MockStereoPannerNode extends MockAudioNode {
  readonly pan = new MockAudioParam(0);
}

export class MockDynamicsCompressorNode extends MockAudioNode {
  readonly threshold = new MockAudioParam(-24);
  readonly knee = new MockAudioParam(30);
  readonly ratio = new MockAudioParam(12);
  readonly attack = new MockAudioParam(0.003);
  readonly release = new MockAudioParam(0.25);
}

export class MockAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (!data) throw new RangeError(`Channel ${channel} out of range`);
    return data;
  }
}

export class MockScheduledSourceNode extends MockAudioNode {
  startTime: number | null = null;
  startOffset: number | null = null;
  stopTime: number | null = null;
  ended = false;
  onended: (() => void) | null = null;

  start(when = 0, offset?: number): void {
    this.startTime = when;
    if (offset !== undefined) this.startOffset = offset;
  }

  stop(when = 0): void {
    this.stopTime = when;
  }

  fireEnded(): void {
    if (this.ended) return;
    this.ended = true;
    this.onended?.();
  }
}

export class MockOscillatorNode extends MockScheduledSourceNode {
  type: OscillatorType = 'sine';
  readonly frequency = new MockAudioParam(440);
  readonly detune = new MockAudioParam(0);
}

export class MockAudioBufferSourceNode extends MockScheduledSourceNode {
  buffer: MockAudioBuffer | null = null;
  loop = false;
  readonly playbackRate = new MockAudioParam(1);
}

export type ResumeBehavior = (ctx: MockAudioContext) => Promise<void> | void;
export type SuspendBehavior = (ctx: MockAudioContext) => Promise<void> | void;

export interface MockAudioContextConfig {
  initialState?: ExtendedAudioContextState;
  sampleRate?: number;
  omitStereoPanner?: boolean;
  resumeBehavior?: ResumeBehavior;
  suspendBehavior?: SuspendBehavior;
}

export class MockAudioContext {
  state: ExtendedAudioContextState;
  currentTime = 0;
  readonly sampleRate: number;
  readonly destination = new MockAudioNode();

  readonly gains: MockGainNode[] = [];
  readonly oscillators: MockOscillatorNode[] = [];
  readonly bufferSources: MockAudioBufferSourceNode[] = [];
  readonly filters: MockBiquadFilterNode[] = [];
  readonly panners: MockStereoPannerNode[] = [];
  readonly compressors: MockDynamicsCompressorNode[] = [];
  readonly buffers: MockAudioBuffer[] = [];

  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;

  onstatechange: (() => void) | null = null;
  createStereoPanner?: () => MockStereoPannerNode;

  private readonly stateListeners = new Set<() => void>();
  private resumeBehavior: ResumeBehavior;
  private suspendBehavior: SuspendBehavior;

  constructor(config: MockAudioContextConfig = {}) {
    this.state = config.initialState ?? 'suspended';
    this.sampleRate = config.sampleRate ?? 44100;
    this.resumeBehavior =
      config.resumeBehavior ??
      ((ctx) => {
        if (ctx.state !== 'closed') ctx.simulateStateChange('running');
      });
    this.suspendBehavior =
      config.suspendBehavior ??
      ((ctx) => {
        if (ctx.state !== 'closed') ctx.simulateStateChange('suspended');
      });

    if (!config.omitStereoPanner) {
      this.createStereoPanner = () => {
        const node = new MockStereoPannerNode();
        this.panners.push(node);
        return node;
      };
    }
  }

  addEventListener(type: string, listener: () => void): void {
    if (type === 'statechange') this.stateListeners.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === 'statechange') this.stateListeners.delete(listener);
  }

  createGain(): MockGainNode {
    const node = new MockGainNode();
    this.gains.push(node);
    return node;
  }

  createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode();
    this.oscillators.push(node);
    return node;
  }

  createBufferSource(): MockAudioBufferSourceNode {
    const node = new MockAudioBufferSourceNode();
    this.bufferSources.push(node);
    return node;
  }

  createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode();
    this.filters.push(node);
    return node;
  }

  createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode();
    this.compressors.push(node);
    return node;
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): MockAudioBuffer {
    const buffer = new MockAudioBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    try {
      return Promise.resolve(this.resumeBehavior(this));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    try {
      return Promise.resolve(this.suspendBehavior(this));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    if (this.state !== 'closed') this.simulateStateChange('closed');
    return Promise.resolve();
  }

  // --- Test controls ---------------------------------------------------------

  simulateStateChange(nextState: ExtendedAudioContextState): void {
    this.state = nextState;
    for (const listener of [...this.stateListeners]) listener();
    this.onstatechange?.();
  }

  setResumeBehavior(fn: ResumeBehavior): void {
    this.resumeBehavior = fn;
  }

  setSuspendBehavior(fn: SuspendBehavior): void {
    this.suspendBehavior = fn;
  }

  omitStereoPanner(): void {
    delete this.createStereoPanner;
  }

  advanceTime(seconds: number): void {
    this.currentTime += seconds;
    for (const source of [...this.oscillators, ...this.bufferSources]) {
      if (source.stopTime !== null && source.stopTime <= this.currentTime) {
        source.fireEnded();
      }
    }
  }

  /** All AudioParams created across every node in this context. */
  allParams(): Array<{ owner: string; param: MockAudioParam }> {
    const out: Array<{ owner: string; param: MockAudioParam }> = [];
    for (const node of this.gains) out.push({ owner: 'gain.gain', param: node.gain });
    for (const node of this.oscillators) {
      out.push({ owner: 'osc.frequency', param: node.frequency });
      out.push({ owner: 'osc.detune', param: node.detune });
    }
    for (const node of this.filters) {
      out.push({ owner: 'filter.frequency', param: node.frequency });
      out.push({ owner: 'filter.Q', param: node.Q });
      out.push({ owner: 'filter.detune', param: node.detune });
      out.push({ owner: 'filter.gain', param: node.gain });
    }
    for (const node of this.panners) out.push({ owner: 'panner.pan', param: node.pan });
    for (const node of this.compressors) {
      out.push({ owner: 'compressor.threshold', param: node.threshold });
      out.push({ owner: 'compressor.knee', param: node.knee });
      out.push({ owner: 'compressor.ratio', param: node.ratio });
      out.push({ owner: 'compressor.attack', param: node.attack });
      out.push({ owner: 'compressor.release', param: node.release });
    }
    return out;
  }

  /** All non-silent-kick sources (excludes 1-sample unlock buffers). */
  allSources(): MockScheduledSourceNode[] {
    return [...this.oscillators, ...this.bufferSources];
  }
}

export interface InstalledMockAudio {
  readonly instances: MockAudioContext[];
  readonly latest: () => MockAudioContext;
  readonly optionsReceived: Array<AudioContextOptions | undefined>;
  restore: () => void;
}

/**
 * Installs a deterministic `MockAudioContext` constructor onto `window` / `globalThis`.
 * Use `webkitOnly: true` to test the Safari `webkitAudioContext` fallback path.
 */
export function installMockAudioContext(
  factory: () => MockAudioContextConfig = () => ({}),
  { webkitOnly = false }: { webkitOnly?: boolean } = {},
): InstalledMockAudio {
  const scope = globalThis as unknown as Record<string, unknown>;
  const prevAudio = scope.AudioContext;
  const prevWebkit = scope.webkitAudioContext;

  const instances: MockAudioContext[] = [];
  const optionsReceived: Array<AudioContextOptions | undefined> = [];

  class StubAudioContext extends MockAudioContext {
    constructor(options?: AudioContextOptions) {
      super(factory());
      optionsReceived.push(options);
      instances.push(this);
    }
  }

  if (webkitOnly) {
    scope.AudioContext = undefined;
    scope.webkitAudioContext = StubAudioContext;
  } else {
    scope.AudioContext = StubAudioContext;
    scope.webkitAudioContext = undefined;
  }

  return {
    instances,
    optionsReceived,
    latest: () => {
      const ctx = instances.at(-1);
      if (!ctx) throw new Error('Expected at least one MockAudioContext to have been constructed');
      return ctx;
    },
    restore: () => {
      scope.AudioContext = prevAudio;
      scope.webkitAudioContext = prevWebkit;
    },
  };
}
