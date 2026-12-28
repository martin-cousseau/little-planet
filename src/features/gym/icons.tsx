import type { ReactNode } from 'react';
import type { GiftKey } from './types';

interface IconProps {
  size?: number;
}

function Icon({ size = 20, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0"
      stroke="currentColor"
      strokeWidth={(1.7 * 24) / Math.max(size, 20)}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

const icon = (paths: string) =>
  function GymIcon(props: IconProps) {
    return (
      <Icon {...props}>
        <path d={paths} />
      </Icon>
    );
  };

export const BackIcon = icon('M15 5l-7 7 7 7');
export const CloseIcon = icon('M6 6l12 12M18 6L6 18');
export const CheckIcon = icon('M5 12.5l4.5 4.5L19 7.5');
export const PlusIcon = icon('M12 5v14M5 12h14');
export const MinusIcon = icon('M5 12h14');
export const UpIcon = icon('M6 15l6-6 6 6');
export const DownIcon = icon('M6 9l6 6 6-6');
export const TrashIcon = icon('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5');
export const PencilIcon = icon('M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1M14.5 6.5l3 3');
export const DumbbellIcon = icon('M9 12h6M6 7v10M9 7v10M15 7v10M18 7v10M6 7h3M6 17h3M15 7h3M15 17h3M3.5 10v4M20.5 10v4');
export const ListIcon = icon('M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01');
export const HistoryIcon = icon('M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5M12 8v4.5l3 1.8');
export const GiftIcon = icon('M4 12v8h16v-8M3 8h18v4H3zM12 8v12M12 8S11 3.5 8.2 3.5a2.2 2.2 0 0 0 0 4.5H12M12 8s1-4.5 3.8-4.5a2.2 2.2 0 0 1 0 4.5H12');
export const CloudIcon = icon('M7 18.5a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 18 11a3.8 3.8 0 0 1-.5 7.5z');
export const CloudOffIcon = icon('M3 3l18 18M8.8 5.7A6 6 0 0 1 18 11a3.8 3.8 0 0 1 2.4 5.9M17 18.5H7a4.5 4.5 0 0 1-.4-9');
export const PhoneIcon = icon('M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1M11 18h2');
export const SunIcon = icon('M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4');

/** A Sunlit Coin. */
export function CoinIcon({ size = 18 }: IconProps) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className="shrink-0">
      <circle cx="12" cy="12" r="10" fill="#F59E0B" />
      <circle cx="12" cy="12" r="7.4" fill="none" stroke="#7A4A06" strokeWidth="1.2" />
      <path
        d="M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6M12 6.4v1M12 16.6v1M6.4 12h1M16.6 12h1"
        fill="none"
        stroke="#7A4A06"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

const BRASS = '#F59E0B';
const BRASS_DARK = '#A8650A';
const LEAF = '#34D399';
const LEAF_DARK = '#1C8A63';
const CREAM = '#F6ECDD';
const WOOD = '#8A5A3C';
const WOOD_DARK = '#5E3B27';

const GIFT_ART: Record<GiftKey, ReactNode> = {
  golden_dumbbell_trophy: (
    <>
      <path d="M14 40h20v5H14z" fill={WOOD} />
      <path d="M18 35h12v5H18z" fill={WOOD_DARK} />
      <path d="M22 24h4v11h-4z" fill={BRASS_DARK} />
      <path d="M15 16h18v5H15z" fill={BRASS_DARK} />
      <rect x="10" y="9" width="6" height="19" rx="2" fill={BRASS} />
      <rect x="32" y="9" width="6" height="19" rx="2" fill={BRASS} />
      <rect x="5" y="13" width="5" height="11" rx="2" fill={BRASS_DARK} />
      <rect x="38" y="13" width="5" height="11" rx="2" fill={BRASS_DARK} />
    </>
  ),
  lush_monstera_plant: (
    <>
      <path d="M24 34V16M24 30L13 21M24 28l11-9" stroke={LEAF_DARK} strokeWidth="2" fill="none" />
      <path d="M24 4c7 3 8 10 0 16-8-6-7-13 0-16z" fill={LEAF} />
      <path d="M5 16c7-3 13 1 11 9-8 1-13-3-11-9z" fill={LEAF_DARK} />
      <path d="M43 13c-7-3-13 1-11 10 8 1 13-4 11-10z" fill={LEAF} />
      <path d="M24 8v10M8 18l7 6M40 16l-7 6" stroke="#14100E" strokeOpacity=".35" fill="none" />
      <path d="M14 32h20l-3 13H17z" fill={CREAM} />
      <path d="M13 31h22v4H13z" fill="#D9C7AE" />
    </>
  ),
  artisan_espresso_mug: (
    <>
      <path d="M33 21h4a6 6 0 0 1 0 12h-4" stroke="#D9C7AE" strokeWidth="3.5" fill="none" />
      <path d="M10 17h24v17a6 6 0 0 1-6 6H16a6 6 0 0 1-6-6z" fill={CREAM} />
      <path d="M10 28h24v6a6 6 0 0 1-6 6H16a6 6 0 0 1-6-6z" fill={BRASS} />
      <ellipse cx="22" cy="17" rx="12" ry="3.2" fill={WOOD_DARK} />
      <path d="M18 11c-2-2 2-3 0-6M26 11c-2-2 2-3 0-6" stroke={CREAM} strokeWidth="1.8" strokeLinecap="round" fill="none" />
      <path d="M8 42h28" stroke={WOOD} strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  deluxe_pet_treat_box: (
    <>
      <path d="M7 20h34v23H7z" fill={WOOD} />
      <path d="M5 14h38v8H5z" fill={BRASS} />
      <path d="M5 20h38v2H5z" fill={BRASS_DARK} />
      <g fill={CREAM}>
        <ellipse cx="24" cy="35.5" rx="5" ry="4" />
        <circle cx="17.5" cy="31" r="2.2" />
        <circle cx="22" cy="28" r="2.2" />
        <circle cx="26.5" cy="28" r="2.2" />
        <circle cx="30.5" cy="31" r="2.2" />
      </g>
      <path d="M15 14c0-6 6-7 9-1 3-6 9-5 9 1" stroke={LEAF} strokeWidth="2.4" fill="none" />
    </>
  ),
  warm_brass_kettlebell_lamp: (
    <>
      <path d="M24 3L8 22h32z" fill={BRASS} fillOpacity=".18" />
      <path d="M15 5h18l4 12H11z" fill={CREAM} />
      <path d="M11 17h26" stroke={BRASS} strokeWidth="2" />
      <path d="M24 17v6" stroke={BRASS_DARK} strokeWidth="2.4" />
      <path d="M18 31c-3-9 15-9 12 0" stroke={BRASS_DARK} strokeWidth="3.4" fill="none" />
      <path d="M14 38a10 9 0 1 1 20 0c0 3-2 6-4 6H18c-2 0-4-3-4-6z" fill={BRASS} />
      <path d="M18 37a6 5 0 0 1 4-4" stroke={CREAM} strokeWidth="1.8" strokeLinecap="round" fill="none" />
    </>
  ),
  sunlit_conservatory_hammock: (
    <>
      <circle cx="24" cy="12" r="6" fill={BRASS} />
      <path d="M24 2v2M14 12h2M32 12h2M17 5l1.4 1.4M31 5l-1.4 1.4" stroke={BRASS} strokeWidth="1.8" strokeLinecap="round" />
      <path d="M6 8v36M42 8v36" stroke={WOOD} strokeWidth="3.4" strokeLinecap="round" />
      <path d="M7 17l6 9M41 17l-6 9" stroke={CREAM} strokeWidth="1.6" />
      <path d="M11 25c6 8 20 8 26 0 1 14-27 14-26 0z" fill={LEAF} />
      <path d="M17 30l1 5M24 31v5M31 30l-1 5" stroke={LEAF_DARK} strokeWidth="2" />
    </>
  ),
};

/** A drawn room gift. Locked ones show as a dim silhouette. */
export function GiftArt({
  gift,
  size = 56,
  locked = false,
}: {
  gift: GiftKey;
  size?: number;
  locked?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={`shrink-0 ${locked ? 'opacity-35 grayscale' : ''}`}
    >
      {GIFT_ART[gift]}
    </svg>
  );
}
