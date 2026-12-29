'use client';

import { useState, type ReactNode, type RefObject } from 'react';
import { CheckIcon, CloseIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { MoreIcon, MoveIcon, PutAwayIcon, RotateIcon, TrashIcon, WarningIcon } from '../shared/icons';
import type { WorldView } from '../shared/worldView';
import { levelOf } from './arrange';
import { framePoint } from './buildCamera';
import { BUILD_LEVELS, PREVIEW_REASONS } from './buildGrid';
import { canRotateItem, isMapItem } from './buildItem';
import {
  handOf, isDeletable, itemOf, previewOf, rescueFor, stuckIn, useBuildStore, worldCenterOf,
} from './buildStore';
import { findVariant, type CatalogItem } from './catalog';

function Swatches({ item, variant }: { item: CatalogItem; variant: string | null }) {
  const chosen = findVariant(item, variant);
  return (
    <div className="flex max-w-full flex-wrap items-center" role="group" aria-label="Color">
      {item.variants.map((option) => (
        <button
          key={option.id}
          type="button"
          onClick={() => {
            audioEngine.play('ui.inspectorTap');
            useBuildStore.getState().setVariant(option.id);
          }}
          aria-pressed={option.id === chosen.id}
          aria-label={option.label}
          title={option.label}
          className="flex h-11 w-11 items-center justify-center sm:h-10 sm:w-8 pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <span
            aria-hidden="true"
            className={`h-5 w-5 rounded-full ${
              option.id === chosen.id
                ? 'shadow-[0_0_0_2px_var(--lp-espresso),0_0_0_3.5px_var(--lp-cream)]'
                : 'shadow-[inset_0_0_0_1px_rgba(255,246,232,0.3)]'
            }`}
            style={{ background: option.main }}
          />
        </button>
      ))}
    </div>
  );
}

function Action({
  label, keys, onClick, disabled, primary, expanded, children,
}: {
  label: string;
  keys?: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  /** For a button that shows more of them. */
  expanded?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      title={keys ? `${label} (${keys})` : label}
      className={`flex h-11 min-w-11 flex-1 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold transition-colors disabled:cursor-default ${
        primary
          ? 'bg-[var(--lp-live)] text-[var(--lp-espresso)] enabled:hover:opacity-90 disabled:bg-[var(--lp-glass-wash)] disabled:text-[var(--lp-glass-muted)]'
          : 'bg-[var(--lp-glass-wash)] text-[var(--lp-glass-ink)] enabled:hover:bg-[var(--lp-glass-ink)]/16 disabled:opacity-40'
      }`}
    >
      {children}
      {label}
    </button>
  );
}

/** What can be done with the item in hand, or with the selected one. It leaves while something is dragged. */
export function BuildActionCard({ view }: { view?: RefObject<WorldView | null> } = {}) {
  const hand = useBuildStore((state) => handOf(state)?.item);
  const layout = useBuildStore((state) => state.layout);
  const selectedKey = useBuildStore((state) => state.selectedKey);
  const freshVariant = useBuildStore((state) => state.selectedVariant);
  const preview = useBuildStore(previewOf);
  const dragging = useBuildStore((state) => state.dragging);
  const stuck = useBuildStore(stuckIn);
  const rescue = useBuildStore(rescueFor);
  /** The key of what the rest of the buttons are shown for. */
  const [more, setMore] = useState<string | null>(null);
  /** The key that was just rescued, so the rescue button becomes "Next stuck item (N)" in place. */
  const [rescuedKey, setRescuedKey] = useState<string | null>(null);
  if (rescuedKey !== null && rescuedKey !== selectedKey) setRescuedKey(null);
  const {
    confirm, stepBack, rotate, startMoving, removeSelected, storeSelected, askToDelete, rescue: rescueItem, select,
  } = useBuildStore.getState();
  const selected = itemOf(layout, selectedKey);
  const item = hand ?? selected?.item;
  if (!item) return null;

  // The room for buttons is small. In hand, furniture that can be had again from the catalog has only one way out.
  // Non-deletable structural routes (stairs, lounge steps) can be moved, never stored or deleted.
  const canStore = selected !== null && levelOf(layout, selectedKey!) !== null &&
    (!isMapItem(item) ? !hand : item.deletable);

  // Away from Store, which can be undone.
  const canDelete = !hand && isDeletable(selectedKey);
  const showsMore = canDelete && more === selectedKey;
  const canRotate = canRotateItem(item);

  const stuckEntry = !hand && selectedKey ? stuck.find(({ key }) => key === selectedKey) : undefined;
  const showNext = !hand && !stuckEntry && rescuedKey !== null && rescuedKey === selectedKey && stuck.length > 0;
  const currentLevel = selectedKey ? levelOf(layout, selectedKey) : null;
  const rescueFloor = rescue ? (BUILD_LEVELS.find(({ id }) => id === rescue.level)?.label ?? rescue.level) : null;
  const rescueButtonLabel = stuckEntry && rescue
    ? (rescue.level !== currentLevel ? `Move to free spot on ${rescueFloor}` : 'Move to nearest free spot')
    : showNext
      ? `Next stuck item (${stuck.length})`
      : null;

  function onRescueAction() {
    if (stuckEntry && selectedKey) {
      if (rescueItem(selectedKey)) {
        setRescuedKey(selectedKey);
        framePoint(view?.current, worldCenterOf(useBuildStore.getState().layout, selectedKey));
      }
      return;
    }
    const next = stuck[0];
    if (!next) return;
    audioEngine.play('ui.inspectorTap');
    setRescuedKey(null);
    select(next.key);
    framePoint(view?.current, worldCenterOf(useBuildStore.getState().layout, next.key));
  }

  const status = !hand
    ? (stuckEntry ? `Stuck: ${PREVIEW_REASONS[stuckEntry.problem]}` : 'Placed')
    : !preview
      ? (isMapItem(item) && item.mounted ? 'Tap a wall or mount to place it'
        : isMapItem(item) && item.structureKind === 'main_staircase' ? 'Tap a loft edge to place the stairs'
          : isMapItem(item) && item.structureKind === 'lounge_steps' ? 'Tap a lounge edge to place the steps'
            : isMapItem(item) && item.structureKind === 'column' ? 'Tap under the loft to place it'
              : 'Tap the floor to place it')
      : preview.ok ? 'Fits here'
        : PREVIEW_REASONS[preview.reason!];
  const tone = !hand
    ? (stuckEntry ? 'text-[#ffd27d]' : 'text-[var(--lp-glass-muted)]')
    : !preview ? 'text-[var(--lp-glass-muted)]' : preview.ok ? 'text-[var(--lp-live)]' : 'text-[#ffa595]';

  return (
    <section
      aria-label={item.label}
      data-build-card=""
      data-dragging={dragging || undefined}
      className="lp-build-card lp-glass-panel lp-arrive flex flex-col gap-1.5 rounded-[22px] p-2"
    >
      <div className="flex items-center gap-2 pl-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold leading-tight tracking-[-0.01em]">{item.label}</p>
          <p role="status" className={`flex items-center gap-1 text-[12px] font-medium leading-snug ${tone}`}>
            {hand && preview && (preview.ok ? <CheckIcon size={12} /> : <CloseIcon size={12} />)}
            {!hand && stuckEntry && <WarningIcon size={12} />}
            {status}
          </p>
        </div>
        {!isMapItem(item) && <Swatches item={item} variant={selected ? selected.variant : freshVariant} />}
      </div>
      {/* A click leaves the focus on the map, so that Enter still confirms after it. */}
      <div role="toolbar" aria-label="Arrange" onMouseDown={(event) => event.preventDefault()} className="flex gap-1.5">
        {hand && <Action label="Cancel" keys="Esc" onClick={stepBack}><CloseIcon size={14} /></Action>}
        {selected && !isMapItem(item) && (
          <Action label="Remove" keys="Delete" onClick={removeSelected}><TrashIcon size={16} /></Action>
        )}
        {canStore && <Action label="Store" onClick={storeSelected}><PutAwayIcon size={16} /></Action>}
        <Action label="Rotate" keys="R" disabled={!canRotate} onClick={rotate}><RotateIcon size={16} /></Action>
        {hand
          ? <Action label="Confirm" keys="Enter" primary disabled={!preview?.ok} onClick={confirm}><CheckIcon size={15} /></Action>
          : <Action label="Move" keys="Arrow keys" onClick={startMoving}><MoveIcon size={16} /></Action>}
        {canDelete && (
          <Action label="More" expanded={showsMore} onClick={() => setMore(showsMore ? null : selectedKey)}>
            <MoreIcon size={16} />
          </Action>
        )}
      </div>
      {rescueButtonLabel && (
        <button
          type="button"
          data-rescue-action={stuckEntry ? 'move' : 'next'}
          onClick={onRescueAction}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-[var(--lp-live)] px-3 text-[13px] font-semibold text-[var(--lp-espresso)] transition-colors hover:opacity-90"
        >
          {rescueButtonLabel}
        </button>
      )}
      {!hand && stuckEntry && !rescue && (
        <p role="status" data-rescue-none="" className="px-2 py-1 text-center text-[12.5px] font-medium text-[#ffa595]">
          No free spot for this. Make room, or store it.
        </p>
      )}
      {showsMore && (
        <button
          type="button"
          onClick={() => askToDelete(selectedKey!)}
          className="flex h-11 items-center justify-center gap-1.5 rounded-full border border-[#ffa595]/40 px-3 text-[13px] font-semibold text-[#ffa595] transition-colors hover:bg-[#ffa595]/12"
        >
          <TrashIcon size={16} />
          Delete forever…
        </button>
      )}
    </section>
  );
}
