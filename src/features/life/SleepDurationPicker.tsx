'use client';

import { QUIET } from '../shared/ui';
import { WheelPicker } from '../shared/WheelPicker';
import {
  decodeSleepDuration,
  encodeSleepDuration,
  formatSleepDuration,
  MAX_SLEEP_HOURS,
  MAX_SLEEP_MINUTES,
  MIN_SLEEP_HOURS,
  MIN_SLEEP_MINUTES,
} from './sleepDuration';

export interface SleepDurationPickerProps {
  /** Stored decimal hours (`null` when unset). Preserved untouched until the user interacts. */
  value: number | null;
  onChange: (sleepHours: number | null) => void;
}

/**
 * Dual scroll-wheel sleep duration picker (0–12 h, 0–59 min).
 * - When `value` is `null`, displays "Not set" and does not write a value until a wheel is moved or activated.
 * - When `value` exceeds 12 h 59 min, displays the saved duration in a caption and starts the wheels at 12 h 59 min
 *   without rewriting the stored value until the user changes a wheel.
 */
export function SleepDurationPicker({ value, onChange }: SleepDurationPickerProps) {
  const decoded = decodeSleepDuration(value);
  const isUnset = decoded === null;
  const isOverMax = decoded?.isOverMax ?? false;
  const displayHours = decoded?.hours ?? 0;
  const displayMinutes = decoded?.minutes ?? 0;
  const savedLabel = value !== null && Number.isFinite(value) ? formatSleepDuration(value) : null;

  return (
    <div className="space-y-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <p
          data-testid="sleep-duration-summary"
          className={`lp-tabular min-w-0 text-xs ${
            isUnset
              ? QUIET
              : isOverMax
                ? 'font-medium text-[var(--lp-accent-honey)]'
                : 'font-semibold text-[var(--lp-glass-ink)]'
          }`}
        >
          {isUnset ? 'Not set' : isOverMax ? `Saved: ${savedLabel}` : savedLabel}
        </p>
        {!isUnset && (
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label="Clear sleep"
            className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-[var(--lp-glass-border)] px-3 text-xs font-semibold text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-8"
          >
            Clear
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <WheelPicker
          label="Sleep hours"
          caption="Hours"
          min={MIN_SLEEP_HOURS}
          max={MAX_SLEEP_HOURS}
          value={displayHours}
          muted={isUnset}
          commitOnActivate={isUnset || isOverMax}
          commitDisplayedOnKey={isUnset}
          formatValue={(hours) => `${hours} h`}
          formatAriaValueText={(hours) =>
            isUnset
              ? 'Not set'
              : isOverMax
                ? `Saved ${savedLabel}, wheel at ${hours} ${hours === 1 ? 'hour' : 'hours'}`
                : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
          }
          onChange={(nextHours) => onChange(encodeSleepDuration(nextHours, displayMinutes))}
        />
        <WheelPicker
          label="Sleep minutes"
          caption="Minutes"
          min={MIN_SLEEP_MINUTES}
          max={MAX_SLEEP_MINUTES}
          value={displayMinutes}
          muted={isUnset}
          commitOnActivate={isUnset || isOverMax}
          commitDisplayedOnKey={isUnset}
          formatValue={(minutes) => `${String(minutes).padStart(2, '0')} min`}
          formatAriaValueText={(minutes) =>
            isUnset
              ? 'Not set'
              : isOverMax
                ? `Saved ${savedLabel}, wheel at ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
                : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
          }
          onChange={(nextMinutes) => onChange(encodeSleepDuration(displayHours, nextMinutes))}
        />
      </div>
    </div>
  );
}
