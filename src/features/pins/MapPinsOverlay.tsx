'use client';

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { worldToScreen, type CameraState, type WorldPoint } from '@/engine/isoMath';
import { DECK_PICK_SOLID_ALPHA } from '@/engine/mezzanineFade';
import type { WalkGrid } from '@/engine/pathfinding';
import { MailIcon, PencilIcon, PinIcon } from '@/hud/icons';
import { useNowTick } from '@/hud/useNowTick';
import { readSafeAreaInsets, useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { audioEngine } from '@/lib/audio';
import type { MapPinnedNote } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { useBuildStore } from '../build/buildStore';
import { WORLD_PIXELS } from '../build/furnitureArt';
import { TrashIcon } from '../shared/icons';
import { deriveCamera, useCameraTransform, type WorldView } from '../shared/worldView';
import {
  clampPinEditCardShift,
  createInitialExpansionSnapshot,
  formatPinRemainingTime,
  getPinBubbleDomScale,
  getPinBubbleScreenScale,
  isPinAuthor,
  LOCAL_PIN_AUTHOR_ID,
  PIN_ACTION_ICON_WORLD,
  PIN_BUBBLE_HEADER_ICON_WORLD,
  PIN_COLLAPSED_ICON_WORLD,
  PIN_EDIT_CARD_EST_HEIGHT_CSS,
  PIN_MAX_LENGTH,
  PIN_PREVIEW_ICON_WORLD,
  pinFloorOf,
  pinGround,
  sanitizePinText,
  stepPinExpansionState,
  type PinExpansionSnapshot,
  type PinFloor,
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

function syncPinBubbleScaleVars(camera: CameraState, element: HTMLElement): void {
  const screenScale = getPinBubbleScreenScale(camera.zoom);
  const domScale = getPinBubbleDomScale(camera.zoom);
  element.style.setProperty('--lp-pin-bubble-scale', screenScale.toFixed(5));
  element.style.setProperty('--lp-pin-bubble-dom-scale', domScale.toFixed(5));
}

/**
 * Tells the pins how the loft is shown right now. The fade is drawn on the canvas, so this follows
 * it on every frame, without rendering. The styles in phase23.css do the rest.
 */
function syncDeckVars(view: WorldView, element: HTMLElement): void {
  const alpha = view.deckAlpha ?? 1;
  const opacity = alpha.toFixed(3);
  if (element.style.getPropertyValue('--lp-deck-alpha') === opacity) return;
  element.style.setProperty('--lp-deck-alpha', opacity);
  element.dataset.deck = alpha < DECK_PICK_SOLID_ALPHA ? 'see-through' : 'solid';
}

interface PinCardProps {
  pin: MapPinnedNote;
  /** The spot on the floor that it marks. */
  ground: WorldPoint;
  floor: PinFloor;
  expanded: boolean;
  isOwn: boolean;
  isEditing: boolean;
  interactive: boolean;
  nowMs: number;
  view: RefObject<WorldView | null>;
  keyboardInset: number;
  onStartEdit: (pinId: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (pinId: string, text: string) => Promise<boolean>;
  onDelete: (pinId: string) => Promise<boolean>;
}

function MapPinItem({
  pin,
  ground,
  floor,
  expanded,
  isOwn,
  isEditing,
  interactive,
  nowMs,
  view,
  keyboardInset,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDelete,
}: PinCardProps) {
  const [draft, setDraft] = useState(pin.text);
  const [submitting, setSubmitting] = useState(false);
  // Editing starts from the saved text, and starts over when that changes meanwhile.
  const [editedText, setEditedText] = useState<string | null>(null);
  const textToEdit = isEditing ? pin.text : null;
  if (editedText !== textToEdit) {
    setEditedText(textToEdit);
    if (textToEdit !== null) {
      setDraft(textToEdit);
      setSubmitting(false);
    }
  }
  const [editShift, setEditShift] = useState<{ shiftY: number; detached: boolean }>({
    shiftY: 0,
    detached: false,
  });
  const articleRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isEditing) {
      // Focus without scrolling so iOS keeps the isometric viewport steady.
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(el.value.length, el.value.length);
      });
    }
  }, [isEditing, pin.text]);

  // Keep the inline edit card above the iOS keyboard and clear of the top safe bar,
  // sharing the same vertical viewport clamping band as the pin placement composer.
  useLayoutEffect(() => {
    if (!isEditing) return;

    const computeShift = () => {
      let anchorScreen: { x: number; y: number } | null = null;
      if (view.current) {
        const camera = deriveCamera(view.current);
        if (Number.isFinite(camera.zoom) && camera.zoom > 0) {
          const screen = worldToScreen(ground, camera);
          if (Number.isFinite(screen.x) && Number.isFinite(screen.y)) {
            anchorScreen = screen;
          }
        }
      }

      const cardEl = articleRef.current;
      const cardRect = cardEl?.getBoundingClientRect();
      const cardHeight =
        cardEl && cardEl.offsetHeight > 0
          ? cardEl.offsetHeight
          : cardRect && cardRect.height > 0
            ? cardRect.height
            : PIN_EDIT_CARD_EST_HEIGHT_CSS;
      const safeInsets = readSafeAreaInsets();
      const clamped = clampPinEditCardShift({
        anchorScreen,
        viewportHeight: window.innerHeight,
        keyboardInset,
        safeTop: safeInsets.top,
        safeBottom: safeInsets.bottom,
        cardHeight,
      });

      setEditShift((prev) =>
        prev.shiftY === clamped.shiftY && prev.detached === clamped.detached
          ? prev
          : { shiftY: clamped.shiftY, detached: clamped.detached },
      );
    };

    computeShift();
    window.addEventListener('resize', computeShift);
    window.addEventListener('orientationchange', computeShift);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && articleRef.current) {
      observer = new ResizeObserver(computeShift);
      observer.observe(articleRef.current);
    }

    return () => {
      window.removeEventListener('resize', computeShift);
      window.removeEventListener('orientationchange', computeShift);
      observer?.disconnect();
    };
  }, [isEditing, keyboardInset, ground, view]);

  const origin = worldToScreen(ground, WORLD_PIXELS);
  const depth = Math.round((ground.x + ground.y) * 100);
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
      className="lp-pin absolute"
      style={
        {
          left: origin.x,
          top: origin.y,
          '--pin-z': zIndex,
          '--pin-wx': `${origin.x}px`,
        } as CSSProperties
      }
      data-pin-id={pin.id}
      // A note that is open to read never fades.
      data-pin-floor={expanded ? undefined : floor}
    >
      {/* Keep a single wrapper so toggling inline edit preserves the <article> node:
          collapsed markers stay in pure world scale (24 x zoom), unwrapped reading bubbles
          apply the continuous readable scale anchored at the pin origin (0, 0), and active
          editing unzooms to 1:1 CSS px so iOS 16px textareas never auto-zoom. */}
      <div
        data-testid={expanded && !isEditing ? 'map-pin-bubble-scale' : undefined}
        className={
          expanded
            ? isEditing
              ? 'lp-unzoom lp-pin-origin'
              : 'lp-pin-bubble-scale'
            : undefined
        }
      >
        {expanded ? (
          <article
            ref={articleRef}
            data-testid="map-pin-expanded"
            data-pin-id={pin.id}
            data-pin-scale-mode={isEditing ? 'editing-unzoomed' : 'bubble-scaled'}
            data-keyboard-lift={isEditing && editShift.shiftY !== 0 ? editShift.shiftY : undefined}
            style={
              isEditing && editShift.shiftY !== 0
                ? ({ '--pin-edit-lift-y': `${editShift.shiftY}px` } as CSSProperties)
                : undefined
            }
            onPointerDown={stopWorldEvent}
            onPointerUp={stopWorldEvent}
            onTouchStart={stopWorldEvent}
            onTouchEnd={stopWorldEvent}
            onClick={stopWorldEvent}
            onWheel={stopWorldEvent}
            className={
              isEditing
                ? `lp-pin-card lp-pin-card-editing absolute bottom-3 left-0 w-[216px] max-w-[calc(100vw-24px)] select-text rounded-[14px] p-2 text-left ${
                    interactive ? 'pointer-events-auto' : 'pointer-events-none opacity-65'
                  }`
                : `lp-pin-card lp-pin-card-scaled lp-pin-unwrap absolute bottom-[8px] left-0 w-max select-text rounded-[12px] px-[7px] py-[6px] text-left ${
                    interactive ? 'pointer-events-auto' : 'pointer-events-none opacity-65'
                  }`
            }
          >
            <div
              className={`flex min-w-0 items-center justify-between ${
                isEditing ? 'gap-1.5' : 'gap-1'
              }`}
            >
              <div className={`flex min-w-0 items-center ${isEditing ? 'gap-1.5' : 'gap-[3px]'}`}>
                <span
                  aria-hidden="true"
                  data-testid="map-pin-card-icon"
                  className={`flex shrink-0 items-center justify-center rounded-full text-[#8a5a32] ${
                    isEditing ? 'h-5 w-5' : 'h-4 w-4'
                  }`}
                >
                  <PinIcon size={isEditing ? 12 : PIN_BUBBLE_HEADER_ICON_WORLD} />
                </span>
                {remaining && (
                  <span
                    data-testid="map-pin-remaining"
                    className={`lp-tabular truncate font-medium text-[#7c6556] ${
                      isEditing ? 'text-[11px]' : 'text-[10px] leading-none'
                    }`}
                  >
                    {remaining}
                  </span>
                )}
              </div>

              {isOwn && !isEditing && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="map-pin-edit-button"
                    onClick={() => onStartEdit(pin.id)}
                    aria-label="Edit pinned note"
                    title="Edit note"
                    className="lp-pin-action-btn lp-pin-action-btn-left flex h-6 w-6 items-center justify-center rounded-full text-[#5d4639] transition-colors hover:bg-[#2a1d18]/10 active:scale-95"
                  >
                    <PencilIcon size={PIN_ACTION_ICON_WORLD} />
                  </button>
                  <button
                    type="button"
                    data-testid="map-pin-delete-button"
                    onClick={() => void onDelete(pin.id)}
                    aria-label="Delete pinned note"
                    title="Delete note"
                    className="lp-pin-action-btn lp-pin-action-btn-right flex h-6 w-6 items-center justify-center rounded-full text-[#8d3c32] transition-colors hover:bg-[#c84f40]/15 active:scale-95"
                  >
                    <TrashIcon size={PIN_ACTION_ICON_WORLD} />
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
                      className="inline-flex min-h-11 items-center justify-center rounded-full px-3 py-1 text-[11px] font-medium text-[#6e5648] transition-colors hover:bg-[#2a1d18]/8 sm:min-h-8"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!canSave}
                      className="inline-flex min-h-11 items-center justify-center rounded-full bg-[#2a1d18] px-3.5 py-1 text-[11px] font-semibold text-[#fbf4e6] transition-opacity hover:opacity-90 disabled:opacity-40 sm:min-h-8"
                    >
                      Save
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <p
                data-testid="map-pin-text"
                className="mt-[3px] break-words whitespace-pre-wrap px-[1px] text-[12px] leading-[1.32] font-medium text-[#2a1d18]"
              >
                {pin.text}
              </p>
            )}

            <span
              aria-hidden="true"
              className={`lp-pin-card-tail pointer-events-none absolute -translate-x-1/2 rotate-45 ${
                isEditing ? '-bottom-[5px] h-2.5 w-2.5' : '-bottom-[4px] h-2 w-2'
              } ${isEditing && editShift.detached ? 'opacity-0' : ''}`}
            />
          </article>
        ) : (
          // Collapsed pins are display-only and never capture taps, so tapping on or
          // near a pin walks the avatar there; it unwraps only on walk proximity.
          <div
            role="img"
            data-testid="map-pin-collapsed"
            data-pin-id={pin.id}
            data-pin-scale-mode="world"
            aria-label="Pinned note. Walk closer to read it"
            className={`lp-pin-badge pointer-events-none absolute bottom-[3px] left-0 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full text-[#8a5a32] ${
              interactive ? '' : 'opacity-65'
            }`}
          >
            <MailIcon size={PIN_COLLAPSED_ICON_WORLD} />
          </div>
        )}
      </div>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 h-[4px] w-[14px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#1a110d]/35 blur-[1px]"
      />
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
  useCameraTransform(worldRef, view, syncPinBubbleScaleVars, syncDeckVars);

  const pins = usePinStore((state) => state.pins);
  const pendingPoint = usePinStore((state) => state.pendingPoint);
  const placementMode = usePinStore((state) => state.placementMode);
  const editingPinId = usePinStore((state) => state.editingPinId);
  const hydratedEpoch = usePinStore((state) => state.hydratedEpoch);
  const buildModeActive = useBuildStore((state) => state.buildModeActive);

  const userId = useWorldStore((state) => state.userId);
  const localPlayerX = useWorldStore((state) => state.localPlayer.x);
  const localPlayerY = useWorldStore((state) => state.localPlayer.y);
  const localPlayerZ = useWorldStore((state) => state.localPlayer.z);

  const placed = useMemo(() => pins.map((pin) => {
    const ground = pinGround(grid, { x: pin.world_x, y: pin.world_y, z: pin.world_z });
    return { id: pin.id, pin, ground, floor: pinFloorOf(grid, ground) };
  }), [pins, grid]);

  const actorId = userId ?? LOCAL_PIN_AUTHOR_ID;
  const nowMs = useNowTick(pins.length > 0);
  const keyboardInset = useVisualViewportInset(editingPinId !== null);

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
      pins: placed,
      playerPos: { x: localPlayerX, y: localPlayerY, z: localPlayerZ },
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

    // Walking away folds the note back, so an in-progress edit ends with it.
    const editing = usePinStore.getState().editingPinId;
    if (editing && !snapshot.expandedIds.has(editing)) {
      usePinStore.getState().cancelEditing();
    }
  }, [placed, localPlayerX, localPlayerY, localPlayerZ, hydratedEpoch]);

  const { startEditing, cancelEditing, updatePin, deletePin } = usePinStore.getState();

  const interactive = !buildModeActive && !placementMode;

  const pendingScreen = pendingPoint
    ? worldToScreen(pinGround(grid, pendingPoint), WORLD_PIXELS)
    : null;

  return (
    <div ref={worldRef} className="lp-world" data-testid="map-pins-world">
      {placed.map(({ pin, ground, floor }) => (
        <MapPinItem
          key={pin.id}
          pin={pin}
          ground={ground}
          floor={floor}
          expanded={expandedIds.has(pin.id)}
          isOwn={isPinAuthor(pin, actorId)}
          isEditing={editingPinId === pin.id}
          interactive={interactive}
          nowMs={nowMs}
          view={view}
          keyboardInset={editingPinId === pin.id ? keyboardInset : 0}
          onStartEdit={startEditing}
          onCancelEdit={cancelEditing}
          onSaveEdit={updatePin}
          onDelete={deletePin}
        />
      ))}

      {pendingScreen && (
        <div
          data-testid="map-pin-preview"
          data-pin-scale-mode="world"
          className="pointer-events-none absolute"
          style={{ left: pendingScreen.x, top: pendingScreen.y, zIndex: PIN_PREVIEW_Z }}
        >
          <div className="lp-pin-badge lp-placing absolute bottom-[3px] left-0 flex h-7 w-7 -translate-x-1/2 items-center justify-center rounded-full text-[#8a5a32] ring-[1.5px] ring-[var(--lp-accent-honey)]">
            <MailIcon size={PIN_PREVIEW_ICON_WORLD} />
          </div>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 h-[4px] w-[14px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#1a110d]/35 blur-[1px]"
          />
        </div>
      )}
    </div>
  );
}
