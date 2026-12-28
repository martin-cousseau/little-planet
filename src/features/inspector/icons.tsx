import type { ReactNode } from 'react';

// Paths from Lucide, https://lucide.dev
// ISC License, Copyright (c) Lucide Icons and Contributors

export interface InspectorIconProps {
  size?: number;
}

/** The drawn line in CSS pixels, the same as the HUD and the life modules. */
const LINE_PX = 1.3;

function icon(children: ReactNode) {
  return function InspectorIcon({ size = 16 }: InspectorIconProps) {
    return (
      <svg
        aria-hidden="true"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        className="shrink-0"
        stroke="currentColor"
        strokeWidth={(LINE_PX * 24) / size}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    );
  };
}

export const BoltIcon = icon(
  <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />,
);
export const BedIcon = icon(<path d="M2 4v16M2 8h18a2 2 0 0 1 2 2v10M2 17h20M6 8v9" />);
export const DropletIcon = icon(
  <path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z" />,
);
export const NoteIcon = icon(
  <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M16 13H8M16 17H8M10 9H8" />,
);
