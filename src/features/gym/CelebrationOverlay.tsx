'use client';

import { useEffect, useRef } from 'react';
import { audioEngine } from '@/lib/audio';
import { formatVolume, plural } from './format';
import { prefersReducedMotion, useCountUp } from './hooks';
import { CoinIcon, GiftArt } from './icons';
import { BASE_COINS } from './rewards';
import { formatDuration } from './timer';
import type { RewardSummary } from './types';
import { Button, CARD, MUTED } from './ui';

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  spin: number;
  color: string;
  sparkle: boolean;
};

const COLORS = ['#F59E0B', '#FBBF5B', '#34D399', '#F6ECDD', '#D9773F'];
const BURST_MS = 3600;

function createBurst(width: number, height: number): Particle[] {
  const speed = Math.min(1.5, Math.max(0.9, height / 800));
  return Array.from({ length: 140 }, (_, index) => {
    // Mostly upwards, in a fan.
    const direction = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
    const force = (380 + Math.random() * 620) * speed;
    return {
      x: width / 2,
      y: height * 0.42,
      vx: Math.cos(direction) * force * 0.7,
      vy: Math.sin(direction) * force,
      size: 5 + Math.random() * 6,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 12,
      color: COLORS[index % COLORS.length]!,
      sparkle: index % 4 === 0,
    };
  });
}

function drawParticle(context: CanvasRenderingContext2D, particle: Particle): void {
  const { size } = particle;
  context.save();
  context.translate(particle.x, particle.y);
  context.rotate(particle.angle);
  context.fillStyle = particle.color;
  if (particle.sparkle) {
    // A four-pointed star.
    context.beginPath();
    for (let point = 0; point < 8; point += 1) {
      const radius = point % 2 === 0 ? size : size * 0.3;
      const angle = (point * Math.PI) / 4;
      context.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    }
    context.fill();
  } else {
    // The width follows the spin, so that the paper seems to flutter.
    context.scale(Math.cos(particle.angle * 1.7), 1);
    context.fillRect(-size / 2, -size / 3, size, size * 0.66);
  }
  context.restore();
}

function Confetti() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || prefersReducedMotion()) return;

    const { clientWidth: width, clientHeight: height } = canvas;
    const density = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * density;
    canvas.height = height * density;
    context.scale(density, density);

    const particles = createBurst(width, height);
    const start = performance.now();
    let last = start;
    let frame = requestAnimationFrame(function step(time) {
      const seconds = Math.min(0.04, Math.max(0, (time - last) / 1000));
      last = time;
      const age = time - start;
      context.clearRect(0, 0, width, height);
      if (age >= BURST_MS) return;
      context.globalAlpha = Math.min(1, (BURST_MS - age) / 900);
      for (const particle of particles) {
        const drag = Math.exp(-1.5 * seconds);
        particle.vx *= drag;
        particle.vy = particle.vy * drag + 620 * seconds;
        particle.x += particle.vx * seconds;
        particle.y += particle.vy * seconds;
        particle.angle += particle.spin * seconds;
        drawParticle(context, particle);
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-1 py-3 text-center">
      <dt className={`text-sm ${MUTED}`}>{label}</dt>
      <dd className="mt-0.5 font-mono text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

export function CelebrationOverlay({
  summary,
  onClose,
}: {
  summary: RewardSummary;
  onClose: () => void;
}) {
  const coins = useCountUp(summary.coinsAwarded);
  const duration = useCountUp(summary.durationSeconds);
  const sets = useCountUp(summary.completedSets);
  const volume = useCountUp(summary.totalVolumeKg);
  const { newGift, personalRecords } = summary;
  // Fanfare, then the coins land, then the gift sparkles (once per overlay).
  const playedRef = useRef(false);
  useEffect(() => {
    if (playedRef.current) return;
    playedRef.current = true;
    audioEngine.play('gym.workoutFanfare');
    audioEngine.play('reward.coinCascade', { coins: summary.coinsAwarded, delay: 0.22 });
    if (summary.newGift) audioEngine.play('reward.giftSparkle', { delay: 0.62 });
  }, [summary]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gym-celebration-title"
      className="absolute inset-0 z-20 flex flex-col bg-[#14100E]"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-4 px-5 pt-[calc(env(safe-area-inset-top,0px)+24px)] pb-6">
          <header className="text-center">
            <h1 id="gym-celebration-title" className="text-3xl font-bold tracking-tight">
              Workout complete
            </h1>
            <p className={`mt-1 ${MUTED}`}>{summary.sessionName}</p>
          </header>

          <div className="text-center">
            <p className="flex items-center justify-center gap-3 font-mono text-6xl font-semibold tabular-nums text-[#F59E0B]">
              <CoinIcon size={44} />+{coins}
            </p>
            <p className="mt-2 font-semibold">Sunlit Coins</p>
            <p className={`mt-1 text-sm ${MUTED}`}>
              {BASE_COINS} for showing up, {summary.setBonusCoins} for sets
              {summary.prBonusCoins > 0 && `, ${summary.prBonusCoins} for records`}
            </p>
          </div>

          <dl
            className={`${CARD} grid grid-cols-3 divide-x divide-[rgba(255,246,232,0.08)]`}
          >
            <Stat label="Time" value={formatDuration(duration)} />
            <Stat label="Sets" value={String(sets)} />
            <Stat label="Volume" value={formatVolume(volume)} />
          </dl>

          {personalRecords.length > 0 && (
            <section aria-label="Personal records" className="text-center">
              <h2 className="font-semibold text-[#34D399]">
                {plural(personalRecords.length, 'new record')}
              </h2>
              <ul className="mt-2 flex flex-wrap justify-center gap-2">
                {personalRecords.map((name) => (
                  <li
                    key={name}
                    className="rounded-full bg-[#123528] px-3 py-1.5 text-sm font-semibold text-[#7FE8C1]"
                  >
                    {name}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {newGift && (
            <section
              aria-label="Room gift unlocked"
              className="flex items-center gap-4 rounded-2xl border border-[#F59E0B] bg-[#2A201B] p-4"
            >
              <GiftArt gift={newGift.key} size={72} />
              <div>
                <p className="text-sm text-[#F59E0B]">Room gift unlocked</p>
                <h2 className="text-lg font-semibold leading-snug">{newGift.label}</h2>
                <p className={`mt-1 text-sm ${MUTED}`}>{newGift.description}</p>
              </div>
            </section>
          )}
        </div>
      </div>
      <div className="mx-auto w-full max-w-md shrink-0 px-5 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]">
        <Button autoFocus tone="primary" className="min-h-14 w-full text-lg" onClick={onClose}>
          Done
        </Button>
      </div>
      <Confetti />
    </div>
  );
}
