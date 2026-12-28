import { countryAtPoint } from './geography';
import { invertPoint } from './projection';
import type {
  CountryDetectionResult,
  CountryFocusState,
  GlobeCamera,
  GlobeGeography,
  GlobeViewport,
} from './types';

export type { CountryDetectionResult, CountryFocusState } from './types';

export const SAMPLE_INTERVAL_MS = 200;
export const COUNTRY_DWELL_MS = 400;
export const OCEAN_DWELL_MS = 700;
export const MIN_REGIONAL_CONFIDENCE = 0.35;
export const SWITCH_LEAD_CONFIDENCE = 0.08;

const CENTER_WEIGHT = 5;
const INNER_RING_WEIGHT = 2;
const OUTER_RING_WEIGHT = 1;
const INNER_RING_FACTOR = 0.16;
const OUTER_RING_FACTOR = 0.32;
const RING_SAMPLES = 8;

const TOTAL_SAMPLE_WEIGHT =
  CENTER_WEIGHT + RING_SAMPLES * INNER_RING_WEIGHT + RING_SAMPLES * OUTER_RING_WEIGHT;

interface RingOffset {
  dx: number;
  dy: number;
  weight: number;
}

const SAMPLE_OFFSETS: readonly RingOffset[] = (() => {
  const offsets: RingOffset[] = [];
  for (let i = 0; i < RING_SAMPLES; i += 1) {
    const angle = (i * Math.PI * 2) / RING_SAMPLES;
    offsets.push({
      dx: Math.cos(angle) * INNER_RING_FACTOR,
      dy: Math.sin(angle) * INNER_RING_FACTOR,
      weight: INNER_RING_WEIGHT,
    });
  }
  for (let i = 0; i < RING_SAMPLES; i += 1) {
    const angle = (i * Math.PI * 2) / RING_SAMPLES + Math.PI / RING_SAMPLES;
    offsets.push({
      dx: Math.cos(angle) * OUTER_RING_FACTOR,
      dy: Math.sin(angle) * OUTER_RING_FACTOR,
      weight: OUTER_RING_WEIGHT,
    });
  }
  return offsets;
})();

export function createCountryFocusState(initialCode: string | null = null): CountryFocusState {
  return {
    currentCode: initialCode,
    candidateCode: null,
    candidateSinceMs: -Infinity,
    lastSampleMs: -Infinity,
    lockedCode: null,
  };
}

export function hasPendingCountryCandidate(state: CountryFocusState): boolean {
  return Number.isFinite(state.candidateSinceMs);
}

export function shouldSampleCountry(state: CountryFocusState, nowMs: number): boolean {
  return nowMs - state.lastSampleMs >= SAMPLE_INTERVAL_MS;
}

export function lockCountryFocus(
  state: CountryFocusState,
  code: string | null,
  nowMs: number,
): CountryFocusState {
  return {
    currentCode: code,
    candidateCode: null,
    candidateSinceMs: -Infinity,
    lastSampleMs: nowMs,
    lockedCode: code,
  };
}

export function unlockCountryFocus(
  state: CountryFocusState,
  nowMs: number,
): CountryFocusState {
  if (state.lockedCode === null) return state;
  return {
    ...state,
    lockedCode: null,
    candidateCode: null,
    candidateSinceMs: -Infinity,
    lastSampleMs: nowMs,
  };
}

/**
 * Samples the viewport center plus two concentric rings (0.16R and 0.32R) to
 * identify the visible country in focus.
 *
 * Rules (spec Section 5.2):
 * 1. Exact center country always takes priority.
 * 2. When exact center is ocean, uses weighted regional dominance.
 * 3. Requires `MIN_REGIONAL_CONFIDENCE` before selecting a nearby country over ocean.
 * 4. Returns `{ code: null, confidence: 0 }` over open ocean.
 */
export function detectVisibleCountry(
  camera: GlobeCamera,
  viewport: GlobeViewport,
  geography: GlobeGeography,
): CountryDetectionResult {
  if (viewport.radius <= 0 || geography.countries.length === 0) {
    return { code: null, confidence: 0 };
  }

  const centerGeo = invertPoint({ x: viewport.cx, y: viewport.cy }, camera, viewport);
  const centerCode = centerGeo ? countryAtPoint(centerGeo, geography) : null;

  const scores = new Map<string, number>();
  if (centerCode !== null) {
    scores.set(centerCode, CENTER_WEIGHT);
  }

  for (const offset of SAMPLE_OFFSETS) {
    const sampleGeo = invertPoint(
      {
        x: viewport.cx + offset.dx * viewport.radius,
        y: viewport.cy + offset.dy * viewport.radius,
      },
      camera,
      viewport,
    );
    if (!sampleGeo) continue;
    const hit = countryAtPoint(sampleGeo, geography);
    if (hit !== null) {
      scores.set(hit, (scores.get(hit) ?? 0) + offset.weight);
    }
  }

  // Rule 1: Exact center hit takes priority (even for small islands).
  if (centerCode !== null) {
    const centerTotal = scores.get(centerCode) ?? CENTER_WEIGHT;
    const ringBonus = (centerTotal - CENTER_WEIGHT) / (TOTAL_SAMPLE_WEIGHT - CENTER_WEIGHT);
    return {
      code: centerCode,
      confidence: 0.5 + 0.5 * ringBonus,
    };
  }

  // Rule 2 & 3: Weighted regional dominance when exact center is ocean.
  let bestCode: string | null = null;
  let bestScore = 0;
  let secondScore = 0;

  for (const [code, score] of scores) {
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestCode = code;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  const confidence = bestScore / TOTAL_SAMPLE_WEIGHT;
  const secondConfidence = secondScore / TOTAL_SAMPLE_WEIGHT;

  if (
    bestCode !== null &&
    confidence >= MIN_REGIONAL_CONFIDENCE &&
    confidence - secondConfidence >= SWITCH_LEAD_CONFIDENCE
  ) {
    return { code: bestCode, confidence };
  }

  return { code: null, confidence: 0 };
}

/**
 * Applies hysteresis and explicit-lock precedence to country focus transitions.
 * Prevents HUD flicker when skimming across borders or brief ocean gaps.
 */
export function stepCountryFocus(
  state: CountryFocusState,
  detection: CountryDetectionResult,
  nowMs: number,
): CountryFocusState {
  if (state.lockedCode !== null) {
    return {
      ...state,
      currentCode: state.lockedCode,
      candidateCode: null,
      candidateSinceMs: -Infinity,
      lastSampleMs: nowMs,
    };
  }

  if (detection.code === state.currentCode) {
    return {
      ...state,
      candidateCode: null,
      candidateSinceMs: -Infinity,
      lastSampleMs: nowMs,
    };
  }

  const requiredDwellMs = detection.code === null ? OCEAN_DWELL_MS : COUNTRY_DWELL_MS;
  const sameCandidate =
    hasPendingCountryCandidate(state) && state.candidateCode === detection.code;

  if (!sameCandidate) {
    return {
      ...state,
      candidateCode: detection.code,
      candidateSinceMs: nowMs,
      lastSampleMs: nowMs,
    };
  }

  if (nowMs - state.candidateSinceMs >= requiredDwellMs) {
    return {
      ...state,
      currentCode: detection.code,
      candidateCode: null,
      candidateSinceMs: -Infinity,
      lastSampleMs: nowMs,
    };
  }

  return {
    ...state,
    lastSampleMs: nowMs,
  };
}
