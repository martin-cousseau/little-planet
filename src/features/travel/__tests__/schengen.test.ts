import { describe, expect, it } from 'vitest';
import {
  calculateSchengenSummary,
  DEFAULT_SCHENGEN_RULES,
  SCHENGEN_ESTIMATE_DISCLAIMER,
  SCHENGEN_ESTIMATE_LABEL,
  type SchengenRule,
} from '../schengen';
import { makeSyntheticUuid, makeTravelTripSummary } from './fixtures';

describe('schengen — 90/180 rolling presence counter', () => {
  it('includes exactly 180 calendar days in the rolling window and excludes day 181', () => {
    const asOf = '2026-06-30';
    // 2026-06-30 minus 179 days = 2026-01-02 (day 180 inclusive)
    // 2026-01-01 is day 181 (outside window)
    const boundaryTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'FR',
      start_date: '2026-01-01',
      end_date: '2026-01-02',
    });

    const summary = calculateSchengenSummary([boundaryTrip], asOf, DEFAULT_SCHENGEN_RULES);
    expect(summary.windowStart).toBe('2026-01-02');
    expect(summary.asOf).toBe(asOf);
    expect(summary.countedDays).toBe(1); // Only 2026-01-02 counts; 2026-01-01 (day 181) falls outside
    expect(summary.referenceLimit).toBe(90);
    expect(summary.referenceRemaining).toBe(89);
    expect(summary.estimated).toBe(true);
    expect(SCHENGEN_ESTIMATE_LABEL.toLowerCase()).toContain('estimate');
    expect(SCHENGEN_ESTIMATE_DISCLAIMER.toLowerCase()).toContain('estimate');
  });

  it('counts entry and exit days, unions same-day cross-country transitions, and prevents duplicate inflation', () => {
    const asOf = '2026-06-30';
    const trips = [
      // Entry Jun 1, exit Jun 5 = 5 days
      makeTravelTripSummary({
        id: makeSyntheticUuid(1),
        country_code: 'DE',
        start_date: '2026-06-01',
        end_date: '2026-06-05',
      }),
      // Same-day cross-country transition on Jun 5 into AT through Jun 10
      makeTravelTripSummary({
        id: makeSyntheticUuid(2),
        country_code: 'AT',
        start_date: '2026-06-05',
        end_date: '2026-06-10',
      }),
      // Duplicate overlapping record in DE
      makeTravelTripSummary({
        id: makeSyntheticUuid(3),
        country_code: 'DE',
        start_date: '2026-06-02',
        end_date: '2026-06-04',
      }),
    ];

    const summary = calculateSchengenSummary(trips, asOf, DEFAULT_SCHENGEN_RULES);
    // Jun 1..10 inclusive = 10 distinct days (not 5 + 6 + 3 = 14)
    expect(summary.countedDays).toBe(10);
    expect(summary.referenceRemaining).toBe(80);
  });

  it('honors explicit schengen_override exclusions and inclusions', () => {
    const asOf = '2026-06-30';
    const excludedSchengen = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'FR',
      start_date: '2026-05-01',
      end_date: '2026-05-10',
      schengen_override: 'exclude',
    });
    const includedNonSchengen = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'GB',
      start_date: '2026-05-15',
      end_date: '2026-05-19',
      schengen_override: 'include',
    });

    const summary = calculateSchengenSummary(
      [excludedSchengen, includedNonSchengen],
      asOf,
      DEFAULT_SCHENGEN_RULES,
    );
    expect(summary.countedDays).toBe(5);
    expect(summary.hasAmbiguousRecords).toBe(false);
  });

  it('excludes future and planned trips as well as nonparticipating countries', () => {
    const asOf = '2026-06-30';
    const trips = [
      makeTravelTripSummary({
        id: makeSyntheticUuid(1),
        country_code: 'GB',
        start_date: '2026-04-01',
        end_date: '2026-04-20',
      }),
      makeTravelTripSummary({
        id: makeSyntheticUuid(2),
        country_code: 'IE',
        start_date: '2026-05-01',
        end_date: '2026-05-10',
      }),
      makeTravelTripSummary({
        id: makeSyntheticUuid(3),
        country_code: 'ES',
        start_date: '2026-07-01',
        end_date: '2026-07-15',
        status: 'planned',
      }),
      makeTravelTripSummary({
        id: makeSyntheticUuid(4),
        country_code: 'IT',
        start_date: '2026-06-25',
        end_date: '2026-07-05',
        status: 'active',
      }),
    ];

    const summary = calculateSchengenSummary(trips, asOf, DEFAULT_SCHENGEN_RULES);
    // Only IT Jun 25..30 counts (6 days); GB, IE, planned ES, and Jul 1..5 are excluded
    expect(summary.countedDays).toBe(6);
  });

  it('respects historical membership accession and termination transitions per calendar day', () => {
    // Croatia joined Schengen on 2023-01-01
    const croatiaTransition = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'HR',
      start_date: '2022-12-28',
      end_date: '2023-01-03',
    });

    const hrSummary = calculateSchengenSummary(
      [croatiaTransition],
      '2023-01-10',
      DEFAULT_SCHENGEN_RULES,
    );
    // Dec 28..31 excluded; Jan 1..3 counted = 3 days
    expect(hrSummary.countedDays).toBe(3);

    // Bulgaria/Romania joined 2024-03-31
    const bgTransition = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'BG',
      start_date: '2024-03-29',
      end_date: '2024-04-02',
    });
    const bgSummary = calculateSchengenSummary(
      [bgTransition],
      '2024-04-10',
      DEFAULT_SCHENGEN_RULES,
    );
    // Mar 29..30 excluded; Mar 31, Apr 1, Apr 2 counted = 3 days
    expect(bgSummary.countedDays).toBe(3);

    // Custom bounded effectiveTo rule
    const customRules: SchengenRule[] = [
      { countryCode: 'IS', effectiveFrom: '2026-02-01', effectiveTo: '2026-02-05' },
    ];
    const boundedTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'IS',
      start_date: '2026-01-30',
      end_date: '2026-02-08',
    });
    const boundedSummary = calculateSchengenSummary([boundedTrip], '2026-02-15', customRules);
    expect(boundedSummary.countedDays).toBe(5);
  });

  it('flags unknown or special-status territory coverage when override is auto', () => {
    const asOf = '2026-06-30';
    const monacoAuto = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'MC',
      start_date: '2026-05-01',
      end_date: '2026-05-04',
      schengen_override: 'auto',
    });
    const unknownCode = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'XX',
      start_date: '2026-05-10',
      end_date: '2026-05-12',
      schengen_override: 'auto',
    });

    const summary = calculateSchengenSummary(
      [monacoAuto, unknownCode],
      asOf,
      DEFAULT_SCHENGEN_RULES,
    );
    expect(summary.hasAmbiguousRecords).toBe(true);
    expect(summary.ambiguousCountries).toEqual(['MC', 'XX']);

    // Explicitly resolving override clears the ambiguity flag
    const resolved = calculateSchengenSummary(
      [{ ...monacoAuto, schengen_override: 'include' }],
      asOf,
      DEFAULT_SCHENGEN_RULES,
    );
    expect(resolved.hasAmbiguousRecords).toBe(false);
    expect(resolved.countedDays).toBe(4);
  });

  it('keeps counts above 90 visible without capping while clamping remaining to 0', () => {
    const asOf = '2026-06-30';
    const longStay = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'PT',
      start_date: '2026-02-01',
      end_date: '2026-06-10', // 130 days
    });

    const summary = calculateSchengenSummary([longStay], asOf, DEFAULT_SCHENGEN_RULES);
    expect(summary.countedDays).toBe(130);
    expect(summary.referenceLimit).toBe(90);
    expect(summary.referenceRemaining).toBe(0);
    expect(summary.estimated).toBe(true);
  });
});
