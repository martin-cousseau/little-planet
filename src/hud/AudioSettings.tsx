'use client';

import { QUIET, Toggle } from '@/features/shared/ui';
import { audioEngine, type SoundId, type SourceBus } from '@/lib/audio';
import { useAudioPrefs } from '@/lib/audio/useAudioPrefs';

type VolumeKey = 'master' | 'sfx' | 'ui' | 'ambience';

const SLIDERS: Array<{ key: VolumeKey; label: string; aria: string; preview: SoundId; bus?: SourceBus }> = [
  { key: 'master', label: 'Master', aria: 'Master volume', preview: 'ui.chatReceive' },
  { key: 'sfx', label: 'Sound effects', aria: 'Sound effects volume', preview: 'reward.coinCascade', bus: 'sfx' },
  { key: 'ui', label: 'Interface', aria: 'Interface volume', preview: 'ui.inspectorTap', bus: 'ui' },
  { key: 'ambience', label: 'Ambience', aria: 'Ambience volume', preview: 'ui.drawerOpen', bus: 'ambience' },
];

/** A gentle sample of the bus that was just adjusted. Unlocks audio from the same tap. */
function preview(id: SoundId, bus?: SourceBus) {
  void audioEngine.unlock().then((running) => {
    if (running) audioEngine.play(id, { bus, coins: 15 });
  });
}

export function AudioSettings() {
  const prefs = useAudioPrefs();
  return (
    <div>
      <Toggle
        label="Sound"
        description="Footsteps, build foley, pet chirps, chat pops and timers."
        checked={!prefs.muted}
        onChange={(on) => {
          audioEngine.setPrefs({ muted: !on });
          if (on) preview('ui.inspectorTap');
        }}
      />
      <div className={`mt-2 space-y-3 transition-opacity ${prefs.muted ? 'opacity-45' : ''}`}>
        <Toggle
          label="Conservatory ambience"
          description="Soft sunlit room tone, gentle breeze and distant birdsong."
          checked={prefs.ambienceEnabled}
          disabled={prefs.muted}
          onChange={(on) => {
            audioEngine.setPrefs({ ambienceEnabled: on });
            if (on) void audioEngine.unlock();
          }}
        />
        {SLIDERS.map(({ key, label, aria, preview: sound, bus }) => {
          const percent = Math.round(prefs[key] * 100);
          return (
            <label key={key} className="block">
              <span className="flex items-baseline justify-between text-[13px] font-semibold">
                {label}
                <span className={`lp-tabular text-xs font-normal ${QUIET}`}>{percent}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={percent}
                aria-label={aria}
                disabled={prefs.muted}
                onChange={(event) => audioEngine.setPrefs({ [key]: Number(event.target.value) / 100 })}
                onPointerUp={() => preview(sound, bus)}
                onKeyUp={() => preview(sound, bus)}
                className="mt-1.5 h-6 w-full cursor-pointer accent-[var(--lp-accent-sage)] disabled:cursor-default"
              />
            </label>
          );
        })}
        <button
          type="button"
          disabled={prefs.muted}
          onClick={() => {
            // Runs inside the tap so iOS grants the unlock, then plays a warm coin chime.
            void audioEngine.unlock();
            audioEngine.play('reward.coinCascade', { coins: 8 });
          }}
          className="lp-glass-pill flex min-h-11 w-full items-center justify-center rounded-full px-4 py-2 text-[13px] font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-bg-hover)] disabled:cursor-default"
        >
          Test sound
        </button>
        <p className={`text-xs leading-snug ${QUIET}`}>
          Every sound is synthesized on this device with zero audio downloads.
        </p>
      </div>
    </div>
  );
}
