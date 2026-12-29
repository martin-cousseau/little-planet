'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';
import type { GlobeScene } from '@/engine/globe';
import { useAnalyticsClock } from '@/features/analytics/useAnalyticsClock';
import { AuthGate } from '@/hud/AuthGate';
import { travelApi } from '@/lib/supabase/travel';
import { ArchiveConfirmation } from './ArchiveConfirmation';
import type {
  TravelApi,
  TravelListMode,
  TravelMutationTarget,
  TravelPeriod,
  TravelTrip,
  TravelTripInput,
  TravelTripSummary,
} from './contracts';
import { countryLabel } from './countries';
import { TravelBackdrop } from './TravelBackdrop';
import { TravelGlobe } from './TravelGlobe';
import { TravelHeader } from './TravelHeader';
import { TravelMenu } from './TravelMenu';
import {
  readTravelPreferences,
  writeTravelPreferences,
  type StatisticsVisibility,
  type TravelPreferences,
} from './travelPreferences';
import {
  selectAllTrips,
  selectArchivedTrips,
  selectEligibleArchiveTargets,
  selectEligibleArchiveTrips,
  selectGlobeScene,
  selectGroupedActiveTrips,
  selectOverlappingActiveStays,
  selectTimelineTrips,
} from './travelSelectors';
import {
  calculateTravelStats,
  listAvailableYears,
  selectFocusedCountryStats,
} from './travelStats';
import { TravelStatsHud } from './TravelStatsHud';
import { TravelStatsSheet } from './TravelStatsSheet';
import { createTravelStore, type TravelStore } from './travelStore';
import { TripDetails } from './TripDetails';
import { TripEditor } from './TripEditor';
import { TripList } from './TripList';
import { useTravelGlobe } from './useTravelGlobe';
import { useTravelRealtime } from './useTravelRealtime';
import { useTravelSession, type TravelSession } from './useTravelSession';
import './travel.css';

export type TravelSurface =
  | { kind: 'none' }
  | { kind: 'menu' }
  | { kind: 'statistics' }
  | { kind: 'trips'; mode: TravelListMode }
  | { kind: 'details'; id: string }
  | { kind: 'editor'; id: string | null; prefillCountryCode?: string | null }
  | { kind: 'archive-confirmation' }
  | { kind: 'delete-confirmation'; id: string };

export interface TravelPlanetScreenProps {
  /** Optional scene override (primarily for isolated visual/engine tests). */
  scene?: GlobeScene;
  /** Injectable Travel API client (defaults to authenticated `/api/travel` client). */
  api?: TravelApi;
  /** Optional pre-created Travel store (for tests). */
  store?: StoreApi<TravelStore>;
  /** Optional pre-resolved session phase (for tests). */
  initialSession?: TravelSession;
  /** Optional calendar date override `YYYY-MM-DD` (for deterministic tests). */
  today?: string;
  /** Disables Realtime connection when testing offline or isolated views. */
  disableRealtime?: boolean;
  /** Optional layout mode override (`desktop` or `compact`). */
  viewportMode?: 'desktop' | 'compact';
  /** Optional initial focused country (useful for tests or deep links). */
  initialFocusedCountryCode?: string | null;
}

function readIsDesktopViewport(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerWidth >= 1024 && window.innerHeight >= 560;
}

function openDialogSafely(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  if (typeof dialog.showModal === 'function') {
    try {
      dialog.showModal();
      return;
    } catch {
      // Fallback for non-browser DOM implementations.
    }
  }
  dialog.setAttribute('open', '');
}

function closeDialogSafely(dialog: HTMLDialogElement): void {
  if (!dialog.open && !dialog.hasAttribute('open')) return;
  if (typeof dialog.close === 'function') {
    try {
      dialog.close();
      return;
    } catch {
      // Fallback for non-browser DOM implementations.
    }
  }
  dialog.removeAttribute('open');
}

export function TravelPlanetScreen({
  scene: externalScene,
  api = travelApi,
  store: externalStore,
  initialSession,
  today: explicitToday,
  disableRealtime = false,
  viewportMode,
  initialFocusedCountryCode = null,
}: TravelPlanetScreenProps) {
  const clock = useAnalyticsClock();
  const today = explicitToday ?? clock.today;

  const [initialPrefs] = useState<TravelPreferences>(() => readTravelPreferences());

  const [statsVisibility, setStatsVisibility] = useState<StatisticsVisibility>(
    initialPrefs.statsVisibility,
  );
  const [period, setPeriod] = useState<TravelPeriod>(initialPrefs.period);
  const [listModePref, setListModePref] = useState<TravelListMode>(initialPrefs.listMode);
  const [showResidencyThreshold, setShowResidencyThreshold] = useState<boolean>(
    initialPrefs.showResidencyThreshold,
  );

  const [windowIsDesktop, setWindowIsDesktop] = useState<boolean>(readIsDesktopViewport);
  const isDesktopViewport = viewportMode ? viewportMode === 'desktop' : windowIsDesktop;
  const [focusedCountryCode, setFocusedCountryCode] = useState<string | null>(
    initialFocusedCountryCode,
  );
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [surfaceStack, setSurfaceStack] = useState<TravelSurface[]>([]);
  const [editorDirty, setEditorDirty] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // Create store once per mounted Travel screen unless injected by tests.
  const [ownedStore] = useState<StoreApi<TravelStore>>(() =>
    createTravelStore({
      api,
      getToday: () => today,
    }),
  );
  const store = externalStore ?? ownedStore;

  const clearPrivateUiState = useCallback(() => {
    store.getState().reset();
    setFocusedCountryCode(null);
    setSelectedTripId(null);
    setSurfaceStack([]);
    setEditorDirty(false);
  }, [store]);

  const resolveScope = useCallback(
    (signal?: AbortSignal) => api.scope(signal),
    [api],
  );

  const { session, retry, handleAuthExpired } = useTravelSession({
    resolveScope,
    initialSession,
    onInvalidate: clearPrivateUiState,
  });

  // React to store-detected 401 session expiration cleanly via subscription.
  useEffect(() => {
    return store.subscribe((state, prev) => {
      if (state.loadState === 'signed-out' && prev.loadState !== 'signed-out') {
        handleAuthExpired();
      }
    });
  }, [store, handleAuthExpired]);

  const activeScope = session.phase === 'ready' ? session.scope : null;

  // Hydrate scoped trips whenever the authenticated scope becomes ready, and reset on exit.
  useEffect(() => {
    if (!activeScope) return;
    const current = store.getState();
    const alreadyHydratedForScope =
      current.scope?.userId === activeScope.userId &&
      current.scope?.spaceId === activeScope.spaceId &&
      (current.loadState === 'ready' || current.loadState === 'loading');

    if (!alreadyHydratedForScope) {
      void store.getState().hydrate(activeScope);
    }
  }, [activeScope, store]);

  useEffect(() => {
    return () => {
      if (!externalStore) {
        ownedStore.getState().reset();
      }
    };
  }, [externalStore, ownedStore]);

  // Connect route-owned authenticated Realtime when scope is ready.
  useTravelRealtime({
    scope: activeScope,
    store,
    api,
    enabled: !disableRealtime && activeScope !== null,
    onAuthExpired: handleAuthExpired,
  });

  // Track responsive layout mode (Desktop vs Compact iPhone PWA).
  useEffect(() => {
    if (viewportMode) return;
    const update = () => setWindowIsDesktop(readIsDesktopViewport());
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [viewportMode]);

  const byId = useStore(store, (state) => state.byId);
  const pendingById = useStore(store, (state) => state.pendingById);
  const loadState = useStore(store, (state) => state.loadState);
  const notice = useStore(store, (state) => state.notice);

  const allTrips = useMemo(() => selectAllTrips(byId), [byId]);
  const availableYears = useMemo(() => listAvailableYears(allTrips, today), [allTrips, today]);
  const stats = useMemo(
    () => calculateTravelStats(allTrips, period, today),
    [allTrips, period, today],
  );
  const focusedCountryStats = useMemo(
    () => selectFocusedCountryStats(stats, focusedCountryCode),
    [stats, focusedCountryCode],
  );
  const groupedActive = useMemo(() => selectGroupedActiveTrips(allTrips), [allTrips]);
  const archivedTrips = useMemo(() => selectArchivedTrips(allTrips), [allTrips]);
  const eligibleArchiveTrips = useMemo(() => selectEligibleArchiveTrips(allTrips), [allTrips]);
  const timelineTrips = useMemo(
    () => selectTimelineTrips(allTrips, period, today),
    [allTrips, period, today],
  );
  const overlappingActiveStays = useMemo(
    () => selectOverlappingActiveStays(byId, stats),
    [byId, stats],
  );
  const pendingIds = useMemo(() => new Set(Object.keys(pendingById)), [pendingById]);

  const currentSurface: TravelSurface =
    surfaceStack.length > 0 ? surfaceStack[surfaceStack.length - 1]! : { kind: 'none' };
  const isDialogOpen = currentSurface.kind !== 'none';

  // Keep statsVisibility synced when statistics surface opens or closes.
  const effectiveStatsVisibility: StatisticsVisibility =
    currentSurface.kind === 'statistics' ? 'expanded' : statsVisibility;

  const canEdit = activeScope !== null && loadState !== 'offline' && loadState !== 'signed-out';

  const derivedScene = useMemo<GlobeScene>(() => {
    if (externalScene) {
      return {
        ...externalScene,
        focusedCountryCode: externalScene.focusedCountryCode ?? focusedCountryCode,
        selectedTripId: externalScene.selectedTripId ?? selectedTripId,
      };
    }
    return selectGlobeScene(allTrips, {
      period,
      today,
      focusedCountryCode,
      selectedTripId,
    });
  }, [externalScene, allTrips, period, today, focusedCountryCode, selectedTripId]);

  const handleMarkerSelect = useCallback(
    (ids: readonly string[]) => {
      const id = ids[0] ?? null;
      setSelectedTripId(id);
      if (id && store.getState().byId[id]) {
        setSurfaceStack([{ kind: 'details', id }]);
      }
    },
    [store],
  );

  const desktopStatsVisible = isDesktopViewport && statsVisibility !== 'hidden';

  const globe = useTravelGlobe({
    scene: derivedScene,
    initialAutoRotate: initialFocusedCountryCode ? false : initialPrefs.autoRotate,
    desktopStatsVisible,
    interactionEnabled: !isDialogOpen,
    onCountryFocus: setFocusedCountryCode,
    onMarkerSelect: handleMarkerSelect,
  });

  const persistPrefs = useCallback(
    (patch: Partial<TravelPreferences> & { statsVisibility?: StatisticsVisibility }) => {
      writeTravelPreferences({
        version: 1,
        statsVisibility: patch.statsVisibility ?? statsVisibility,
        autoRotate: patch.autoRotate ?? globe.autoRotate,
        period: patch.period ?? period,
        listMode: patch.listMode ?? listModePref,
        showResidencyThreshold: patch.showResidencyThreshold ?? showResidencyThreshold,
      });
    },
    [statsVisibility, globe.autoRotate, period, listModePref, showResidencyThreshold],
  );

  const handleToggleAutoRotate = useCallback(() => {
    if (globe.reducedMotion) return;
    const next = !globe.autoRotate;
    globe.setAutoRotate(next);
    persistPrefs({ autoRotate: next });
  }, [globe, persistPrefs]);

  const handleToggleStatsVisibility = useCallback(() => {
    setStatsVisibility((prev) => {
      const next: StatisticsVisibility = prev === 'hidden' ? 'collapsed' : 'hidden';
      persistPrefs({ statsVisibility: next });
      return next;
    });
  }, [persistPrefs]);

  const handleShowStatistics = useCallback(() => {
    setStatsVisibility('collapsed');
    persistPrefs({ statsVisibility: 'collapsed' });
  }, [persistPrefs]);

  const handleSelectPeriod = useCallback(
    (nextPeriod: TravelPeriod) => {
      setPeriod(nextPeriod);
      persistPrefs({ period: nextPeriod });
    },
    [persistPrefs],
  );

  const handleChangeListMode = useCallback(
    (mode: TravelListMode) => {
      setListModePref(mode);
      store.getState().setListMode(mode);
      persistPrefs({ listMode: mode });
      setSurfaceStack((prev) => {
        if (prev.length === 0) return [{ kind: 'trips', mode }];
        const last = prev[prev.length - 1]!;
        if (last.kind === 'trips') {
          return [...prev.slice(0, -1), { kind: 'trips', mode }];
        }
        return prev;
      });
    },
    [store, persistPrefs],
  );

  const handleToggleResidencyThreshold = useCallback(
    (enabled: boolean) => {
      setShowResidencyThreshold(enabled);
      persistPrefs({ showResidencyThreshold: enabled });
    },
    [persistPrefs],
  );

  const pushSurface = useCallback((surface: TravelSurface) => {
    setSurfaceStack((prev) => [...prev, surface]);
  }, []);

  const replaceSurface = useCallback((surface: TravelSurface) => {
    setSurfaceStack(surface.kind === 'none' ? [] : [surface]);
  }, []);

  const popSurface = useCallback(() => {
    setSurfaceStack((prev) => {
      if (prev.length <= 1) {
        setSelectedTripId(null);
        return [];
      }
      return prev.slice(0, -1);
    });
  }, []);

  const closeAllSurfaces = useCallback(() => {
    setSurfaceStack([]);
    setSelectedTripId(null);
    setEditorDirty(false);
  }, []);

  // Synchronize native <dialog> element open/closed state.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isDialogOpen) {
      openDialogSafely(dialog);
    } else {
      closeDialogSafely(dialog);
    }
  }, [isDialogOpen]);

  // Escape key closes the active surface cleanly (respecting dirty editor guard).
  useEffect(() => {
    if (!isDialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (currentSurface.kind === 'editor' && editorDirty) {
        return;
      }
      popSurface();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDialogOpen, currentSurface.kind, editorDirty, popSurface]);

  const handleFocusCountry = useCallback(
    (countryCode: string) => {
      const normalized = countryCode.trim().toUpperCase();
      const focused = globe.focusCountry(normalized, { animate: true, zoom: 1.35 });
      if (!focused) {
        setFocusedCountryCode(normalized);
      }
      closeAllSurfaces();
    },
    [globe, closeAllSurfaces],
  );

  const handleFocusTrip = useCallback(
    (trip: TravelTripSummary) => {
      setSelectedTripId(trip.id);
      if (trip.lat !== null && trip.lng !== null) {
        globe.focusOn(
          { lat: trip.lat, lng: trip.lng },
          { animate: true, zoom: 1.55, countryCode: trip.country_code },
        );
      } else {
        const focused = globe.focusCountry(trip.country_code, { animate: true, zoom: 1.35 });
        if (!focused) {
          setFocusedCountryCode(trip.country_code);
        }
      }
      setSurfaceStack([]);
    },
    [globe],
  );

  const loadTripDetail = useCallback(
    async (id: string, signal?: AbortSignal): Promise<TravelTrip> => {
      if (!activeScope) {
        throw new Error('Travel session is not active.');
      }
      return api.detail(activeScope, id, signal);
    },
    [activeScope, api],
  );

  const handleSaveCreate = useCallback(
    async (input: TravelTripInput, retryId: string): Promise<TravelTrip | null> => {
      const created = await store.getState().createTrip(input, retryId);
      if (created) {
        setSelectedTripId(created.id);
        setFocusedCountryCode(created.country_code);
        popSurface();
      }
      return created;
    },
    [store, popSurface],
  );

  const handleSaveUpdate = useCallback(
    async (target: TravelMutationTarget, input: TravelTripInput): Promise<boolean> => {
      const ok = await store.getState().updateTrip(target, input);
      if (ok) {
        popSurface();
      }
      return ok;
    },
    [store, popSurface],
  );

  const handleCompleteTrip = useCallback(
    async (target: TravelMutationTarget, endDate: string): Promise<boolean> => {
      return store.getState().completeTrip(target, endDate);
    },
    [store],
  );

  const handleArchiveSingle = useCallback(
    async (trip: TravelTripSummary) => {
      const ok = await store
        .getState()
        .archiveCompleted([{ id: trip.id, revision: trip.revision }]);
      if (ok && currentSurface.kind === 'details') {
        popSurface();
      }
    },
    [store, currentSurface.kind, popSurface],
  );

  const handleConfirmArchiveAll = useCallback(async () => {
    if (archiveBusy) return;
    const targets = selectEligibleArchiveTargets(allTrips);
    if (targets.length === 0) {
      popSurface();
      return;
    }
    setArchiveBusy(true);
    try {
      const ok = await store.getState().archiveCompleted(targets);
      if (ok) {
        replaceSurface({ kind: 'trips', mode: 'archived' });
        setListModePref('archived');
        persistPrefs({ listMode: 'archived' });
      }
    } finally {
      setArchiveBusy(false);
    }
  }, [archiveBusy, allTrips, store, popSurface, replaceSurface, persistPrefs]);

  const handleUnarchiveTrip = useCallback(
    async (trip: TravelTripSummary) => {
      await store.getState().unarchiveTrip({ id: trip.id, revision: trip.revision });
    },
    [store],
  );

  const handleConfirmDelete = useCallback(
    async (trip: TravelTripSummary) => {
      if (deleteBusy) return;
      setDeleteBusy(true);
      try {
        const ok = await store
          .getState()
          .deleteTrip({ id: trip.id, revision: trip.revision });
        if (ok) {
          setSelectedTripId((prev) => (prev === trip.id ? null : prev));
          setSurfaceStack((prev) =>
            prev.filter(
              (item) =>
                !(item.kind === 'delete-confirmation' && item.id === trip.id) &&
                !(item.kind === 'details' && item.id === trip.id),
            ),
          );
        }
      } finally {
        setDeleteBusy(false);
      }
    },
    [deleteBusy, store],
  );

  // Signed-out users see AuthGate exclusively, with zero private Travel state rendered.
  if (session.phase === 'signed-out') {
    return <AuthGate />;
  }

  const focusedCountryName = focusedCountryCode ? countryLabel(focusedCountryCode) : null;
  const dialogLabel = (() => {
    switch (currentSurface.kind) {
      case 'menu':
        return 'Travel Planet menu';
      case 'statistics':
        return 'Travel statistics';
      case 'trips':
        return 'Manage trips';
      case 'details':
        return 'Stay details';
      case 'editor':
        return currentSurface.id ? 'Edit trip' : 'Add trip';
      case 'archive-confirmation':
        return 'Archive completed trips confirmation';
      case 'delete-confirmation':
        return 'Delete trip confirmation';
      default:
        return 'Travel Planet';
    }
  })();

  const deleteTargetTrip =
    currentSurface.kind === 'delete-confirmation' ? byId[currentSurface.id] ?? null : null;
  const detailTrip =
    currentSurface.kind === 'details' ? byId[currentSurface.id] ?? null : null;
  const editorTrip =
    currentSurface.kind === 'editor' && currentSurface.id
      ? byId[currentSurface.id] ?? null
      : null;

  return (
    <main className="travel-planet" aria-label="Travel Planet">
      <TravelBackdrop reducedMotion={globe.reducedMotion} />

      <TravelGlobe
        containerRef={globe.containerRef}
        canvasRef={globe.canvasRef}
        geoStatus={globe.geoStatus}
        onRetryGeography={globe.retryGeography}
        focusedCountryName={focusedCountryName}
      />

      <TravelHeader
        autoRotate={globe.autoRotate}
        reducedMotion={globe.reducedMotion}
        statsHidden={statsVisibility === 'hidden'}
        onToggleAutoRotate={handleToggleAutoRotate}
        onToggleStatsVisibility={handleToggleStatsVisibility}
        onOpenMenu={() => replaceSurface({ kind: 'menu' })}
      />

      {/* Session / connection banners (non-blocking, restrained) */}
      {session.phase === 'loading' && (
        <div
          role="status"
          aria-live="polite"
          className="travel-status-banner travel-pill"
        >
          <span>Loading Travel Planet…</span>
        </div>
      )}

      {session.phase === 'preview' && (
        <div
          role="status"
          aria-live="polite"
          data-testid="travel-preview-banner"
          className="travel-status-banner travel-pill"
        >
          <span>Read-only globe preview · Configure Supabase to sign in and save trips.</span>
        </div>
      )}

      {session.phase === 'no-space' && (
        <div
          role="status"
          data-testid="travel-no-space-card"
          className="travel-center-card lp-glass-panel"
        >
          <h2 className="text-[16px] font-semibold text-[var(--travel-ink)]">
            Set up your planet first
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--travel-muted)]">
            Travel Planet stores your private journeys inside your Little Planet space. Open
            Sunlit Conservatory to finish setup.
          </p>
          <Link
            href="/"
            replace
            prefetch={false}
            className="mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-sage)] px-5 text-[13px] font-semibold text-[#061816]"
          >
            Set up your planet
          </Link>
        </div>
      )}

      {session.phase === 'error' && (
        <div
          role="alert"
          data-testid="travel-session-error"
          className="travel-center-card lp-glass-panel"
        >
          <h2 className="text-[16px] font-semibold text-[var(--travel-ink)]">
            Could not open Travel Planet
          </h2>
          <p className="mt-2 text-[13px] text-[var(--travel-muted)]">
            Check your connection and try again.
          </p>
          <button
            type="button"
            onClick={retry}
            className="mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-sage)] px-5 text-[13px] font-semibold text-[#061816]"
          >
            Try again
          </button>
        </div>
      )}

      {session.phase === 'ready' && loadState === 'offline' && (
        <div
          role="status"
          data-testid="travel-offline-banner"
          className="travel-status-banner travel-pill"
        >
          <span>Offline · Showing loaded trips</span>
          <button
            type="button"
            onClick={() => void store.getState().refresh()}
            className="ml-2 rounded-full border border-white/18 px-2.5 py-0.5 text-[11px] font-semibold hover:bg-white/10"
          >
            Retry
          </button>
        </div>
      )}

      {session.phase === 'ready' && notice && loadState !== 'offline' && (
        <div
          role="status"
          data-testid="travel-notice-banner"
          className="travel-status-banner travel-pill"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => store.getState().dismissNotice()}
            aria-label="Dismiss notice"
            className="ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold hover:bg-white/10"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Viewport-aware responsive HUD */}
      <TravelStatsHud
        stats={stats}
        totalTripsCount={allTrips.length}
        period={period}
        availableYears={availableYears}
        focusedCountryCode={focusedCountryCode}
        focusedCountryStats={focusedCountryStats}
        statsVisibility={effectiveStatsVisibility}
        isDesktopLayout={isDesktopViewport}
        showResidencyThreshold={showResidencyThreshold}
        canEdit={canEdit}
        onSelectPeriod={handleSelectPeriod}
        onExpandStatistics={() => replaceSurface({ kind: 'statistics' })}
        onShowStatistics={handleShowStatistics}
        onAddTrip={(prefillCountryCode) =>
          replaceSurface({
            kind: 'editor',
            id: null,
            prefillCountryCode: prefillCountryCode ?? null,
          })
        }
        onZoomIn={globe.zoomIn}
        onZoomOut={globe.zoomOut}
        onResetView={globe.resetView}
      />

      {/* Single native modal dialog hosting the management surface stack */}
      {isDialogOpen && (
        <dialog
          ref={dialogRef}
          aria-label={dialogLabel}
          data-testid="travel-modal-dialog"
          onCancel={(event) => {
            event.preventDefault();
            if (currentSurface.kind === 'editor' && editorDirty) return;
            popSurface();
          }}
          onPointerDown={(event) => {
            event.stopPropagation();
            if (event.target === dialogRef.current) {
              if (currentSurface.kind === 'editor' && editorDirty) return;
              closeAllSurfaces();
            }
          }}
          onWheel={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          className="travel-dialog"
        >
          <div
            onPointerDown={(event) => event.stopPropagation()}
            className="travel-dialog-panel"
          >
            {currentSurface.kind === 'menu' && (
              <TravelMenu
                canEdit={canEdit}
                eligibleArchiveCount={eligibleArchiveTrips.length}
                archivedCount={archivedTrips.length}
                statsHidden={statsVisibility === 'hidden'}
                autoRotate={globe.autoRotate}
                reducedMotion={globe.reducedMotion}
                onAddTrip={() => pushSurface({ kind: 'editor', id: null })}
                onManageTrips={() =>
                  pushSurface({ kind: 'trips', mode: listModePref })
                }
                onOpenStatistics={() => pushSurface({ kind: 'statistics' })}
                onOpenArchiveConfirmation={() =>
                  pushSurface({ kind: 'archive-confirmation' })
                }
                onOpenArchivedTrips={() => {
                  setListModePref('archived');
                  store.getState().setListMode('archived');
                  persistPrefs({ listMode: 'archived' });
                  pushSurface({ kind: 'trips', mode: 'archived' });
                }}
                onToggleStatsVisibility={() => {
                  handleToggleStatsVisibility();
                  closeAllSurfaces();
                }}
                onToggleAutoRotate={() => {
                  handleToggleAutoRotate();
                  closeAllSurfaces();
                }}
                onResetGlobeView={() => {
                  globe.resetView();
                  closeAllSurfaces();
                }}
                onClose={closeAllSurfaces}
              />
            )}

            {currentSurface.kind === 'statistics' && (
              <TravelStatsSheet
                stats={stats}
                allTrips={allTrips}
                timelineTrips={timelineTrips}
                overlappingActiveStays={overlappingActiveStays}
                period={period}
                availableYears={availableYears}
                today={today}
                showResidencyThreshold={showResidencyThreshold}
                onSelectPeriod={handleSelectPeriod}
                onToggleResidencyThreshold={handleToggleResidencyThreshold}
                onFocusCountry={handleFocusCountry}
                onSelectTrip={(id) => pushSurface({ kind: 'details', id })}
                onFocusTrip={handleFocusTrip}
                onClose={popSurface}
              />
            )}

            {currentSurface.kind === 'trips' && (
              <TripList
                mode={currentSurface.mode}
                groupedActive={groupedActive}
                archivedTrips={archivedTrips}
                pendingIds={pendingIds}
                canEdit={canEdit}
                onChangeMode={handleChangeListMode}
                onAddTrip={() => pushSurface({ kind: 'editor', id: null })}
                onInspectTrip={(id) => pushSurface({ kind: 'details', id })}
                onEditTrip={(id) => pushSurface({ kind: 'editor', id })}
                onFocusTrip={handleFocusTrip}
                onArchiveSingle={(trip) => void handleArchiveSingle(trip)}
                onOpenArchiveAll={() => pushSurface({ kind: 'archive-confirmation' })}
                onUnarchiveTrip={(trip) => void handleUnarchiveTrip(trip)}
                onRequestDelete={(id) => pushSurface({ kind: 'delete-confirmation', id })}
                onClose={popSurface}
              />
            )}

            {currentSurface.kind === 'details' && detailTrip && (
              <TripDetails
                trip={detailTrip}
                today={today}
                pending={pendingIds.has(detailTrip.id)}
                canEdit={canEdit}
                loadDetail={activeScope ? loadTripDetail : undefined}
                onFocusGlobe={handleFocusTrip}
                onEdit={(id) => pushSurface({ kind: 'editor', id })}
                onCompleteTrip={handleCompleteTrip}
                onArchiveSingle={(trip) => void handleArchiveSingle(trip)}
                onUnarchive={(trip) => void handleUnarchiveTrip(trip)}
                onRequestDelete={(id) => pushSurface({ kind: 'delete-confirmation', id })}
                onBack={popSurface}
              />
            )}

            {currentSurface.kind === 'details' && !detailTrip && (
              <div className="p-6 text-center">
                <p className="text-[14px] text-[var(--travel-muted)]">
                  This trip is no longer available.
                </p>
                <button
                  type="button"
                  onClick={popSurface}
                  className="mt-4 inline-flex min-h-11 items-center rounded-full border border-white/16 px-5 text-[13px] font-semibold text-[var(--travel-ink)]"
                >
                  Back
                </button>
              </div>
            )}

            {currentSurface.kind === 'editor' && (
              <TripEditor
                trip={editorTrip}
                today={today}
                initialCountryCode={currentSurface.prefillCountryCode ?? focusedCountryCode}
                loadDetail={activeScope && editorTrip ? loadTripDetail : undefined}
                getGlobeCenter={globe.getCameraCenter}
                onSaveCreate={handleSaveCreate}
                onSaveUpdate={handleSaveUpdate}
                onDirtyChange={setEditorDirty}
                onCancel={popSurface}
              />
            )}

            {currentSurface.kind === 'archive-confirmation' && (
              <ArchiveConfirmation
                count={eligibleArchiveTrips.length}
                busy={archiveBusy}
                onCancel={popSurface}
                onConfirm={() => void handleConfirmArchiveAll()}
              />
            )}

            {currentSurface.kind === 'delete-confirmation' && deleteTargetTrip && (
              <section
                aria-label="Delete trip confirmation"
                data-testid="travel-delete-confirmation"
                className="flex h-full flex-col justify-between p-5"
              >
                <div>
                  <h2 className="text-[18px] font-semibold text-[var(--travel-ink)]">
                    Delete this trip permanently?
                  </h2>
                  <p className="mt-3 text-[14px] text-[var(--travel-ink)]/90">
                    {deleteTargetTrip.city
                      ? `${deleteTargetTrip.city}, ${deleteTargetTrip.country_name}`
                      : deleteTargetTrip.country_name}{' '}
                    ({deleteTargetTrip.start_date}
                    {deleteTargetTrip.end_date ? ` → ${deleteTargetTrip.end_date}` : ''})
                  </p>
                  <p className="mt-2 text-[13px] text-[var(--travel-muted)]">
                    This permanently removes the trip from your globe and statistics. To hide
                    completed stays from the Active list while keeping your history, use Archive
                    instead.
                  </p>
                </div>

                <div className="mt-6 flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={deleteBusy}
                    onClick={popSurface}
                    className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/18 bg-white/6 px-5 text-[13px] font-semibold text-[var(--travel-ink)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deleteBusy}
                    onClick={() => void handleConfirmDelete(deleteTargetTrip)}
                    className="inline-flex min-h-11 items-center justify-center rounded-full bg-[#d9705f] px-5 text-[13px] font-semibold text-[#230e0b]"
                  >
                    {deleteBusy ? 'Deleting…' : 'Delete permanently'}
                  </button>
                </div>
              </section>
            )}
          </div>
        </dialog>
      )}
    </main>
  );
}
