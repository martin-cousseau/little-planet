'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import {
  LOCAL_PLAYER_LABEL,
  useWorldStore,
  WARDROBE_CATALOG,
  type AvatarTarget,
  type WardrobeSwatchItem,
} from '@/store/worldStore';
import { resolveNb3Presentation } from '@/engine/paperDoll';
import { CheckIcon, PencilIcon } from './icons';
import { Nb3CharacterPreview } from './Nb3CharacterPreview';
import { findSwatch } from './PaperDoll';
import { PartnerRenameForm } from './PartnerRename';

type WardrobeTab = 'body-hair' | 'tops' | 'bottoms' | 'accessories' | 'sets';

const WARDROBE_TABS: { id: WardrobeTab; label: string }[] = [
  { id: 'body-hair', label: 'Body & Hair' },
  { id: 'tops', label: 'Tops' },
  { id: 'bottoms', label: 'Bottoms' },
  { id: 'accessories', label: 'Accessories' },
  { id: 'sets', label: 'Sets' },
];

/** The two tones of a fabric, or a struck-out circle for wearing nothing. */
function fabric({ id, hex, accentHex }: WardrobeSwatchItem): string {
  if (id === 'none') {
    return 'linear-gradient(to top right, transparent calc(50% - 0.75px), var(--lp-sheet-muted) calc(50% - 0.25px) calc(50% + 0.25px), transparent calc(50% + 0.75px))';
  }
  return accentHex ? `linear-gradient(135deg, ${hex} 50%, ${accentHex} 50%)` : hex;
}

/** A chip of color. The chosen one gets a fine ink ring with paper showing in between. */
function Chip({ background, active, size }: { background: string; active: boolean; size: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block shrink-0 rounded-full transition-shadow duration-150 ${size} ${
        active
          ? 'shadow-[0_0_0_3px_var(--lp-sheet-bg),0_0_0_4.5px_var(--lp-sheet-ink)]'
          : 'shadow-[inset_0_0_0_1px_var(--lp-sheet-border)]'
      }`}
      style={{ background }}
    />
  );
}

interface ColorRowProps {
  title: string;
  /** Starts each accessible name, as in "Skin tone: Porcelain". */
  labelPrefix: string;
  items: WardrobeSwatchItem[];
  selectedId: string;
  onSelect: (id: string) => void;
}

function ColorRow({ title, labelPrefix, items, selectedId, onSelect }: ColorRowProps) {
  return (
    <div>
      <p className={GROUP_TITLE}>{title}</p>
      <div className="flex justify-between">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            title={item.label}
            aria-label={`${labelPrefix}: ${item.label}`}
            aria-pressed={selectedId === item.id}
            className="relative rounded-full py-1.5 after:absolute after:-inset-x-2 after:inset-y-0"
          >
            <Chip background={item.hex} active={selectedId === item.id} size="h-9 w-9" />
          </button>
        ))}
      </div>
    </div>
  );
}

interface GarmentGridProps {
  items: WardrobeSwatchItem[];
  selectedId: string;
  onSelect: (id: string) => void;
}

function GarmentGrid({ items, selectedId, onSelect }: GarmentGridProps) {
  return (
    <div className="-mx-1.5 grid grid-cols-3 gap-y-2">
      {items.map((item) => {
        const active = selectedId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-pressed={active}
            className={`flex flex-col items-center gap-2.5 rounded-2xl px-1 pb-2 pt-2.5 text-center text-xs font-medium leading-tight transition-colors ${
              active
                ? 'text-[var(--lp-sheet-ink)]'
                : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
            }`}
          >
            <Chip background={fabric(item)} active={active} size="h-[52px] w-[52px]" />
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

const GROUP_TITLE = 'mb-1 text-xs font-medium text-[var(--lp-sheet-muted)]';

export interface WardrobeSheetProps {
  onClose: () => void;
  onOutfitChange?: (nextOutfit: OutfitConfig, target: AvatarTarget) => void;
  /** The new nickname is already in the store. */
  onRenamePartner?: () => void;
}

export function WardrobeSheet({ onClose, onOutfitChange, onRenamePartner }: WardrobeSheetProps) {
  const [target, setTarget] = useState<AvatarTarget>('me');
  const [renaming, setRenaming] = useState(false);
  const outfit = useWorldStore((state) =>
    target === 'me' ? state.localPlayer.outfit : state.partner.outfit,
  );
  const partnerNickname = useWorldStore((state) => state.partnerNickname);
  const partnerUserId = useWorldStore((state) => state.partnerUserId);
  const spaceMembers = useWorldStore((state) => state.spaceMembers);
  const selectPartner = useWorldStore((state) => state.selectPartner);
  // Signed in, but nobody has joined yet: there is no wardrobe to save to.
  const partnerMissing = useWorldStore(
    (state) => state.spaceId !== null && state.partnerUserId === null,
  );
  const updateOutfitPart = useWorldStore((state) => state.updateOutfitPart);
  const applyOutfitPreset = useWorldStore((state) => state.applyOutfitPreset);
  const presentation = resolveNb3Presentation(outfit);

  const [activeTab, setActiveTab] = useState<WardrobeTab>('body-hair');
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const touchStartYRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);

  // The keyboard goes in with the player, and back to the button they came from.
  // That one loses the focus as soon as the HUD goes inert, so it is noted before.
  const [opener] = useState(() =>
    typeof document === 'undefined' ? null : document.activeElement,
  );
  useEffect(() => {
    dialogRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [opener]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const notifyOutfitChange = useCallback(() => {
    const { localPlayer, partner } = useWorldStore.getState();
    onOutfitChange?.({ ...(target === 'me' ? localPlayer : partner).outfit }, target);
  }, [onOutfitChange, target]);

  const handleSelectPart = useCallback(
    <K extends keyof OutfitConfig>(part: K, value: OutfitConfig[K]) => {
      updateOutfitPart(part, value, target);
      notifyOutfitChange();
    },
    [notifyOutfitChange, target, updateOutfitPart],
  );

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      applyOutfitPreset(presetId, target);
      notifyOutfitChange();
    },
    [applyOutfitPreset, notifyOutfitChange, target],
  );

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const firstTouch = event.touches[0];
    if (!firstTouch) return;
    touchStartYRef.current = firstTouch.clientY;
  };

  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const startY = touchStartYRef.current;
    const currentTouch = event.touches[0];
    if (startY === null || !currentTouch) return;
    const delta = currentTouch.clientY - startY;
    if (delta > 0) {
      setDragOffsetY(Math.min(delta, 220));
    }
  };

  const handleTouchEnd = () => {
    if (dragOffsetY > 90) {
      onClose();
    }
    setDragOffsetY(0);
    touchStartYRef.current = null;
  };

  const summary = useMemo(() => {
    const topLabel = findSwatch(WARDROBE_CATALOG.tops, outfit.top).label;
    const bottomLabel = findSwatch(WARDROBE_CATALOG.bottoms, outfit.bottom).label;
    return `${topLabel} and ${bottomLabel}`;
  }, [outfit.bottom, outfit.top]);

  const activeSwatches = useMemo(() => {
    const colors = [
      findSwatch(WARDROBE_CATALOG.skinTones, outfit.skinTone).hex,
      findSwatch(WARDROBE_CATALOG.hairColors, outfit.hairColor).hex,
      findSwatch(WARDROBE_CATALOG.tops, outfit.top).hex,
      findSwatch(WARDROBE_CATALOG.bottoms, outfit.bottom).hex,
    ];
    if (outfit.accessory && outfit.accessory !== 'none') {
      colors.push(findSwatch(WARDROBE_CATALOG.accessories, outfit.accessory).hex);
    }
    return colors;
  }, [outfit.accessory, outfit.bottom, outfit.hairColor, outfit.skinTone, outfit.top]);

  return (
    <div className="pointer-events-auto fixed inset-0 z-40 flex items-end justify-center md:items-start md:justify-end">
      {/* Tap-to-dismiss backdrop. Not blurred, so the avatar in the world stays in view. */}
      <button
        type="button"
        aria-label="Close wardrobe backdrop"
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-[#1a1310]/25 md:bg-transparent"
      />

      {/* Paper: a bottom sheet on phones, a drawer on the right on desktop */}
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Wardrobe"
        className="lp-sheet relative flex max-h-[82dvh] w-full flex-col rounded-t-[26px] border-b-0 shadow-[0_-6px_40px_rgba(20,12,8,0.24)] md:m-3.5 md:max-h-[calc(100dvh-28px)] outline-none md:w-[392px] md:rounded-[26px] md:border-b md:shadow-[0_12px_48px_rgba(20,12,8,0.32)]"
        style={{
          paddingBottom: 'calc(var(--safe-bottom) + 14px)',
          transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
          transition: dragOffsetY > 0 ? 'none' : 'transform 180ms var(--lp-ease-spring)',
        }}
      >
        {/* Mobile drag handle */}
        <div
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="flex shrink-0 cursor-grab touch-none justify-center pb-2 pt-2.5 md:hidden"
        >
          <span
            aria-hidden="true"
            className="h-1 w-9 rounded-full bg-[var(--lp-sheet-ink)]/15"
          />
        </div>

        <div className="flex shrink-0 items-center justify-between pb-2 pl-5 pr-2 md:pt-3">
          <h2 className="text-[17px] font-semibold tracking-[-0.015em]">Wardrobe</h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 items-center rounded-full px-3 text-sm font-semibold transition-opacity hover:opacity-65"
          >
            Done
          </button>
        </div>

        {/* Whose outfit: Me | <partnerNickname> */}
        <div className="shrink-0 px-5">
          {/* Include the 1px top and bottom borders so inner phone controls are 44px tall. */}
          <div className="relative flex h-[46px] rounded-[13px] border border-transparent bg-[var(--lp-sheet-card)] focus-within:border-[var(--lp-sheet-border)] sm:h-10">
            {renaming ? (
              <div className="flex min-w-0 flex-1 items-center sm:pr-1">
                <PartnerRenameForm onRenamed={onRenamePartner} onClose={() => setRenaming(false)} />
              </div>
            ) : (
              <>
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-[2px] left-[2px] w-[calc(50%-2px)] rounded-[11px] bg-[var(--lp-sheet-raised)] shadow-[0_1px_3px_rgba(35,26,23,0.12)] transition-transform duration-200 ease-[var(--lp-ease-spring)] ${
                    target === 'partner' ? 'translate-x-full' : ''
                  }`}
                />
                {(['me', 'partner'] as const).map((option) => {
                  const isSelected = target === option;
                  const label = option === 'me' ? LOCAL_PLAYER_LABEL : partnerNickname;
                  return (
                    <div key={option} className="relative flex min-w-0 flex-1">
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        aria-label={`Dress ${label}`}
                        onClick={() => setTarget(option)}
                        className={`min-w-0 flex-1 truncate rounded-[11px] text-[13px] font-semibold transition-colors sm:px-9 ${option === 'partner' ? 'pl-3 pr-11' : 'px-3'} ${
                          isSelected
                            ? 'text-[var(--lp-sheet-ink)]'
                            : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                        }`}
                      >
                        {label}
                      </button>
                      {option === 'partner' && (
                        <button
                          type="button"
                          onClick={() => setRenaming(true)}
                          aria-label={`Rename ${partnerNickname}`}
                          title="Rename"
                          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-[11px] text-[var(--lp-sheet-muted)] transition-colors hover:text-[var(--lp-sheet-ink)] sm:w-10"
                        >
                          <PencilIcon size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
          {target === 'partner' && spaceMembers.length > 1 && (
            <div
              role="group"
              aria-label="Choose member to dress"
              className="mt-2 flex flex-wrap items-center gap-1.5"
            >
              {spaceMembers.map((member) => {
                const selected = member.userId === partnerUserId;
                return (
                  <button
                    key={member.userId}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectPartner(member.userId)}
                    className={`flex h-11 min-w-11 max-w-[160px] items-center justify-center gap-1.5 sm:min-w-0 rounded-full px-2.5 text-xs font-medium transition-colors sm:h-7 ${
                      selected
                        ? 'bg-[var(--lp-sheet-ink)] text-[var(--lp-sheet-bg)]'
                        : 'bg-[var(--lp-sheet-card)] text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        member.online ? 'bg-[var(--lp-live)]' : 'bg-current opacity-40'
                      }`}
                    />
                    <span className="truncate">{member.displayName}</span>
                  </button>
                );
              })}
            </div>
          )}
          {target === 'partner' && partnerMissing && (
            <p className="mt-2.5 text-xs leading-relaxed text-[var(--lp-sheet-muted)]">
              Your partner hasn’t joined yet, so this look is only a preview and won’t be saved.
            </p>
          )}
        </div>

        {/* On a short screen the avatar in the world is the mirror. The pickers need the room. */}
        <div className="flex shrink-0 flex-col items-center px-5 pb-4 pt-3 [@media(max-height:700px)]:hidden">
          <div className="px-10 dark:bg-[radial-gradient(closest-side,rgba(245,237,228,0.17),transparent)]">
            <Nb3CharacterPreview
              presentation={presentation}
              outfit={outfit}
              variant="full"
              ariaLabel="Live avatar outfit preview"
              className="h-[156px] w-[104px] [@media(max-height:720px)]:h-[132px] [@media(max-height:720px)]:w-[88px]"
            />
          </div>
          <div className="mt-1 flex max-w-full items-center gap-2">
            <span aria-hidden="true" className="flex shrink-0 items-center gap-1">
              {activeSwatches.map((hex, index) => (
                <span
                  key={`${hex}-${index}`}
                  className="h-2.5 w-2.5 rounded-full shadow-[inset_0_0_0_1px_var(--lp-sheet-border)]"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </span>
            <p className="truncate text-[13px] text-[var(--lp-sheet-muted)]">{summary}</p>
          </div>
        </div>

        <div className="shrink-0 border-b border-[var(--lp-sheet-border)] px-5 [@media(max-height:700px)]:mt-2">
          <div
            role="tablist"
            aria-label="Wardrobe categories"
            className="flex justify-between gap-2 overflow-x-auto text-[13px] [scrollbar-width:none] max-[359px]:text-xs sm:gap-3"
          >
            {WARDROBE_TABS.map((tab) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`h-11 min-w-11 shrink-0 border-b-[1.5px] text-center font-semibold tracking-[-0.01em] transition-colors sm:h-10 sm:min-w-0 ${
                    isSelected
                      ? 'border-[var(--lp-sheet-ink)] text-[var(--lp-sheet-ink)]'
                      : 'border-transparent text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* One height for every tab, so that the sheet does not jump between them */}
        <div className="h-[290px] min-h-0 overflow-y-auto overscroll-contain px-5 pt-4">
          {activeTab === 'body-hair' && (
            <div className="space-y-4">
              <div>
                <p className={GROUP_TITLE}>Avatar style</p>
                <div
                  role="group"
                  aria-label="Avatar style"
                  className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--lp-sheet-card)] p-1"
                >
                  {(
                    [
                      { id: 'male', label: 'Male' },
                      { id: 'female', label: 'Female' },
                    ] as const
                  ).map((option) => {
                    const active = presentation === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => handleSelectPart('presentation', option.id)}
                        className={`h-11 rounded-[9px] text-[13px] font-semibold transition-colors sm:h-9 ${
                          active
                            ? 'bg-[var(--lp-sheet-raised)] text-[var(--lp-sheet-ink)] shadow-[0_1px_3px_rgba(35,26,23,0.12)]'
                            : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <ColorRow
                title="Skin tone"
                labelPrefix="Skin tone"
                items={WARDROBE_CATALOG.skinTones}
                selectedId={outfit.skinTone}
                onSelect={(id) => handleSelectPart('skinTone', id)}
              />
              <ColorRow
                title="Hair color"
                labelPrefix="Hair color"
                items={WARDROBE_CATALOG.hairColors}
                selectedId={outfit.hairColor}
                onSelect={(id) => handleSelectPart('hairColor', id)}
              />
              <div>
                <p className={GROUP_TITLE}>Hair style</p>
                <div className="grid grid-cols-3 gap-1">
                  {WARDROBE_CATALOG.hairStyles.map((style) => {
                    const active = outfit.hairStyle === style.id;
                    return (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() => handleSelectPart('hairStyle', style.id)}
                        aria-pressed={active}
                        className={`h-11 truncate rounded-xl px-1.5 text-[13px] font-medium transition-colors sm:h-10 ${
                          active
                            ? 'bg-[var(--lp-sheet-card)] text-[var(--lp-sheet-ink)]'
                            : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                        }`}
                      >
                        {style.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'tops' && (
            <GarmentGrid
              items={WARDROBE_CATALOG.tops}
              selectedId={outfit.top}
              onSelect={(id) => handleSelectPart('top', id)}
            />
          )}

          {activeTab === 'bottoms' && (
            <GarmentGrid
              items={WARDROBE_CATALOG.bottoms}
              selectedId={outfit.bottom}
              onSelect={(id) => handleSelectPart('bottom', id)}
            />
          )}

          {activeTab === 'accessories' && (
            <GarmentGrid
              items={WARDROBE_CATALOG.accessories}
              selectedId={outfit.accessory}
              onSelect={(id) => handleSelectPart('accessory', id)}
            />
          )}

          {activeTab === 'sets' && (
            <div className="-mt-2 divide-y divide-[var(--lp-sheet-border)]">
              {WARDROBE_CATALOG.sets.map((preset) => {
                const isMatching =
                  outfit.top === preset.outfit.top &&
                  outfit.bottom === preset.outfit.bottom &&
                  outfit.accessory === preset.outfit.accessory &&
                  outfit.hairStyle === preset.outfit.hairStyle;

                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    aria-pressed={isMatching}
                    className="flex w-full items-center gap-3 py-3 text-left"
                  >
                    <span aria-hidden="true" className="flex shrink-0 -space-x-2">
                      {preset.swatches.map((hex, index) => (
                        <span
                          key={`${preset.id}-${index}`}
                          className="h-7 w-7 rounded-full shadow-[0_0_0_2px_var(--lp-sheet-bg)]"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-[13px] font-semibold tracking-[-0.01em]">
                        {preset.label}
                        {isMatching && <CheckIcon size={14} />}
                      </span>
                      <span className="mt-0.5 block text-xs text-balance text-[var(--lp-sheet-muted)]">
                        {preset.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
