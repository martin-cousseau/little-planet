import { useSyncExternalStore } from 'react';
import { audioEngine } from './audioEngine';
import type { AudioPrefs } from './types';

/** Mirrors the engine's audio preferences into React (defaults on the server). */
export function useAudioPrefs(): AudioPrefs {
  return useSyncExternalStore(audioEngine.subscribe, audioEngine.getPrefs, audioEngine.getServerPrefs);
}
