interface IconProps {
  size?: number;
  className?: string;
}

/** Cozy heart-with-sparkle icon for the primary Kiss action and mood boost badge. */
export function KissHeartIcon({ size = 16, className = '' }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 ${className}`.trim()}
    >
      <path
        d="M12 20.4c-.35 0-.7-.13-.97-.38C6.6 15.96 3.5 13.05 3.5 9.2c0-2.76 2.13-4.95 4.8-4.95 1.54 0 2.98.76 3.7 1.97.72-1.21 2.16-1.97 3.7-1.97 2.67 0 4.8 2.19 4.8 4.95 0 3.85-3.1 6.76-7.53 10.82-.27.25-.62.38-.97.38Z"
        fill="currentColor"
        fillOpacity="0.92"
      />
      <path
        d="M18.9 3.1 19.45 4.55 20.9 5.1 19.45 5.65 18.9 7.1 18.35 5.65 16.9 5.1 18.35 4.55 18.9 3.1Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Compact silhouette icon for the secondary Profile action. */
export function ProfileUserIcon({ size = 15, className = '' }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`.trim()}
    >
      <circle cx="12" cy="8.2" r="3.8" />
      <path d="M5.2 19.5a6.8 6.8 0 0 1 13.6 0" />
    </svg>
  );
}

/** Warm four-point sparkle icon for the floating mood-boost toast. */
export function MoodSparkleIcon({ size = 15, className = '' }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 ${className}`.trim()}
    >
      <path
        d="M12 2.5 14.3 9.7 21.5 12 14.3 14.3 12 21.5 9.7 14.3 2.5 12 9.7 9.7 12 2.5Z"
        fill="currentColor"
      />
    </svg>
  );
}
