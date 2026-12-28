import { audioEngine } from '@/lib/audio';

/**
 * Browsers only start audio after a tap. Call this from the tap that starts the
 * rest, so that the chime may play when it ends.
 */
export function primeChime(): void {
  void audioEngine.unlock();
}

/** Two soft bell notes, a fifth apart, with a warm tail. */
export function playChime(): void {
  audioEngine.play('gym.restFinishBell');
}

/** A wooden metronome tick for the last 3-2-1 seconds of a rest. */
export function playRestTick(secondsLeft: number): void {
  audioEngine.play('gym.restTick', { secondsLeft });
}
