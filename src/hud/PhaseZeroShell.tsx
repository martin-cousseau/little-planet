'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ELEVATION_STEP_PX,
  TILE_HEIGHT,
  TILE_WIDTH,
  type CameraState,
  type IntegerZoom,
  worldToScreen,
} from '@/engine/isoMath';

type DockTab = 'today' | 'goals' | 'world' | 'me' | 'more';

interface TabMeta {
  id: DockTab;
  label: string;
  eyebrow: string;
  title: string;
  summary: string;
  items: { label: string; meta: string }[];
}

const DOCK_TABS: TabMeta[] = [
  {
    id: 'today',
    label: 'Today',
    eyebrow: 'Espresso & Pastry Bar · Ground SW',
    title: 'Daily Check-In & Feelings',
    summary:
      'Log sleep, energy, mood, and shared daily notes. Private notes stay strictly owner-only under Tier 3 RLS.',
    items: [
      { label: 'Morning Check-In', meta: 'Phase 3 · Ready' },
      { label: 'Shared Shopping & Daily List', meta: 'Phase 3 · Ready' },
      { label: 'Mood & Energy Trend', meta: 'Phase 3 · Ready' },
    ],
  },
  {
    id: 'goals',
    label: 'Goals',
    eyebrow: 'Mezzanine Study Table · Upper E',
    title: 'Project Goals, Quests & Gym',
    summary:
      'Track shared milestones, personal quests, synced Study-With-Me Pomodoro sessions, and gym workouts.',
    items: [
      { label: 'Active Project Roadmap', meta: 'Phase 3 · Ready' },
      { label: 'Gym Sessions & Streaks', meta: 'Phase 3 · Ready' },
      { label: 'Synced Study Pomodoro', meta: 'Phase 4 · Planned' },
    ],
  },
  {
    id: 'world',
    label: 'World',
    eyebrow: 'University Coffee Atrium · 24×20',
    title: 'Build Mode, Pets & Infinite Hubs',
    summary:
      'Customize every hub with Habbo/Minecraft-style placement, surface stacking, portals, and multi-species pets.',
    items: [
      { label: 'Atrium Clean Plate + 15 Pilot Props', meta: 'Phase 0 · Manifest Ready' },
      { label: 'Multi-Species Pets (quad_pet_64)', meta: 'Phase 2 · Planned' },
      { label: 'Hub Portals & + New Hub Creator', meta: 'Phase 2 · Planned' },
    ],
  },
  {
    id: 'me',
    label: 'Me',
    eyebrow: 'Slatted Timber Nook & Mirror',
    title: 'Wardrobe & Private Vault',
    summary:
      'Customize your 56-cell studio_64 paper-doll avatar, write private or opt-in shared journal entries, and keep cycle logs private.',
    items: [
      { label: 'Paper-Doll Wardrobe (56-cell)', meta: 'Phase 1 · Next' },
      { label: 'Journal (Private by Default, Opt-In Sharing)', meta: 'Phase 3 · Ready' },
      { label: 'Cycle Tracker + Optional Gentle Cue', meta: 'Phase 3 · Planned' },
    ],
  },
  {
    id: 'more',
    label: 'More',
    eyebrow: 'Library Stacks & Portal Arch',
    title: 'Trips, Memories & Settings',
    summary:
      'Pin past trips and future itineraries, manage Face ID passkeys, and export hub JSON blueprints.',
    items: [
      { label: 'Face ID WebAuthn + 6-Digit OTP', meta: 'Phase 1 · Next' },
      { label: 'Trips & Memory Map', meta: 'Phase 4 · Planned' },
      { label: 'Open-Source MIT · Self-Hostable', meta: 'Phase 0 · Active' },
    ],
  },
];

function drawIsoTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  z: number,
  camera: CameraState,
  fill: string,
  stroke: string,
  extrudeDepth = 0,
) {
  const top = worldToScreen({ x, y, z }, camera);
  const hw = (TILE_WIDTH / 2) * camera.zoom;
  const hh = (TILE_HEIGHT / 2) * camera.zoom;

  ctx.beginPath();
  ctx.moveTo(top.x, top.y);
  ctx.lineTo(top.x + hw, top.y + hh);
  ctx.lineTo(top.x, top.y + hh * 2);
  ctx.lineTo(top.x - hw, top.y + hh);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.stroke();

  if (extrudeDepth > 0) {
    const d = extrudeDepth * ELEVATION_STEP_PX * camera.zoom;
    // Left extruded face
    ctx.beginPath();
    ctx.moveTo(top.x - hw, top.y + hh);
    ctx.lineTo(top.x, top.y + hh * 2);
    ctx.lineTo(top.x, top.y + hh * 2 + d);
    ctx.lineTo(top.x - hw, top.y + hh + d);
    ctx.closePath();
    ctx.fillStyle = '#3B2C26';
    ctx.fill();
    ctx.strokeStyle = '#2B1D20';
    ctx.stroke();

    // Right extruded face
    ctx.beginPath();
    ctx.moveTo(top.x + hw, top.y + hh);
    ctx.lineTo(top.x, top.y + hh * 2);
    ctx.lineTo(top.x, top.y + hh * 2 + d);
    ctx.lineTo(top.x + hw, top.y + hh + d);
    ctx.closePath();
    ctx.fillStyle = '#2E221E';
    ctx.fill();
    ctx.strokeStyle = '#2B1D20';
    ctx.stroke();
  }
}

function formatLocalClock(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function PhaseZeroShell() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [activeTab, setActiveTab] = useState<DockTab | null>(null);
  const [zoom, setZoom] = useState<IntegerZoom>(2);
  const [clock, setClock] = useState<string>('--:--');

  useEffect(() => {
    const updateClock = () => setClock(formatLocalClock(new Date()));
    updateClock();
    const timer = window.setInterval(updateClock, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const render = () => {
      const dpr = Math.max(1, Math.floor(window.devicePixelRatio || 1));
      const width = window.innerWidth;
      const height = window.innerHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;

      // Warm espresso backdrop
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.42,
        24,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.78,
      );
      grad.addColorStop(0, '#2C221E');
      grad.addColorStop(1, '#181210');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // 12x10 preview slice of the University Coffee Atrium (Ground z=0 + Mezzanine z=2)
      const cols = 12;
      const rows = 10;
      const camera: CameraState = {
        originX: Math.round(width / 2),
        originY: Math.round(height / 2 - ((cols + rows) * TILE_HEIGHT * zoom) / 4 + 16 * zoom),
        zoom,
      };

      // Ground Atrium courtyard (z = 0)
      for (let x = 0; x < cols; x++) {
        for (let y = 0; y < rows; y++) {
          const isCourtyard = x >= 4 && x <= 7 && y >= 4 && y <= 6;
          const isEspressoZone = x <= 3 && y >= 6;
          const isChecker = (x + y) % 2 === 0;
          let fill = isChecker ? '#8D6E57' : '#83654F';
          if (isCourtyard) fill = isChecker ? '#A79986' : '#9C8E7B';
          if (isEspressoZone) fill = isChecker ? '#5B9E8D' : '#518E7E';
          const isOuterEdge = x === cols - 1 || y === rows - 1;
          drawIsoTile(ctx, x, y, 0, camera, fill, '#2B1D20', isOuterEdge ? 0.5 : 0);
        }
      }

      // Staircase ramp (z = 0.5, 1.0, 1.5)
      for (let step = 0; step < 3; step++) {
        const z = (step + 1) * 0.5;
        drawIsoTile(ctx, 5, 3 - step, z, camera, '#C69968', '#2B1D20', 0.5);
        drawIsoTile(ctx, 6, 3 - step, z, camera, '#BC8F5E', '#2B1D20', 0.5);
      }

      // Mezzanine Study Loft (z = 2.0)
      for (let x = 0; x < 9; x++) {
        for (let y = 0; y < 3; y++) {
          const isChecker = (x + y) % 2 === 0;
          const fill = isChecker ? '#B8895A' : '#AC7E51';
          const isFrontEdge = y === 2 || x === 8;
          drawIsoTile(ctx, x, y, 2, camera, fill, '#2B1D20', isFrontEdge ? 0.45 : 0);
        }
      }

      // Centerpiece courtyard planter block (studio_64 plum outline)
      drawIsoTile(ctx, 5.5, 5, 0.4, camera, '#6A9E69', '#2B1D20', 0.4);
    };

    render();
    window.addEventListener('resize', render);
    return () => window.removeEventListener('resize', render);
  }, [zoom]);

  const selectedTab = DOCK_TABS.find((t) => t.id === activeTab) ?? null;

  return (
    <main className="relative h-full w-full overflow-hidden">
      {/* Full-bleed isometric Canvas2D surface (85%+ unobstructed at rest) */}
      <canvas
        ref={canvasRef}
        aria-label="Little Planet University Coffee Atrium isometric canvas preview"
        className="lp-canvas fixed inset-0 h-full w-full"
      />

      {/* Top Floating Bar — 2 slim warm espresso-glass pills */}
      <header
        className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-2 px-4"
        style={{ paddingTop: 'calc(var(--safe-top) + 12px)' }}
      >
        <button
          type="button"
          onClick={() => setActiveTab((prev) => (prev === 'world' ? null : 'world'))}
          className="lp-glass-pill pointer-events-auto inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-xs font-medium tracking-tight shadow-lg"
        >
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-full bg-[#D89B62]"
          />
          <span>Atrium</span>
          <span aria-hidden="true" className="text-[10px] opacity-65">
            ▾
          </span>
        </button>

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setZoom((z) => (z >= 4 ? 2 : ((z + 1) as IntegerZoom)))}
            className="lp-glass-pill lp-tabular inline-flex items-center rounded-full px-2.5 py-2 font-mono text-[11px] font-medium shadow-lg"
            title="Toggle integer pixel zoom"
          >
            {zoom}×
          </button>

          <div className="lp-glass-pill inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-xs font-medium shadow-lg">
            <span className="lp-tabular font-mono text-[11px] opacity-90">{clock}</span>
            <span aria-hidden="true" className="opacity-35">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11px]">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[#5B9E8D]"
              />
              <span className="opacity-85">Phase 0</span>
            </span>
          </div>
        </div>
      </header>

      {/* Optional Warm Linen / Night Espresso Life-Module Sheet */}
      {selectedTab && (
        <section
          role="dialog"
          aria-label={selectedTab.title}
          className="lp-sheet fixed inset-x-3 z-30 mx-auto max-w-md rounded-3xl p-5 shadow-2xl transition-all"
          style={{ bottom: 'calc(var(--safe-bottom) + 78px)' }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--lp-sheet-muted)]">
                {selectedTab.eyebrow}
              </p>
              <h2 className="mt-0.5 text-base font-semibold tracking-tight">
                {selectedTab.title}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab(null)}
              aria-label="Close sheet"
              className="rounded-full px-2.5 py-1 text-xs font-medium text-[var(--lp-sheet-muted)] hover:bg-black/5 dark:hover:bg-white/10"
            >
              Done
            </button>
          </div>

          <p className="mt-2 text-sm leading-relaxed text-[var(--lp-sheet-muted)]">
            {selectedTab.summary}
          </p>

          <ul className="mt-3.5 space-y-2">
            {selectedTab.items.map((item) => (
              <li
                key={item.label}
                className="lp-sheet-card flex items-center justify-between rounded-2xl px-3.5 py-2.5 text-sm"
              >
                <span className="font-medium">{item.label}</span>
                <span className="lp-tabular font-mono text-[11px] text-[var(--lp-sheet-muted)]">
                  {item.meta}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Slim Floating Bottom Dock (5 tabs, safe-area bottom) */}
      <nav
        aria-label="Primary navigation"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-4"
        style={{ paddingBottom: 'calc(var(--safe-bottom) + 12px)' }}
      >
        <div className="lp-glass-pill pointer-events-auto flex w-full max-w-md items-center justify-between rounded-full px-2 py-1.5 shadow-2xl">
          {DOCK_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab((prev) => (prev === tab.id ? null : tab.id))}
                className={`flex-1 rounded-full px-2 py-2 text-center text-xs font-medium transition-colors ${
                  isActive
                    ? 'bg-[#5B9E8D] text-[#FAF5EE]'
                    : 'text-[#FAF5EE]/80 hover:text-[#FAF5EE]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </nav>
    </main>
  );
}
