'use client';

import { useState, type ReactNode } from 'react';
import { CheckIcon, CloseIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { MoreIcon, MoveIcon, PutAwayIcon, RotateIcon, TrashIcon } from '../shared/icons';
import { levelOf } from './arrange';
import { PREVIEW_REASONS } from './buildGrid';
import { canRotateItem, isMapItem } from './buildItem';
import { handOf, isDeletable, itemOf, previewOf, useBuildStore } from './buildStore';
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
export function BuildActionCard() {
  const hand = useBuildStore((state) => handOf(state)?.item);
  const layout = useBuildStore((state) => state.layout);
  const selectedKey = useBuildStore((state) => state.selectedKey);
  const freshVariant = useBuildStore((state) => state.selectedVariant);
  const preview = useBuildStore(previewOf);
  const dragging = useBuildStore((state) => state.dragging);
  /** The key of what the rest of the buttons are shown for. */
  const [more, setMore] = useState<string | null>(null);
  const { confirm, stepBack, rotate, startMoving, removeSelected, storeSelected, askToDelete } = useBuildStore.getState();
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

  const status = !hand ? 'Placed'
    : !preview
      ? (isMapItem(item) && item.mounted ? 'Tap a wall or mount to place it'
        : isMapItem(item) && item.structureKind === 'main_staircase' ? 'Tap a loft edge to place the stairs'
          : isMapItem(item) && item.structureKind === 'lounge_steps' ? 'Tap a lounge edge to place the steps'
            : isMapItem(item) && item.structureKind === 'column' ? 'Tap under the loft to place it'
              : 'Tap the floor to place it')
      : preview.ok ? 'Fits here'
        : PREVIEW_REASONS[preview.reason!];
  const tone = !preview ? 'text-[var(--lp-glass-muted)]' : preview.ok ? 'text-[var(--lp-live)]' : 'text-[#ffa595]';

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
