'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { GeoPoint } from '@/engine/globe';
import { newId } from '@/features/shared/sync';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import {
  SCHENGEN_OVERRIDES,
  TRAVEL_STATUSES,
  travelTripInputSchema,
  validateTravelTripDates,
  type SchengenOverride,
  type TravelStatus,
  type TravelTrip,
  type TravelTripInput,
  type TravelTripSummary,
} from './contracts';
import { COUNTRIES } from './countries';

export interface TripEditorProps {
  /** Null when creating a new trip; existing summary when editing. */
  trip: TravelTripSummary | null;
  today: string;
  initialCountryCode?: string | null;
  loadDetail?: (id: string, signal?: AbortSignal) => Promise<TravelTrip>;
  getGlobeCenter?: () => GeoPoint | null;
  onSaveCreate: (input: TravelTripInput, retryId: string) => Promise<TravelTrip | null>;
  onSaveUpdate: (
    target: { id: string; revision: number },
    input: TravelTripInput,
  ) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
  onCancel: () => void;
}

function parseCoordinateField(raw: string): { value: number | null; invalid: boolean } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { value: null, invalid: false };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return { value: null, invalid: true };
  return { value: parsed, invalid: false };
}

const STATUS_LABELS: Record<TravelStatus, string> = {
  planned: 'Planned',
  active: 'Active',
  completed: 'Completed',
};

const SCHENGEN_LABELS: Record<SchengenOverride, string> = {
  auto: 'Auto',
  include: 'Include',
  exclude: 'Exclude',
};

export function TripEditor({
  trip,
  today,
  initialCountryCode,
  loadDetail,
  getGlobeCenter,
  onSaveCreate,
  onSaveUpdate,
  onDirtyChange,
  onCancel,
}: TripEditorProps) {
  const keyboardInset = useVisualViewportInset();
  const isEditing = trip !== null;

  // Stable client-generated UUID so retrying a failed create remains idempotent (spec Section 8.5).
  const createIdRef = useRef<string>(newId());

  const [countrySearch, setCountrySearch] = useState('');
  const [countryCode, setCountryCode] = useState<string>(
    () => trip?.country_code ?? initialCountryCode?.toUpperCase() ?? 'FR',
  );
  const [city, setCity] = useState<string>(() => trip?.city ?? '');
  const [startDate, setStartDate] = useState<string>(() => trip?.start_date ?? today);
  const [endDate, setEndDate] = useState<string>(() => trip?.end_date ?? '');
  const [status, setStatus] = useState<TravelStatus>(() => trip?.status ?? 'completed');
  const [latText, setLatText] = useState<string>(() =>
    trip?.lat !== null && trip?.lat !== undefined ? String(trip.lat) : '',
  );
  const [lngText, setLngText] = useState<string>(() =>
    trip?.lng !== null && trip?.lng !== undefined ? String(trip.lng) : '',
  );
  const [notes, setNotes] = useState<string>('');
  const [notesEdited, setNotesEdited] = useState(false);
  const [initialLoadedNotes, setInitialLoadedNotes] = useState<string>('');
  const [loadingNotes, setLoadingNotes] = useState<boolean>(() => Boolean(trip && loadDetail));
  const [schengenOverride, setSchengenOverride] = useState<SchengenOverride>(
    () => trip?.schengen_override ?? 'auto',
  );

  const [submitting, setSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Load existing notes on demand when editing an existing stay.
  useEffect(() => {
    if (!trip || !loadDetail) return;
    const controller = new AbortController();
    let active = true;

    loadDetail(trip.id, controller.signal)
      .then((detail) => {
        if (!active || controller.signal.aborted) return;
        const loaded = detail.notes ?? '';
        setInitialLoadedNotes(loaded);
        setNotes((prev) => (notesEdited ? prev : loaded));
      })
      .catch(() => {
        // Keep editor usable even if optional notes could not be loaded.
      })
      .finally(() => {
        if (active) setLoadingNotes(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.id, loadDetail]);

  const isDirty = useMemo(() => {
    if (!trip) {
      return (
        city.trim().length > 0 ||
        endDate.trim().length > 0 ||
        latText.trim().length > 0 ||
        lngText.trim().length > 0 ||
        notes.length > 0 ||
        schengenOverride !== 'auto' ||
        startDate !== today
      );
    }
    return (
      countryCode !== trip.country_code ||
      city.trim() !== (trip.city ?? '') ||
      startDate !== trip.start_date ||
      endDate !== (trip.end_date ?? '') ||
      status !== trip.status ||
      latText.trim() !== (trip.lat !== null ? String(trip.lat) : '') ||
      lngText.trim() !== (trip.lng !== null ? String(trip.lng) : '') ||
      schengenOverride !== trip.schengen_override ||
      notes !== initialLoadedNotes
    );
  }, [
    trip,
    countryCode,
    city,
    startDate,
    endDate,
    status,
    latText,
    lngText,
    schengenOverride,
    notes,
    initialLoadedNotes,
    today,
  ]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const filteredCountries = useMemo(() => {
    const query = countrySearch.trim().toLowerCase();
    if (!query) return COUNTRIES;
    const matches = COUNTRIES.filter(
      (entry) =>
        entry.name.toLowerCase().includes(query) ||
        entry.alpha2.toLowerCase().includes(query) ||
        entry.alpha3.toLowerCase().includes(query),
    );
    // Keep the currently selected country present in the select so selection never jumps unexpectedly.
    if (!matches.some((entry) => entry.alpha2 === countryCode)) {
      const selected = COUNTRIES.find((entry) => entry.alpha2 === countryCode);
      if (selected) return [selected, ...matches];
    }
    return matches;
  }, [countrySearch, countryCode]);

  const dateWarnings = useMemo(() => {
    if (!startDate) return [];
    try {
      return validateTravelTripDates(
        {
          start_date: startDate,
          end_date: endDate.trim() || null,
          status,
        },
        today,
      ).warnings;
    } catch {
      return [];
    }
  }, [startDate, endDate, status, today]);

  const handleRequestCancel = () => {
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onDirtyChange?.(false);
    onCancel();
  };

  const handleUseGlobeCenter = () => {
    const center = getGlobeCenter?.();
    if (!center) return;
    setLatText(center.lat.toFixed(4));
    setLngText(center.lng.toFixed(4));
    setFieldError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFieldError(null);

    const latParsed = parseCoordinateField(latText);
    const lngParsed = parseCoordinateField(lngText);
    if (latParsed.invalid || lngParsed.invalid) {
      setFieldError('Coordinates must be valid numeric latitude and longitude values.');
      return;
    }

    const candidate: TravelTripInput = {
      country_code: countryCode.trim().toUpperCase(),
      city: city.trim().length > 0 ? city.trim() : null,
      lat: latParsed.value,
      lng: lngParsed.value,
      start_date: startDate.trim(),
      end_date: endDate.trim().length > 0 ? endDate.trim() : null,
      status,
      notes: notes.length > 0 ? notes : null,
      schengen_override: schengenOverride,
    };

    const parsed = travelTripInputSchema.safeParse(candidate);
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'Please check the trip fields.');
      return;
    }

    const dateValidation = validateTravelTripDates(parsed.data, today);
    if (!dateValidation.valid) {
      setFieldError(dateValidation.errors[0]?.message ?? 'Please check the trip dates.');
      return;
    }

    setSubmitting(true);
    try {
      if (trip) {
        const ok = await onSaveUpdate(
          { id: trip.id, revision: trip.revision },
          parsed.data,
        );
        if (ok) {
          onDirtyChange?.(false);
        }
      } else {
        const created = await onSaveCreate(parsed.data, createIdRef.current);
        if (created) {
          onDirtyChange?.(false);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass =
    'mt-1.5 block min-h-11 w-full rounded-xl border border-white/16 bg-[#0b1121] px-3.5 text-[16px] text-[var(--travel-ink)] placeholder:text-[var(--travel-muted)]/60 focus:border-[var(--travel-sage)] focus:outline-none';

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      noValidate
      aria-label={isEditing ? 'Edit trip' : 'Add trip'}
      data-testid="travel-trip-editor"
      className="flex h-full min-h-0 flex-col"
      style={keyboardInset > 0 ? { paddingBottom: `${keyboardInset}px` } : undefined}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-5 pb-3 pt-4">
        <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-[var(--travel-ink)]">
          {isEditing ? 'Edit trip' : 'Add trip'}
        </h2>
        <button
          type="button"
          onClick={handleRequestCancel}
          className="inline-flex min-h-11 items-center rounded-full border border-white/15 bg-white/6 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/12"
        >
          Cancel
        </button>
      </div>

      {confirmDiscard && (
        <div
          role="alert"
          className="mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--travel-honey)]/45 bg-[var(--travel-honey)]/12 px-3.5 py-2.5 text-[12px]"
        >
          <span className="font-medium text-[var(--travel-ink)]">
            Discard unsaved changes?
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmDiscard(false)}
              className="min-h-9 rounded-full border border-white/16 px-3 font-semibold text-[var(--travel-ink)]"
            >
              Keep editing
            </button>
            <button
              type="button"
              onClick={() => {
                onDirtyChange?.(false);
                onCancel();
              }}
              className="min-h-9 rounded-full bg-[#d9705f] px-3 font-semibold text-[#230e0b]"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4">
        {/* Country filter + selector (never auto-focused) */}
        <div>
          <label className="block text-[12px] font-semibold text-[var(--travel-muted)]">
            Filter countries
            <input
              type="text"
              aria-label="Filter countries"
              value={countrySearch}
              onChange={(event) => setCountrySearch(event.target.value)}
              placeholder="Type a country name or ISO code…"
              className={inputClass}
            />
          </label>

          <label className="mt-3 block text-[12px] font-semibold text-[var(--travel-muted)]">
            Country
            <select
              aria-label="Country"
              required
              value={countryCode}
              onChange={(event) => {
                setCountryCode(event.target.value);
                setFieldError(null);
              }}
              className={inputClass}
            >
              {filteredCountries.map((entry) => (
                <option key={entry.alpha2} value={entry.alpha2}>
                  {entry.name} ({entry.alpha2})
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* City */}
        <label className="block text-[12px] font-semibold text-[var(--travel-muted)]">
          City <span className="font-normal">(optional)</span>
          <input
            type="text"
            aria-label="City"
            value={city}
            onChange={(event) => {
              setCity(event.target.value);
              setFieldError(null);
            }}
            placeholder="e.g., Harbor North"
            className={inputClass}
          />
        </label>

        {/* Status */}
        <div role="group" aria-label="Status">
          <p className="text-[12px] font-semibold text-[var(--travel-muted)]">Status</p>
          <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-2xl bg-white/8 p-1">
            {TRAVEL_STATUSES.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={status === option}
                onClick={() => {
                  setStatus(option);
                  setFieldError(null);
                }}
                className={`min-h-11 rounded-xl text-[13px] font-semibold transition-colors ${
                  status === option
                    ? 'bg-[var(--travel-ink)] text-[#070a14]'
                    : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
                }`}
              >
                {STATUS_LABELS[option]}
              </button>
            ))}
          </div>
        </div>

        {/* Dates */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block min-w-0 text-[12px] font-semibold text-[var(--travel-muted)]">
            Arrival
            <input
              type="date"
              aria-label="Arrival"
              required
              value={startDate}
              onChange={(event) => {
                setStartDate(event.target.value);
                setFieldError(null);
              }}
              className={`${inputClass} lp-tabular font-mono`}
            />
          </label>

          <label className="block min-w-0 text-[12px] font-semibold text-[var(--travel-muted)]">
            Departure{' '}
            <span className="font-normal">
              {status === 'completed' ? '(required)' : '(optional)'}
            </span>
            <input
              type="date"
              aria-label="Departure"
              required={status === 'completed'}
              value={endDate}
              onChange={(event) => {
                setEndDate(event.target.value);
                setFieldError(null);
              }}
              className={`${inputClass} lp-tabular font-mono`}
            />
          </label>
        </div>

        {dateWarnings.length > 0 && (
          <p
            role="status"
            className="rounded-xl border border-[var(--travel-honey)]/40 bg-[var(--travel-honey)]/10 px-3 py-2 text-[12px] text-[var(--travel-honey)]"
          >
            {dateWarnings[0]!.message}
          </p>
        )}

        {/* Optional advanced coordinates */}
        <details
          open={latText.length > 0 || lngText.length > 0}
          className="rounded-2xl border border-white/12 bg-white/4 px-3.5 py-2.5"
        >
          <summary className="cursor-pointer py-1 text-[13px] font-semibold text-[var(--travel-ink)]">
            Coordinates (optional)
          </summary>

          <div className="mt-3 space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[12px] font-semibold text-[var(--travel-muted)]">
                Latitude
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  aria-label="Latitude"
                  value={latText}
                  onChange={(event) => {
                    setLatText(event.target.value);
                    setFieldError(null);
                  }}
                  placeholder="-90 to 90"
                  className={`${inputClass} lp-tabular font-mono`}
                />
              </label>

              <label className="block text-[12px] font-semibold text-[var(--travel-muted)]">
                Longitude
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  aria-label="Longitude"
                  value={lngText}
                  onChange={(event) => {
                    setLngText(event.target.value);
                    setFieldError(null);
                  }}
                  placeholder="-180 to 180"
                  className={`${inputClass} lp-tabular font-mono`}
                />
              </label>
            </div>

            {getGlobeCenter && (
              <button
                type="button"
                onClick={handleUseGlobeCenter}
                className="inline-flex min-h-10 items-center rounded-full border border-white/16 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/10"
              >
                Use globe center
              </button>
            )}
          </div>
        </details>

        {/* Schengen override */}
        <div role="group" aria-label="Schengen counting">
          <p className="text-[12px] font-semibold text-[var(--travel-muted)]">
            Schengen counting
          </p>
          <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-2xl bg-white/8 p-1">
            {SCHENGEN_OVERRIDES.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={schengenOverride === option}
                onClick={() => setSchengenOverride(option)}
                className={`min-h-11 rounded-xl text-[13px] font-semibold transition-colors ${
                  schengenOverride === option
                    ? 'bg-[var(--travel-ink)] text-[#070a14]'
                    : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
                }`}
              >
                {SCHENGEN_LABELS[option]}
              </button>
            ))}
          </div>
        </div>

        {/* Notes */}
        <label className="block text-[12px] font-semibold text-[var(--travel-muted)]">
          Notes{' '}
          <span className="font-normal">
            {loadingNotes ? '(loading…)' : '(optional)'}
          </span>
          <textarea
            aria-label="Notes"
            rows={4}
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value);
              setNotesEdited(true);
            }}
            placeholder="Private notes for this stay…"
            className={`${inputClass} min-h-[104px] py-2.5 leading-relaxed`}
          />
        </label>

        {fieldError && (
          <p
            role="alert"
            data-testid="travel-editor-error"
            className="rounded-xl border border-[#d9705f]/45 bg-[#d9705f]/14 px-3.5 py-2.5 text-[13px] text-[#f5b4aa]"
          >
            {fieldError}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-white/10 px-5 pb-[max(16px,var(--safe-bottom))] pt-3">
        <button
          type="button"
          disabled={submitting}
          onClick={handleRequestCancel}
          className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/18 bg-white/6 px-5 text-[13px] font-semibold text-[var(--travel-ink)] hover:bg-white/12 disabled:opacity-45"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-sage)] px-6 text-[13px] font-semibold text-[#061816] transition-opacity hover:opacity-90 disabled:opacity-45"
        >
          {submitting ? 'Saving…' : isEditing ? 'Save changes' : 'Save trip'}
        </button>
      </div>
    </form>
  );
}
