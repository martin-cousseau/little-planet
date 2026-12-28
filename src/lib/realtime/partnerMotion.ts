import {
  RemotePlayerInterpolator,
  type InterpolatedPose,
  type PositionSample,
} from './interpolation';

/** A delay this far above the best one seen means that a clock was changed. */
const CLOCK_JUMP_MS = 2000;

/**
 * Feeds partner packets to the interpolator on this device's clock.
 *
 * Packets carry the sender's clock, and two phones can disagree by seconds,
 * which would freeze the avatar or make it jump. The smallest (arrival - sent)
 * seen so far is the clock difference plus the best network delay. Adding it
 * keeps the sender's even spacing.
 */
export class PartnerMotion {
  private readonly interpolator = new RemotePlayerInterpolator();
  private last: PositionSample | null = null;
  private offset = Infinity;

  receive(sample: PositionSample, now: number): boolean {
    if (this.last && sample.seq <= this.last.seq) {
      // Late packets are older on both counts. A lower seq that was sent later
      // comes from a partner who reloaded and started counting again.
      if (sample.timestamp <= this.last.timestamp) return false;
      this.interpolator.reset();
    }
    this.last = sample;
    const delay = now - sample.timestamp;
    if (delay - this.offset > CLOCK_JUMP_MS) {
      this.interpolator.reset();
      this.offset = delay;
    }
    this.offset = Math.min(this.offset, delay);
    return this.interpolator.pushSample({ ...sample, timestamp: sample.timestamp + this.offset });
  }

  sample(now: number): InterpolatedPose | null {
    return this.interpolator.sample(now);
  }

  reset(): void {
    this.interpolator.reset();
    this.last = null;
    this.offset = Infinity;
  }
}
