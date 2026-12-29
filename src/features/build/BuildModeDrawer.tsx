'use client';

import { useState } from 'react';
import { CheckIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { MoveIcon, RotateIcon, TrashIcon, UndoIcon } from '../shared/icons';
import { GlassDrawer, ICON_BUTTON, Notice, QUIET, QUIET_BUTTON, Tabs } from '../shared/ui';
import { useBuildStore } from './buildStore';
import { CATALOG, CATALOG_CATEGORIES, findCatalogItem, findVariant, type CatalogCategory } from './catalog';
import { FurnitureSprite } from './FurnitureSprite';

/** `onClose` leaves build mode. What has been changed stays. */
export function BuildModeDrawer({ onClose }: { onClose: () => void }) {
  const [category, setCategory] = useState<CatalogCategory>('seating');
  const catalogId = useBuildStore((state) => state.selectedCatalogItemId);
  const selectedVariant = useBuildStore((state) => state.selectedVariant);
  const placement = useBuildStore((state) =>
    state.placements.find((row) => row.id === state.selectedPlacementId));
  const moving = useBuildStore((state) => state.moving);
  const rotation = useBuildStore((state) => state.rotation);
  const canUndo = useBuildStore((state) => state.undoStack.length > 0);
  const notice = useBuildStore((state) => state.notice);
  const {
    selectCatalogItem, setVariant, rotate, startMoving, removeSelected, undo, cancel, stepBack, setNotice,
  } = useBuildStore.getState();

  const placing = findCatalogItem(catalogId);
  const item = placing ?? findCatalogItem(placement?.catalog_item_id);
  const variant = item && findVariant(item, placing ? selectedVariant : placement?.variant);
  const hint = placing
    ? 'Tap the floor to place it'
    : moving
      ? 'Tap where it should go'
      : item
        ? item.label
        : 'Pick something, or tap what’s already there';

  return (
    <GlassDrawer
      title="Build"
      placement="bottom"
      // Done is the way out here.
      closeButton={false}
      onClose={onClose}
      onEscape={stepBack}
      actions={
        <>
          <button type="button" onClick={undo} disabled={!canUndo} className={`${QUIET_BUTTON} mr-1`}>
            <UndoIcon size={15} />
            Undo
          </button>
          {canUndo && (
            <button
              type="button"
              onClick={() => {
                cancel();
                onClose();
              }}
              className={`${QUIET_BUTTON} mr-1`}
            >
              Discard
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--lp-cream)] px-4 text-[13px] font-semibold text-[var(--lp-espresso)] hover:opacity-90 sm:min-h-10"
          >
            <CheckIcon size={15} />
            Done
          </button>
        </>
      }
    >
      <Notice text={notice} onDismiss={() => setNotice(null)} />
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 px-5 pb-1">
        <p
          aria-live="polite"
          className={`min-w-[100px] flex-1 py-1.5 text-[13px] leading-snug ${item ? '' : QUIET}`}
        >
          {hint}
        </p>
        {item && variant && (
          <div className="flex max-w-full flex-wrap items-center" role="group" aria-label="Color">
            {item.variants.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => {
                  audioEngine.play('ui.inspectorTap');
                  setVariant(option.id);
                }}
                aria-pressed={option.id === variant.id}
                aria-label={option.label}
                title={option.label}
                className="flex h-11 w-11 items-center justify-center sm:h-10 sm:w-8"
              >
                <span
                  aria-hidden="true"
                  className={`h-5 w-5 rounded-full ${
                    option.id === variant.id
                      ? 'shadow-[0_0_0_2px_var(--lp-espresso),0_0_0_3.5px_var(--lp-cream)]'
                      : 'shadow-[inset_0_0_0_1px_rgba(255,246,232,0.3)]'
                  }`}
                  style={{ background: option.main }}
                />
              </button>
            ))}
          </div>
        )}
        <div className="-mr-2 flex shrink-0 items-center gap-1" role="toolbar" aria-label="Arrange">
          <button type="button" onClick={rotate} disabled={!item} aria-label="Rotate" title="Rotate" className={ICON_BUTTON}>
            <RotateIcon />
          </button>
          <button
            type="button" onClick={startMoving} disabled={!placement} aria-pressed={moving}
            aria-label="Move" title="Move" className={`${ICON_BUTTON} aria-pressed:bg-[var(--lp-glass-ink)]/14`}
          >
            <MoveIcon />
          </button>
          <button
            type="button" onClick={removeSelected} disabled={!placement}
            aria-label="Remove" title="Remove" className={ICON_BUTTON}
          >
            <TrashIcon />
          </button>
        </div>
      </div>
      <Tabs label="Catalog" items={CATALOG_CATEGORIES} value={category} onChange={setCategory} />
      <ul
        className="flex shrink-0 gap-1 overflow-x-auto overscroll-contain px-4 pt-2 [scrollbar-width:none]"
        style={{ paddingBottom: 'calc(var(--safe-bottom) + 12px)' }}
      >
        {CATALOG.filter((entry) => entry.category === category).map((entry) => {
          const chosen = entry.id === catalogId;
          return (
            <li key={entry.id} className="shrink-0">
              <button
                type="button"
                aria-pressed={chosen}
                onClick={() => {
                  audioEngine.play('ui.inspectorTap');
                  selectCatalogItem(chosen ? null : entry.id);
                }}
                className={`flex w-[92px] flex-col items-center gap-1 rounded-2xl px-1.5 pb-2 pt-1.5 text-center text-[11px] font-medium leading-tight transition-colors ${
                  chosen
                    ? 'bg-[var(--lp-glass-ink)]/14 text-[var(--lp-glass-ink)]'
                    : `${QUIET} hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]`
                }`}
              >
                <span className="block h-[54px] w-full">
                  <FurnitureSprite
                    item={entry}
                    variant={chosen ? selectedVariant : null}
                    rotation={chosen ? rotation : 0}
                    icon
                  />
                </span>
                {entry.label}
              </button>
            </li>
          );
        })}
      </ul>
    </GlassDrawer>
  );
}
