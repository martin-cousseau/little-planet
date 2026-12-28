'use client';

import { useId } from 'react';

export interface SunlitCoinIconProps {
  size?: number;
  className?: string;
}

/**
 * Bespoke embossed Sunlit Coin inline SVG emblem.
 * Warm layered gold rim, recessed face, eight-ray sun motif, and upper-left specular gleam.
 * Uses unique per-instance gradient IDs so multiple coins can coexist without collisions.
 */
export function SunlitCoinIcon({ size = 24, className }: SunlitCoinIconProps) {
  const uid = useId();
  const rimId = `${uid}-rim`;
  const faceId = `${uid}-face`;
  const sunId = `${uid}-sun`;
  const sheenId = `${uid}-sheen`;

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      className={className ? `shrink-0 ${className}` : 'shrink-0'}
    >
      <defs>
        <linearGradient id={rimId} x1="6" y1="4" x2="34" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFF3BA" />
          <stop offset="32%" stopColor="#FFDA73" />
          <stop offset="72%" stopColor="#D88A25" />
          <stop offset="100%" stopColor="#91501C" />
        </linearGradient>

        <radialGradient
          id={faceId}
          cx="15"
          cy="13"
          r="18"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFF3BA" />
          <stop offset="30%" stopColor="#FFDA73" />
          <stop offset="70%" stopColor="#F6B942" />
          <stop offset="100%" stopColor="#D88A25" />
        </radialGradient>

        <linearGradient id={sunId} x1="14" y1="11" x2="27" y2="29" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFF7D6" />
          <stop offset="48%" stopColor="#FFDF85" />
          <stop offset="100%" stopColor="#E1962B" />
        </linearGradient>

        <linearGradient id={sheenId} x1="8" y1="7" x2="21" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFDF0" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#FFF3BA" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Lower coin edge for subtle minted thickness */}
      <circle cx="20" cy="21.1" r="17.4" fill="#91501C" />

      {/* Outer beveled warm gold rim */}
      <circle cx="20" cy="19.5" r="17.4" fill={`url(#${rimId})`} />

      {/* Crisp raised upper-left bevel catchlight */}
      <circle
        cx="20"
        cy="19.5"
        r="16.5"
        stroke="#FFF3BA"
        strokeOpacity="0.48"
        strokeWidth="0.9"
      />

      {/* Recessed inner coin face */}
      <circle cx="20" cy="19.5" r="14.1" fill={`url(#${faceId})`} />

      {/* Engraved inner bevel shadow & concentric framing ring */}
      <circle
        cx="20"
        cy="19.5"
        r="14.1"
        stroke="#A45D20"
        strokeOpacity="0.45"
        strokeWidth="1"
      />
      <circle
        cx="20"
        cy="19.5"
        r="12.2"
        stroke="#A45D20"
        strokeOpacity="0.34"
        strokeWidth="0.85"
      />

      {/* Subtle engraved compass beads visible at larger sizes */}
      <circle cx="20" cy="7.3" r="0.7" fill="#A45D20" fillOpacity="0.45" />
      <circle cx="32.2" cy="19.5" r="0.7" fill="#A45D20" fillOpacity="0.45" />
      <circle cx="20" cy="31.7" r="0.7" fill="#A45D20" fillOpacity="0.45" />
      <circle cx="7.8" cy="19.5" r="0.7" fill="#A45D20" fillOpacity="0.45" />

      {/* Embossed sun drop shadow (offset down-right for tactile relief) */}
      <g transform="translate(0.65 0.9)" fill="#91501C" fillOpacity="0.52">
        <path d="M20 9.6 L21.45 14.2 L18.55 14.2 Z" />
        <path d="M20 29.4 L21.45 24.8 L18.55 24.8 Z" />
        <path d="M10.1 19.5 L14.7 18.05 L14.7 20.95 Z" />
        <path d="M29.9 19.5 L25.3 18.05 L25.3 20.95 Z" />
        <path d="M13.2 12.7 L17.05 14.75 L15.25 16.55 Z" />
        <path d="M26.8 12.7 L24.75 16.55 L22.95 14.75 Z" />
        <path d="M13.2 26.3 L15.25 22.45 L17.05 24.25 Z" />
        <path d="M26.8 26.3 L22.95 24.25 L24.75 22.45 Z" />
        <circle cx="20" cy="19.5" r="4.35" />
      </g>

      {/* Embossed eight-ray sun motif */}
      <g fill={`url(#${sunId})`} stroke="#A45D20" strokeOpacity="0.42" strokeWidth="0.55" strokeLinejoin="round">
        <path d="M20 9.6 L21.45 14.2 L18.55 14.2 Z" />
        <path d="M20 29.4 L21.45 24.8 L18.55 24.8 Z" />
        <path d="M10.1 19.5 L14.7 18.05 L14.7 20.95 Z" />
        <path d="M29.9 19.5 L25.3 18.05 L25.3 20.95 Z" />
        <path d="M13.2 12.7 L17.05 14.75 L15.25 16.55 Z" />
        <path d="M26.8 12.7 L24.75 16.55 L22.95 14.75 Z" />
        <path d="M13.2 26.3 L15.25 22.45 L17.05 24.25 Z" />
        <path d="M26.8 26.3 L22.95 24.25 L24.75 22.45 Z" />
        <circle cx="20" cy="19.5" r="4.35" />
      </g>

      {/* Center sun highlight for crisp relief at small sizes */}
      <circle cx="18.9" cy="18.3" r="1.5" fill="#FFFDF0" fillOpacity="0.58" />

      {/* Restrained upper-left specular gleam arc */}
      <path
        d="M8.6 14.2 A12.8 12.8 0 0 1 20.4 6.7"
        stroke={`url(#${sheenId})`}
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}
