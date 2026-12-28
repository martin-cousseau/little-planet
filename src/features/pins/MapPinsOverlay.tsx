'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { worldToScreen } from '@/engine/isoMath';
import { getElevationAt, type WalkGrid } from '@/engine/pathfinding';
import { useNowTick } from '@/hud/useNowTick';
import { audioEngine } from '@/lib/audio';
import type { MapPinnedNote } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { useBuildStore } from '../build/buildStore';
import { WORLD_PIXELS } from '../build/furnitureArt';
import { useCameraTransform, type WorldView } from '../shared/worldView';
import {
  createInitialExpansionSnapshot,
  formatPinRemainingTime,
  isPinAuthor,
  LOCAL_PIN_AUTHOR_ID,
  PIN_MAX_LENGTH,
  sanitizePinText,
  stepPinExpansionState,
  type PinExpansionSnapshot,
} from './pinHelpers';
import { usePinStore } from './pinStore';

const PIN_BASE_Z = 100_000;
const PIN_EXPANDED_Z = 500_000;
const PIN_EDITING_Z = 700_000;
const PIN_PREVIEW_Z = 650_000;
const COUNTER_FROM = PIN_MAX_LENGTH - 40;

function stopWorldEvent(event: SyntheticEvent) {
  event.stopPropagation();
}

interface PinCardProps {
  pin: MapPinnedNote;
  expanded: boolean;
  isOwn: boolean;
  isEditing: boolean;
  isManuallyExpanded: boolean;
  interactive: boolean;
  nowMs: number;
  elevation: number;
  onToggleExpand: (pinId: string) => void;
  onStartEdit: (pinId: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (pinId: string, text: string) => Promise<boolean>;
  onDelete: (pinId: string) => Promise<boolean>;
}

function MapPinItem({
  pin,
  expanded,
  isOwn,
  isEditing,
  isManuallyExpanded,
  interactive,
  nowMs,
  elevation,
  onToggleExpand,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
}: PinCardProps) {
  const [draft, setDraft] = useState(pin.text);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isEditing) {
      setDraft(pin.text);
      setSubmitting(false);
      // Focus without scrolling so iOS keeps the isometric viewport steady.
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(el.value.length, el.value.length);
      });
    }
  }, [isEditing, pin.text]);

  const origin = worldToScreen({ x: pin.world_x, y: pin.world_y, z: elevation }, WORLD_PIXELS);
  const depth = Math.round((pin.world_x + pin.world_y) * 100);
  const zIndex = isEditing
    ? PIN_EDITING_Z + depth
    : expanded
      ? PIN_EXPANDED_Z + depth
      : PIN_BASE_Z + depth;
  const remaining = formatPinRemainingTime(pin.expires_at, nowMs);
  const canSave = sanitizePinText(draft) !== null && !submitting;

  async function submitEdit(event?: FormEvent) {
    event?.preventDefault();
    const clean = sanitizePinText(draft);
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await onSaveEdit(pin.id, clean);
    } finally {
      setSubmitting(false);
    }
  }

  function handleEditKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(pin.text);
      onCancelEdit();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitEdit();
    }
  }

  return (
    <div
      className="absolute"
      style={{ left: origin.x, top: origin.y, zIndex }}
      data-pin-id={pin.id}
    >
      <div className="lp-unzoom">
        {expanded ? (
          <article
            data-testid="map-pin-expanded"
            data-pin-id={pin.id}
            onPointerDown={stopWorldEvent}
            onPointerUp={stopWorldEvent}
            onTouchStart={stopWorldEvent}
            onTouchEnd={stopWorldEvent}
            onClick={stopWorldEvent}
            onWheel={stopWorldEvent}
            className={`lp-pin-card lp-pin-unwrap absolute bottom-3 left-0 w-[232px] max-w-[calc(100vw-32px)] -translate-x-1/2 select-text rounded-[18px] p-2.5 text-left ${
              interactive ? 'pointer-events-auto' : 'pointer-events-none opacity-65'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (isManuallyExpanded) onToggleExpand(pin.id);
                  }}
                  aria-label={isManuallyExpanded ? 'Collapse pinned note' : 'Pinned note'}
                  title={isManuallyExpanded ? 'Collapse note' : 'Pinned 24h note'}
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[13px] leading-none transition-colors ${
                    isManuallyExpanded
                      ? 'cursor-pointer hover:bg-[#2a1d18]/10'
                      : 'cursor-default'
                  }`}
                >
                  <span aria-hidden="true">📌</span>
                </button>
                {remaining && (
                  <span
                    data-testid="map-pin-remaining"
                    className="lp-tabular truncate text-[11px] font-medium text-[#7c6556]"
                  >
                    {remaining}
                  </span>
                )}
              </div>

              {isOwn && !isEditing && (
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    data-testid="map-pin-edit-button"
                    onClick={() => onStartEdit(pin.id)}
                    aria-label="Edit pinned note"
                    title="Edit note"
                    className="flex h-7 w-7 items-center justify-center rounded-full text-[13px] leading-none text-[#5d4639] transition-colors hover:bg-[#2a1d18]/10 active:scale-95"
                  >
                    <span aria-hidden="true">✏️</span>
                  </button>
                  <button
                    type="button"
                    data-testid="map-pin-delete-button"
                    onClick={() => void onDelete(pin.id)}
                    aria-label="Delete pinned note"
                    title="Delete note"
                    className="flex h-7 w-7 items-center justify-center rounded-full text-[13px] leading-none text-[#8d3c32] transition-colors hover:bg-[#c84f40]/15 active:scale-95"
                  >
                    <span aria-hidden="true">🗑️</span>
                  </button>
                </div>
              )}
            </div>

            {isEditing ? (
              <form onSubmit={(e) => void submitEdit(e)} className="mt-1.5 space-y-1.5">
                <textarea
                  ref={inputRef}
                  rows={3}
                  maxLength={PIN_MAX_LENGTH}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={handleEditKeyDown}
                  aria-label="Edit pinned note text"
                  className="w-full resize-none rounded-xl border border-[#c9a882]/60 bg-white/85 px-2.5 py-1.5 text-[16px] leading-snug text-[#2a1d18] outline-none focus:border-[#c88a4b] sm:text-[13px]"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="lp-tabular text-[10px] text-[#8a705f]">
                    {draft.length >= COUNTER_FROM ? `${PIN_MAX_LENGTH - draft.length} left` : ''}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(pin.text);
                        onCancelEdit();
                      }}
                      className="rounded-full px-2.5 py-1 text-[11px] font-medium text-[#6e5648] transition-colors hover:bg-[#2a1d18]/8"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!canSave}
                      className="rounded-full bg-[#2a1d18] px-3 py-1 text-[11px] font-semibold text-[#fbf4e6] transition-opacity hover:opacity-90 disabled:opacity-40"
                    >
                      Save
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <p
                data-testid="map-pin-text"
                className="mt-1 break-words whitespace-pre-wrap px-0.5 text-[13px] leading-[1.4] font-medium text-[#2a1d18]"
              >
                {pin.text}
              </p>
            )}

            <span
              aria-hidden="true"
              className="lp-pin-card-tail pointer-events-none absolute -bottom-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45"
            />
          </article>
        ) : (
          <button
            type="button"
            data-testid="map-pin-collapsed"
            data-pin-id={pin.id}
            onPointerDown={stopWorldEvent}
            onPointerUp={stopWorldEvent}
            onTouchStart={stopWorldEvent}
            onTouchEnd={stopWorldEvent}
            onClick={(event) => {
              stopWorldEvent(event);
              onToggleExpand(pin.id);
            }}
            aria-label="Open pinned note"
            title="Tap to read pinned note"
            className={`lp-pin-badge group absolute bottom-1 left-0 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full transition-transform hover:scale-110 active:scale-95 after:absolute after:-inset-1.5 after:rounded-full ${
              interactive ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none opacity-65'
            }`}
          >
            <span aria-hidden="true" className="text-[16px] leading-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">
              📌
            </span>
          </button>
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 h-1.5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#1a110d]/35 blur-[1.5px]"
        />
      </div>
    </div>
  );
}

export interface MapPinsOverlayProps {
  view: RefObject<WorldView | null>;
  grid: WalkGrid;
}

/**
 * World-space DOM overlay rendering active 24h pinned notes anchored to their
 * exact isometric world coordinates, with proximity unwrap hysteresis & SFX.
 */
export function MapPinsOverlay({ view, grid }: MapPinsOverlayProps) {
  const worldRef = useRef<HTMLDivElement>(null);
  useCameraTransform(worldRef, view);

  const pins = usePinStore((state) => state.pins);
  const pendingPoint = usePinStore((state) => state.pendingPoint);
  const placementMode = usePinStore((state) => state.placementMode);
  const editingPinId = usePinStore((state) => state.editingPinId);
  const manuallyExpandedIds = usePinStore((state) => state.manuallyExpandedIds);
  const hydratedEpoch = usePinStore((state) => state.hydratedEpoch);
  const buildModeActive = useBuildStore((state) => state.buildModeActive);

  const userId = useWorldStore((state) => state.userId);
  const localPlayerX = useWorldStore((state) => state.localPlayer.x);
  const localPlayerY = useWorldStore((state) => state.localPlayer.y);

  const actorId = userId ?? LOCAL_PIN_AUTHOR_ID;
  const nowMs = useNowTick(pins.length > 0);
  const manualSet = useMemo(() => new Set(manuallyExpandedIds), [manuallyExpandedIds]);

  const expansionRef = useRef<PinExpansionSnapshot>(createInitialExpansionSnapshot());
  const lastHydratedEpochRef = useRef<number>(-1);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const isFreshHydration = hydratedEpoch !== lastHydratedEpochRef.current;
    if (isFreshHydration) {
      lastHydratedEpochRef.current = hydratedEpoch;
      expansionRef.current = createInitialExpansionSnapshot();
    }

    const { snapshot, newlyExpandedIds } = stepPinExpansionState(expansionRef.current, {
      pins,
      playerPos: { x: localPlayerX, y: localPlayerY },
      manuallyExpandedIds: manualSet,
      editingPinId,
      silent: isFreshHydration,
    });

    expansionRef.current = snapshot;

    setExpandedIds((prev) => {
      if (
        prev.size === snapshot.expandedIds.size &&
        [...prev].every((id) => snapshot.expandedIds.has(id))
      ) {
        return prev;
      }
      return snapshot.expandedIds;
    });

    if (newlyExpandedIds.length > 0) {
      audioEngine.play('pin.unwrap');
    }
  }, [pins, localPlayerX, localPlayerY, manualSet, editingPinId, hydratedEpoch]);

  const { toggleManualExpand, startEditing, cancelEditing, updatePin, deletePin } =
    usePinStore.getState();

  const interactive = !buildModeActive && !placementMode;

  const pendingScreen = pendingPoint
    ? worldToScreen(
        {
          x: pendingPoint.x,
          y: pendingPoint.y,
          z: getElevationAt(grid, pendingPoint.x, pendingPoint.y),
        },
        WORLD_PIXELS,
      )
    : null;

  return (
    <div ref={worldRef} className="lp-world" data-testid="map-pins-world">
      {pins.map((pin) => (
        <MapPinItem
          key={pin.id}
          pin={pin}
          expanded={expandedIds.has(pin.id)}
          isOwn={isPinAuthor(pin, actorId)}
          isEditing={editingPinId === pin.id}
          isManuallyExpanded={manualSet.has(pin.id)}
          interactive={interactive}
          nowMs={nowMs}
          elevation={getElevationAt(grid, pin.world_x, pin.world_y)}
          onToggleExpand={toggleManualExpand}
          onStartEdit={startEditing}
          onCancelEdit={cancelEditing}
          onSaveEdit={updatePin}
          onDelete={deletePin}
        />
      ))}

      {pendingScreen && (
        <div
          data-testid="map-pin-preview"
          className="pointer-events-none absolute"
          style={{ left: pendingScreen.x, top: pendingScreen.y, zIndex: PIN_PREVIEW_Z }}
        >
          <div className="lp-unzoom">
            <div className="lp-pin-badge lp-placing absolute bottom-1 left-0 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full ring-2 ring-[var(--lp-accent-honey)]">
              <span aria-hidden="true" className="text-[18px] leading-none">
                📌
              </span>
            </div>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 h-1.5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#1a110d]/35 blur-[1.5px]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
