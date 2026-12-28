'use client';

import './reaper.css';

import { createPortal } from 'react-dom';
import type { PetDeathStage } from './petDeath';

/** Full-screen dark storm vignette during any pet's tragic death sequence. */
export function ReaperStormVignette({ stage }: { stage: PetDeathStage | null }) {
  if (!stage || stage === 'alive' || stage === 'gone' || typeof document === 'undefined') {
    return null;
  }
  return createPortal(
    <div
      aria-hidden="true"
      data-testid="reaper-storm-vignette"
      data-stage={stage}
      className="lp-reaper-vignette"
    />,
    document.body,
  );
}

/** Crisp pixel-art jagged sky lightning bolt striking down onto the pet. */
function PixelLightningBolt() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 36 160"
      shapeRendering="crispEdges"
      className="lp-reaper-bolt pointer-events-none absolute"
      style={{ width: 96, height: 420, left: -48, top: -416 }}
    >
      {/* Electric cyan outer glow */}
      <path
        fill="#38f6ff"
        d="M17 0h4v18h-2v12h4v16h-3v14h5v16h-4v14h4v16h-4v14h3v16h-4v14h-4v-14h-2v-16h4v-14h-4v-16h3v-14h-4v-16h4v-14h-3v-16h3V18h-2z"
      />
      {/* Branching cyan pixel forks */}
      <path
        fill="#00d4ff"
        d="M22 46h4v4h3v4h3v4h-4v-3h-3v-4h-3z M12 74h-4v4h-3v4h-3v4h4v-3h3v-4h3z M21 106h4v4h3v4h-4v-3h-3z"
      />
      {/* Blinding white pixel core */}
      <path
        fill="#ffffff"
        d="M18 0h2v18h-2v12h3v16h-3v14h4v16h-4v14h3v16h-3v14h2v16h-3v14h-2v-14h1v-16h2v-14h-2v-16h2v-14h-3v-16h3v-14h-2v-16h2V18h-1z"
      />
    </svg>
  );
}

/** Charred scorch mark & rising ash smoke puffs on the ground. */
function ScorchAndSmoke({ showSmoke }: { showSmoke: boolean }) {
  return (
    <>
      <svg
        aria-hidden="true"
        viewBox="0 0 32 14"
        shapeRendering="crispEdges"
        className="pointer-events-none absolute"
        style={{ width: 68, height: 30, left: -34, top: -12 }}
      >
        <path fill="#140c0a" opacity="0.72" d="M8 2h16v2h4v2h2v2h-2v2h-4v2H8v-2H4V8H2V6h2V4h4z" />
        <path fill="#291713" opacity="0.82" d="M11 4h10v2h3v2h-3v2H11V8H8V6h3z" />
        <path fill="#38f6ff" opacity="0.35" d="M14 6h4v2h-4z" />
      </svg>
      {showSmoke && (
        <svg
          aria-hidden="true"
          viewBox="0 0 32 24"
          shapeRendering="crispEdges"
          className="pointer-events-none absolute"
          style={{ width: 72, height: 54, left: -36, top: -54 }}
        >
          <g className="lp-reaper-smoke-1">
            <path fill="#64748b" d="M7 14h4v2h2v3H5v-3h2z" />
            <path fill="#94a3b8" d="M8 15h3v2H8z" />
          </g>
          <g className="lp-reaper-smoke-2">
            <path fill="#475569" d="M15 11h5v2h2v4h-9v-4h2z" />
            <path fill="#cbd5e1" d="M16 12h3v2h-3z" />
          </g>
          <g className="lp-reaper-smoke-3">
            <path fill="#64748b" d="M22 15h4v2h2v3h-8v-3h2z" />
            <path fill="#94a3b8" d="M23 16h2v2h-2z" />
          </g>
        </svg>
      )}
    </>
  );
}

/** Swirling fiery orange/crimson pixel-art underworld hell portal. */
function PixelHellPortal({ closing }: { closing: boolean }) {
  const animClass = closing ? 'lp-reaper-portal-close' : 'lp-reaper-portal-open';
  return (
    <div
      aria-hidden="true"
      className={'pointer-events-none absolute ' + animClass}
      style={{ width: 108, height: 48, left: -54, top: -20 }}
    >
      <svg viewBox="0 0 44 20" shapeRendering="crispEdges" className="block h-full w-full">
        {/* Obsidian rim */}
        <path fill="#180708" d="M10 1h24v2h6v3h3v8h-3v3h-6v2H10v-2H4v-3H1V6h3V3h6z" />
        {/* Deep crimson ring */}
        <path fill="#991b1b" d="M11 3h22v2h5v3h2v4h-2v3h-5v2H11v-2H6v-3H4V8h2V5h5z" />
        {/* Blazing orange swirl */}
        <path fill="#f97316" d="M13 5h18v2h4v6h-4v2H13v-2H9V7h4z" />
        {/* Molten gold core */}
        <path fill="#fde047" d="M16 7h12v2h2v2h-2v2H16v-2h-2V9h2z" />
        {/* White-hot center */}
        <path fill="#fffbeb" d="M19 9h6v2h-6z" />
        {/* Swirl accent pixels */}
        <path fill="#ef4444" d="M8 9h2v2H8z M34 9h2v2h-2z M20 4h4v1h-4z M20 15h4v1h-4z" />
      </svg>
    </div>
  );
}

/** Hooded pixel-art Grim Reaper with glowing skull eyes and curved pixel scythe. */
function PixelGrimReaper({ descending }: { descending: boolean }) {
  const animClass = descending ? 'lp-reaper-figure-descend' : 'lp-reaper-figure';
  return (
    <div
      aria-hidden="true"
      className={'pointer-events-none absolute ' + animClass}
      style={{ width: 92, height: 108, left: -12, top: -98 }}
    >
      <svg viewBox="0 0 32 36" shapeRendering="crispEdges" className="block h-full w-full">
        {/* Scythe group — raises and sweeps dramatically */}
        <g className="lp-reaper-scythe">
          {/* Dark ash wood staff */}
          <path fill="#3b2618" d="M23 5h2v28h-2z" />
          <path fill="#5c3d28" d="M23 5h1v28h-1z" />
          {/* Curved gleaming steel scythe blade */}
          <path fill="#94a3b8" d="M9 4h14v2H13v2h-3v2H8V6h1z" />
          <path fill="#e2e8f0" d="M11 4h12v1H13v1h-3v2H9V6h2z" />
          {/* Crimson edge glint */}
          <path fill="#ef4444" d="M8 8h2v2H8z M10 6h2v1h-2z" />
        </g>

        {/* Tattered obsidian cloak & hood */}
        <path
          fill="#120e1a"
          d="M11 4h8v2h2v4h1v4h2v13h-2v4h-2v-3h-2v4h-3v-3h-2v4h-3v-4H8v2H6V15h2v-4h1V6h2z"
        />
        {/* Cloak purple-charcoal folds */}
        <path
          fill="#241c33"
          d="M12 5h6v2h2v4h-1v-3h-2V7h-4v1h-2v3h-1V7h2z M9 15h3v13H9z M17 16h3v11h-3z"
        />
        <path fill="#3a2e52" d="M10 16h1v10h-1z M18 17h1v9h-1z" />

        {/* Shadowed face cavity */}
        <path fill="#07050a" d="M11 8h8v7h-8z" />
        {/* Pale bone skull brow & jaw */}
        <path fill="#e5e0d8" d="M12 9h6v3h-1v2h-4v-2h-1z" />
        <path fill="#c4bdb2" d="M13 13h1v2h-1z M16 13h1v2h-1z" />
        {/* Glowing crimson/amber skull eyes */}
        <path fill="#ff3b30" d="M12 10h2v2h-2z M16 10h2v2h-2z" />
        <path fill="#ffb703" d="M13 10h1v1h-1z M17 10h1v1h-1z" />

        {/* Skeletal bony hands gripping the scythe */}
        <path fill="#e5e0d8" d="M21 17h3v2h-3z M21 21h3v2h-3z" />
      </svg>
    </div>
  );
}

/** Glowing little pixel pet soul escorted into the fiery hell portal. */
function PixelPetSoul() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 18"
      shapeRendering="crispEdges"
      className="lp-reaper-soul pointer-events-none absolute"
      style={{ width: 38, height: 42, left: -24, top: -48 }}
    >
      {/* Outer cyan-white aura */}
      <path fill="#bae6fd" opacity="0.72" d="M3 2h2v2h6V2h2v4h1v6h-2v2h-2v2H6v-2H4v-2H2V6h1z" />
      {/* Bright soul body with tiny ears */}
      <path fill="#f0f9ff" d="M4 3h1v2h6V3h1v3h1v5h-2v2H5v-2H3V6h1z" />
      {/* Cute little ghostly eyes */}
      <path fill="#0f172a" d="M5 7h2v2H5z M9 7h2v2H9z" />
    </svg>
  );
}

/** Rising fiery embers from the hell portal. */
function PixelEmbers() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 44 36"
      shapeRendering="crispEdges"
      className="pointer-events-none absolute"
      style={{ width: 100, height: 82, left: -50, top: -72 }}
    >
      <rect x="8" y="24" width="2" height="2" fill="#fde047" className="lp-reaper-ember-1" />
      <rect x="17" y="26" width="2" height="2" fill="#f97316" className="lp-reaper-ember-2" />
      <rect x="27" y="25" width="2" height="2" fill="#ef4444" className="lp-reaper-ember-3" />
      <rect x="35" y="23" width="2" height="2" fill="#fde047" className="lp-reaper-ember-4" />
    </svg>
  );
}

/**
 * Renders the 3-stage pixel-art death sequence at the pet's exact world position:
 * - Stage 1 (lightning): Sky lightning bolt + impact burst + scorch + smoke
 * - Stage 2 (reaper): Hooded Grim Reaper + sweeping scythe + opening hell portal
 * - Stage 3 (portal_descent): Pet soul & Reaper pulled into fiery hell portal + embers + snap shut
 */
export function PetReaperSequence({ stage }: { stage: PetDeathStage }) {
  if (stage === 'alive' || stage === 'gone') return null;
  const shakeClass = stage === 'lightning' ? ' lp-reaper-shake' : '';

  return (
    <span
      data-testid="pet-reaper-sequence"
      data-stage={stage}
      className={'pointer-events-none absolute left-0 top-0' + shakeClass}
    >
      {/* Ground layer: scorch mark (stages 1–2) & fiery hell portal (stages 2–3) */}
      {(stage === 'lightning' || stage === 'reaper') && (
        <ScorchAndSmoke showSmoke={stage === 'lightning'} />
      )}
      {(stage === 'reaper' || stage === 'portal_descent') && (
        <PixelHellPortal closing={stage === 'portal_descent'} />
      )}

      {/* Stage 1: Sky lightning strike & cyan impact flash */}
      {stage === 'lightning' && (
        <>
          <PixelLightningBolt />
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            shapeRendering="crispEdges"
            className="lp-reaper-impact pointer-events-none absolute"
            style={{ width: 64, height: 64, left: -32, top: -38 }}
          >
            <path fill="#38f6ff" d="M10 2h4v6h6v4h-6v6h-4v-6H4V8h6z" />
            <path fill="#ffffff" d="M11 6h2v4h4v2h-4v4h-2v-4H7v-2h4z" />
          </svg>
        </>
      )}

      {/* Stage 2 & 3: The Grim Reaper with scythe */}
      {(stage === 'reaper' || stage === 'portal_descent') && (
        <PixelGrimReaper descending={stage === 'portal_descent'} />
      )}

      {/* Stage 3: Glowing pet soul & rising fiery embers */}
      {stage === 'portal_descent' && (
        <>
          <PixelPetSoul />
          <PixelEmbers />
        </>
      )}
    </span>
  );
}
