'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  OPTIONS_MAX_AGE_MS,
  platformAvailable,
  preparePasskey,
  type PasskeyMode,
  type PasskeyOptions,
} from '@/lib/supabase/passkeys';

/** unsupported: no Face ID here. failed: the server gave no options, which may be worth a retry. */
export type PasskeyReadiness = 'loading' | 'ready' | 'unsupported' | 'failed';

type State =
  | { readiness: 'ready'; options: PasskeyOptions; preparedAt: number }
  | { readiness: Exclude<PasskeyReadiness, 'ready'> };

const LOADING: State = { readiness: 'loading' };

/**
 * Keeps unexpired ceremony options ready, because Safari needs the Face ID
 * prompt to open straight from the tap.
 */
export function usePasskeyOptions(mode: PasskeyMode, enabled: boolean) {
  const [state, setState] = useState<State>(LOADING);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function prepare(): Promise<State> {
      if (!(await platformAvailable())) return { readiness: 'unsupported' };
      const preparedAt = Date.now();
      try {
        return { readiness: 'ready', options: await preparePasskey(mode), preparedAt };
      } catch {
        return { readiness: 'failed' };
      }
    }
    async function load() {
      const next = await prepare();
      if (!active) return;
      setState(next);
      if (next.readiness === 'ready') timer = setTimeout(() => void load(), OPTIONS_MAX_AGE_MS);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, enabled, attempt]);

  // A challenge works once, so every attempt needs new options.
  const renew = useCallback(() => {
    setState(LOADING);
    setAttempt((value) => value + 1);
  }, []);

  /**
   * The options for a prompt that opens right now. Timers sleep along with a
   * phone, so options can still be too old here. Those are renewed instead.
   */
  const takeFresh = useCallback((): PasskeyOptions | null => {
    if (state.readiness !== 'ready') return null;
    if (Date.now() - state.preparedAt <= OPTIONS_MAX_AGE_MS) return state.options;
    renew();
    return null;
  }, [renew, state]);

  return {
    readiness: state.readiness,
    options: state.readiness === 'ready' ? state.options : null,
    takeFresh,
    renew,
  };
}
