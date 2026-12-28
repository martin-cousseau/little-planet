import { z } from 'zod';
import type { AudioPrefs, AudioPrefsPatch } from './types';

export const AUDIO_PREFS_STORAGE_KEY = 'lp2:audio:prefs:v1';

/** Generic defaults for every player. Nothing user-specific lives here. */
export const DEFAULT_AUDIO_PREFS: Readonly<AudioPrefs> = Object.freeze({
  version: 1,
  muted: false,
  master: 0.8,
  ambience: 0.45,
  sfx: 0.85,
  ui: 0.7,
  ambienceEnabled: false,
  spatialEnabled: true,
  updatedAt: 0,
});

export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

const volume = (fallback: number) =>
  z.number().refine(Number.isFinite).transform(clamp01).catch(clamp01(fallback));
const flag = (fallback: boolean) => z.boolean().catch(fallback);

/** Each field falls back on its own, so one bad value never wipes the others. */
function buildPrefsSchema(base: Readonly<AudioPrefs>) {
  return z.object({
    muted: flag(base.muted),
    master: volume(base.master),
    ambience: volume(base.ambience),
    sfx: volume(base.sfx),
    ui: volume(base.ui),
    ambienceEnabled: flag(base.ambienceEnabled),
    spatialEnabled: flag(base.spatialEnabled),
    updatedAt: z.number().refine(Number.isFinite).catch(Number.isFinite(base.updatedAt) ? base.updatedAt : 0),
  });
}

const defaultPrefsSchema = buildPrefsSchema(DEFAULT_AUDIO_PREFS);

/** Merges anything (parsed JSON, a patch, garbage) onto the defaults (or `base`). */
export function sanitizePrefs(input: unknown, base: Readonly<AudioPrefs> = DEFAULT_AUDIO_PREFS): AudioPrefs {
  const source = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) merged[key] = value;
  }
  const schema = base === DEFAULT_AUDIO_PREFS ? defaultPrefsSchema : buildPrefsSchema(base);
  const parsed = schema.safeParse(merged);
  const data = parsed.success ? parsed.data : { ...base };
  return { ...data, version: 1 };
}

export function applyPrefsPatch(current: Readonly<AudioPrefs>, patch: AudioPrefsPatch, now: number): AudioPrefs {
  return sanitizePrefs({ ...current, ...patch, updatedAt: now }, current);
}

/** `localStorage` can be missing, or throw on access (private mode, blocked storage). */
function storage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPrefs(): AudioPrefs {
  try {
    const raw = storage()?.getItem(AUDIO_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_PREFS };
    return sanitizePrefs(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_AUDIO_PREFS };
  }
}

/** Returns false when the browser refused to store them (they still apply for this tab). */
export function savePrefs(prefs: AudioPrefs): boolean {
  try {
    const target = storage();
    if (!target) return false;
    target.setItem(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export function prefsEqual(a: Readonly<AudioPrefs>, b: Readonly<AudioPrefs>): boolean {
  return (
    a.muted === b.muted &&
    a.master === b.master &&
    a.ambience === b.ambience &&
    a.sfx === b.sfx &&
    a.ui === b.ui &&
    a.ambienceEnabled === b.ambienceEnabled &&
    a.spatialEnabled === b.spatialEnabled
  );
}
