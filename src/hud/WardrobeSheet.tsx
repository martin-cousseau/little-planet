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
import { PartnerRenameForm, PencilIcon } from './PartnerRename';

type WardrobeTab = 'body-hair' | 'tops' | 'bottoms' | 'accessories' | 'sets';

const WARDROBE_TABS: { id: WardrobeTab; label: string }[] = [
  { id: 'body-hair', label: 'Body & Hair' },
  { id: 'tops', label: 'Tops' },
  { id: 'bottoms', label: 'Bottoms' },
  { id: 'accessories', label: 'Accessories' },
  { id: 'sets', label: 'Sets' },
];

const OUTLINE_PLUM = '#2B1D20';

function findSwatch(items: WardrobeSwatchItem[], id: string): WardrobeSwatchItem {
  const match = items.find((item) => item.id === id);
  if (match) return match;
  return items[0] ?? { id, label: id, hex: '#888888' };
}

interface PaperDollPreviewProps {
  outfit: OutfitConfig;
}

/**
 * Crisp scaled SVG paper-doll preview with studio_64 warm plum outline (#2B1D20)
 * and 2×3 jewel eyes with specular catchlight.
 */
function PaperDollPreview({ outfit }: PaperDollPreviewProps) {
  const skin = findSwatch(WARDROBE_CATALOG.skinTones, outfit.skinTone);
  const hairColor = findSwatch(WARDROBE_CATALOG.hairColors, outfit.hairColor);
  const top = findSwatch(WARDROBE_CATALOG.tops, outfit.top);
  const bottom = findSwatch(WARDROBE_CATALOG.bottoms, outfit.bottom);
  const accessory = findSwatch(WARDROBE_CATALOG.accessories, outfit.accessory);

  const topAccent = top.accentHex ?? top.hex;
  const bottomAccent = bottom.accentHex ?? bottom.hex;
  const isSkirt = outfit.bottom === 'pleated-skirt';

  return (
    <svg
      viewBox="0 0 64 80"
      role="img"
      aria-label="Live avatar outfit preview"
      className="h-36 w-28 select-none drop-shadow-sm"
      shapeRendering="crispEdges"
    >
      {/* Ground contact shadow */}
      <ellipse cx="32" cy="73" rx="15" ry="3.5" fill="rgba(43, 29, 32, 0.18)" />

      {/* Back hair layer for longer styles */}
      {outfit.hairStyle === 'wavy-long' && (
        <path
          d="M17 16 H47 V45 H43 V49 H21 V45 H17 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}
      {outfit.hairStyle === 'soft-bob' && (
        <path
          d="M18 17 H46 V36 H42 V38 H22 V36 H18 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}
      {outfit.hairStyle === 'curly-puff' && (
        <g fill={hairColor.hex} stroke={OUTLINE_PLUM} strokeWidth="1.5">
          <rect x="14" y="13" width="36" height="23" rx="8" />
          <rect x="18" y="8" width="28" height="10" rx="5" />
        </g>
      )}
      {outfit.hairStyle === 'high-bun' && (
        <g fill={hairColor.hex} stroke={OUTLINE_PLUM} strokeWidth="1.5">
          <rect x="25" y="4" width="14" height="10" rx="5" />
          <rect x="20" y="13" width="24" height="14" rx="4" />
        </g>
      )}

      {/* Shoes */}
      <rect
        x="22"
        y="67"
        width="8"
        height="5"
        rx="1.5"
        fill="#3A2B28"
        stroke={OUTLINE_PLUM}
        strokeWidth="1.5"
      />
      <rect
        x="34"
        y="67"
        width="8"
        height="5"
        rx="1.5"
        fill="#3A2B28"
        stroke={OUTLINE_PLUM}
        strokeWidth="1.5"
      />

      {/* Legs / Bottoms */}
      {isSkirt ? (
        <g>
          {/* Exposed calves */}
          <rect
            x="24"
            y="59"
            width="5"
            height="9"
            fill={skin.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.4"
          />
          <rect
            x="35"
            y="59"
            width="5"
            height="9"
            fill={skin.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.4"
          />
          {/* Pleated skirt */}
          <path
            d="M21 51 H43 L46 62 H18 Z"
            fill={bottom.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.5"
          />
          <line x1="27" y1="52" x2="25" y2="61" stroke={bottomAccent} strokeWidth="1.2" />
          <line x1="32" y1="52" x2="32" y2="61" stroke={bottomAccent} strokeWidth="1.2" />
          <line x1="37" y1="52" x2="39" y2="61" stroke={bottomAccent} strokeWidth="1.2" />
        </g>
      ) : (
        <g>
          {/* Waistband */}
          <rect
            x="22"
            y="51"
            width="20"
            height="5"
            fill={bottomAccent}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.5"
          />
          {/* Left leg */}
          <rect
            x="22"
            y="55"
            width="9"
            height="13"
            fill={bottom.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.5"
          />
          {/* Right leg */}
          <rect
            x="33"
            y="55"
            width="9"
            height="13"
            fill={bottom.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.5"
          />
          {outfit.bottom === 'olive-joggers' && (
            <>
              <rect x="22" y="65" width="9" height="3" fill={bottomAccent} />
              <rect x="33" y="65" width="9" height="3" fill={bottomAccent} />
            </>
          )}
        </g>
      )}

      {/* Arms / Sleeves */}
      <rect
        x="15"
        y="38"
        width="6"
        height="13"
        rx="2"
        fill={top.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.5"
      />
      <rect
        x="43"
        y="38"
        width="6"
        height="13"
        rx="2"
        fill={top.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.5"
      />
      {/* Hands */}
      <rect
        x="15.5"
        y="49"
        width="5"
        height="4.5"
        rx="1.5"
        fill={skin.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.3"
      />
      <rect
        x="43.5"
        y="49"
        width="5"
        height="4.5"
        rx="1.5"
        fill={skin.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.3"
      />

      {/* Torso / Top */}
      <rect
        x="21"
        y="36"
        width="22"
        height="17"
        rx="2.5"
        fill={top.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.5"
      />
      {/* Top detail accents */}
      {outfit.top === 'cream-cardigan' && (
        <g>
          <rect x="29" y="37" width="6" height="15" fill="#F8F3EA" />
          <line x1="29" y1="37" x2="29" y2="52" stroke={topAccent} strokeWidth="1.2" />
          <line x1="35" y1="37" x2="35" y2="52" stroke={topAccent} strokeWidth="1.2" />
          <rect x="31.2" y="41" width="1.6" height="1.6" fill={OUTLINE_PLUM} />
          <rect x="31.2" y="46" width="1.6" height="1.6" fill={OUTLINE_PLUM} />
        </g>
      )}
      {outfit.top === 'terracotta-hoodie' && (
        <g>
          <rect
            x="25"
            y="45"
            width="14"
            height="6"
            rx="1.5"
            fill={topAccent}
            stroke={OUTLINE_PLUM}
            strokeWidth="1"
          />
          <line x1="29" y1="37" x2="29" y2="43" stroke="#FAF5EE" strokeWidth="1.2" />
          <line x1="35" y1="37" x2="35" y2="43" stroke="#FAF5EE" strokeWidth="1.2" />
        </g>
      )}
      {outfit.top === 'denim-overshirt' && (
        <g>
          <line x1="32" y1="37" x2="32" y2="52" stroke={topAccent} strokeWidth="1.4" />
          <rect x="24" y="41" width="5" height="4" fill={topAccent} />
          <rect x="35" y="41" width="5" height="4" fill={topAccent} />
        </g>
      )}
      {outfit.top === 'oat-turtleneck' && (
        <rect
          x="27"
          y="34"
          width="10"
          height="5"
          rx="1"
          fill={topAccent}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.3"
        />
      )}
      {outfit.top === 'sage-knit' && (
        <g>
          <rect x="22" y="49" width="20" height="3" fill={topAccent} />
          <rect x="27" y="36" width="10" height="3" fill={topAccent} />
        </g>
      )}

      {/* Neck */}
      <rect
        x="29"
        y="33"
        width="6"
        height="4"
        fill={skin.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.2"
      />

      {/* Head */}
      <rect
        x="20"
        y="15"
        width="24"
        height="20"
        rx="5"
        fill={skin.hex}
        stroke={OUTLINE_PLUM}
        strokeWidth="1.6"
      />

      {/* Soft blush cheeks */}
      <rect x="22.5" y="27.5" width="3.5" height="1.8" rx="0.8" fill="rgba(214, 121, 108, 0.35)" />
      <rect x="38" y="27.5" width="3.5" height="1.8" rx="0.8" fill="rgba(214, 121, 108, 0.35)" />

      {/* 2x3 Jewel Eyes with specular highlight */}
      <rect x="26" y="24" width="2" height="3" fill={OUTLINE_PLUM} />
      <rect x="26" y="24" width="1" height="1" fill="#FAF5EE" />
      <rect x="36" y="24" width="2" height="3" fill={OUTLINE_PLUM} />
      <rect x="36" y="24" width="1" height="1" fill="#FAF5EE" />

      {/* Gentle smile */}
      <rect x="30" y="30" width="4" height="1.2" rx="0.6" fill={OUTLINE_PLUM} />

      {/* Front hair bangs per style */}
      {outfit.hairStyle === 'soft-bob' && (
        <path
          d="M19 16 C19 11 45 11 45 16 V22 H41 V18 H23 V22 H19 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}
      {outfit.hairStyle === 'wavy-long' && (
        <path
          d="M18 16 C18 10 46 10 46 16 V23 H42 V19 H33 L30 22 H22 V23 H18 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}
      {outfit.hairStyle === 'messy-crop' && (
        <path
          d="M19 18 V14 L23 11 L28 13 L33 10 L38 12 L45 14 V19 H41 L37 17 L32 20 L27 17 L22 19 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}
      {outfit.hairStyle === 'high-bun' && (
        <path
          d="M20 17 C20 12 44 12 44 17 V20 H39 V17 H25 V20 H20 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}
      {outfit.hairStyle === 'curly-puff' && (
        <path
          d="M18 17 C18 11 46 11 46 17 V20 H41 V18 H23 V20 H18 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.4"
        />
      )}
      {outfit.hairStyle === 'side-part' && (
        <path
          d="M19 16 C19 11 45 11 45 16 V21 H40 V17 H29 L22 22 H19 Z"
          fill={hairColor.hex}
          stroke={OUTLINE_PLUM}
          strokeWidth="1.5"
        />
      )}

      {/* Accessories */}
      {outfit.accessory === 'round-glasses' && (
        <g fill="none" stroke={accessory.hex} strokeWidth="1.4">
          <circle cx="27" cy="25.5" r="3.6" />
          <circle cx="37" cy="25.5" r="3.6" />
          <line x1="30.6" y1="25.5" x2="33.4" y2="25.5" />
        </g>
      )}

      {outfit.accessory === 'headset' && (
        <g>
          <path
            d="M18 24 C18 9 46 9 46 24"
            fill="none"
            stroke={accessory.hex}
            strokeWidth="2.4"
          />
          <rect
            x="15.5"
            y="21"
            width="4.5"
            height="8"
            rx="2"
            fill={accessory.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.3"
          />
          <rect
            x="44"
            y="21"
            width="4.5"
            height="8"
            rx="2"
            fill={accessory.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.3"
          />
        </g>
      )}

      {outfit.accessory === 'beret' && (
        <g>
          <path
            d="M18 15 C20 8 44 7 47 14 C44 17 22 17 18 15 Z"
            fill={accessory.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.5"
          />
          <rect x="31" y="7" width="2" height="3" fill={OUTLINE_PLUM} />
        </g>
      )}

      {outfit.accessory === 'scarf' && (
        <g>
          <rect
            x="22"
            y="34"
            width="20"
            height="5"
            rx="2"
            fill={accessory.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.3"
          />
          <rect
            x="34"
            y="38"
            width="5"
            height="9"
            rx="1.5"
            fill={accessory.accentHex ?? accessory.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.3"
          />
        </g>
      )}

      {outfit.accessory === 'coffee-cup' && (
        <g>
          <rect
            x="45"
            y="45"
            width="7"
            height="9"
            rx="1"
            fill={accessory.hex}
            stroke={OUTLINE_PLUM}
            strokeWidth="1.3"
          />
          <rect
            x="44.5"
            y="44"
            width="8"
            height="2"
            fill={OUTLINE_PLUM}
          />
          <rect
            x="45.5"
            y="48"
            width="6"
            height="3"
            fill={accessory.accentHex ?? '#6F4E37'}
          />
        </g>
      )}
    </svg>
  );
}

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
  // Signed in, but nobody has joined yet: there is no wardrobe to save to.
  const partnerMissing = useWorldStore(
    (state) => state.spaceId !== null && state.partnerUserId === null,
  );
  const displayName = target === 'me' ? LOCAL_PLAYER_LABEL : partnerNickname;
  const updateOutfitPart = useWorldStore((state) => state.updateOutfitPart);
  const applyOutfitPreset = useWorldStore((state) => state.applyOutfitPreset);

  const [activeTab, setActiveTab] = useState<WardrobeTab>('body-hair');
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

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

  const summaryLabels = useMemo(() => {
    const topLabel = findSwatch(WARDROBE_CATALOG.tops, outfit.top).label;
    const bottomLabel = findSwatch(WARDROBE_CATALOG.bottoms, outfit.bottom).label;
    return `${topLabel} · ${bottomLabel}`;
  }, [outfit.bottom, outfit.top]);

  return (
    <div className="pointer-events-auto fixed inset-0 z-40 flex items-end justify-center md:items-stretch md:justify-end">
      {/* Tap-to-dismiss backdrop */}
      <button
        type="button"
        aria-label="Close wardrobe backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-black/30 backdrop-blur-[2px] transition-opacity md:bg-black/15"
      />

      {/* Warm-paper mobile bottom sheet / floating right-side desktop drawer */}
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Wardrobe"
        className="lp-sheet relative z-10 flex max-h-[82dvh] w-full flex-col rounded-t-3xl shadow-2xl md:m-4 md:max-h-[calc(100dvh-2rem)] md:w-[400px] md:max-w-[400px] md:rounded-3xl"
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
          className="flex cursor-grab justify-center pb-1 pt-2.5 md:hidden"
        >
          <span
            aria-hidden="true"
            className="h-1 w-10 rounded-full bg-[var(--lp-sheet-muted)]/35"
          />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-5 pb-3 pt-2 md:pt-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--lp-sheet-muted)]">
              Studio Paper Doll
            </p>
            <h2 className="text-base font-semibold tracking-tight text-[var(--lp-sheet-ink)]">
              Wardrobe
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-3 py-1.5 text-xs font-medium text-[var(--lp-sheet-muted)] transition-colors hover:bg-black/5 hover:text-[var(--lp-sheet-ink)] dark:hover:bg-white/10"
          >
            Done
          </button>
        </div>

        {/* Whose outfit: Me | <partnerNickname> */}
        <div className="px-5 pb-3">
          <div className="lp-sheet-card flex items-stretch gap-1 rounded-2xl p-1">
            {renaming ? (
              <div className="flex min-w-0 flex-1 items-center px-1 py-0.5">
                <PartnerRenameForm onRenamed={onRenamePartner} onClose={() => setRenaming(false)} />
              </div>
            ) : (
              (['me', 'partner'] as const).map((option) => {
                const isSelected = target === option;
                const label = option === 'me' ? LOCAL_PLAYER_LABEL : partnerNickname;
                return (
                  <div
                    key={option}
                    className={`flex min-w-0 flex-1 items-center rounded-xl transition-colors ${
                      isSelected
                        ? 'bg-[var(--lp-accent-sage)] text-[#FAF5EE] shadow-xs'
                        : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                    }`}
                  >
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      aria-label={`Dress ${label}`}
                      onClick={() => setTarget(option)}
                      className="min-w-0 flex-1 truncate px-3 py-2 text-[13px] font-semibold"
                    >
                      {label}
                    </button>
                    {option === 'partner' && (
                      <button
                        type="button"
                        onClick={() => setRenaming(true)}
                        aria-label={`Rename ${partnerNickname}`}
                        title="Rename"
                        className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg opacity-80 hover:bg-black/10 hover:opacity-100"
                      >
                        <PencilIcon />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
          {target === 'partner' && partnerMissing && (
            <p className="mt-2 text-xs text-[var(--lp-sheet-muted)]">
              Your partner hasn’t joined yet, so this look is only a preview and won’t be saved.
            </p>
          )}
        </div>

        {/* Live Paper-Doll Preview Card */}
        <div className="px-5 pb-3">
          <div className="lp-sheet-card flex items-center gap-4 rounded-2xl px-4 py-3">
            <div className="flex shrink-0 items-center justify-center rounded-xl bg-[var(--lp-sheet-bg)] px-2.5 py-1.5 shadow-inner">
              <PaperDollPreview outfit={outfit} />
            </div>

            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-[var(--lp-sheet-ink)]">
                {displayName}
              </p>
              <p className="mt-0.5 text-xs leading-snug text-[var(--lp-sheet-muted)]">
                {summaryLabels}
              </p>
              <div className="mt-2.5 flex items-center gap-1.5">
                {[
                  findSwatch(WARDROBE_CATALOG.skinTones, outfit.skinTone).hex,
                  findSwatch(WARDROBE_CATALOG.hairColors, outfit.hairColor).hex,
                  findSwatch(WARDROBE_CATALOG.tops, outfit.top).hex,
                  findSwatch(WARDROBE_CATALOG.bottoms, outfit.bottom).hex,
                ].map((hex, index) => (
                  <span
                    key={`${hex}-${index}`}
                    aria-hidden="true"
                    className="h-3.5 w-3.5 rounded-full border border-black/15"
                    style={{ backgroundColor: hex }}
                  />
                ))}
                <span className="lp-tabular ml-1 font-mono text-[10px] text-[var(--lp-sheet-muted)]">
                  Live sync
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* 5 Category Tabs */}
        <div className="px-5 pb-2">
          <div
            role="tablist"
            aria-label="Wardrobe categories"
            className="lp-sheet-card flex gap-1 overflow-x-auto rounded-2xl p-1"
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
                  className={`shrink-0 rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    isSelected
                      ? 'bg-[var(--lp-accent-sage)] text-[#FAF5EE] shadow-xs'
                      : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Picker Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-2 pt-1">
          {activeTab === 'body-hair' && (
            <div className="space-y-4">
              <div>
                <p className="mb-2 text-xs font-semibold text-[var(--lp-sheet-muted)]">
                  Skin Tone
                </p>
                <div className="grid grid-cols-6 gap-2">
                  {WARDROBE_CATALOG.skinTones.map((tone) => {
                    const active = outfit.skinTone === tone.id;
                    return (
                      <button
                        key={tone.id}
                        type="button"
                        onClick={() => handleSelectPart('skinTone', tone.id)}
                        title={tone.label}
                        aria-label={`Skin tone: ${tone.label}`}
                        aria-pressed={active}
                        className={`flex flex-col items-center gap-1 rounded-xl p-1.5 transition-all ${
                          active
                            ? 'ring-2 ring-[var(--lp-accent-sage)] bg-[var(--lp-sheet-card)]'
                            : 'hover:bg-[var(--lp-sheet-card)]/70'
                        }`}
                      >
                        <span
                          className="h-7 w-7 rounded-full border border-black/20"
                          style={{ backgroundColor: tone.hex }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold text-[var(--lp-sheet-muted)]">
                  Hair Color
                </p>
                <div className="grid grid-cols-6 gap-2">
                  {WARDROBE_CATALOG.hairColors.map((color) => {
                    const active = outfit.hairColor === color.id;
                    return (
                      <button
                        key={color.id}
                        type="button"
                        onClick={() => handleSelectPart('hairColor', color.id)}
                        title={color.label}
                        aria-label={`Hair color: ${color.label}`}
                        aria-pressed={active}
                        className={`flex flex-col items-center gap-1 rounded-xl p-1.5 transition-all ${
                          active
                            ? 'ring-2 ring-[var(--lp-accent-sage)] bg-[var(--lp-sheet-card)]'
                            : 'hover:bg-[var(--lp-sheet-card)]/70'
                        }`}
                      >
                        <span
                          className="h-7 w-7 rounded-full border border-black/20"
                          style={{ backgroundColor: color.hex }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="mb-2 text-xs font-semibold text-[var(--lp-sheet-muted)]">
                  Hair Style
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {WARDROBE_CATALOG.hairStyles.map((style) => {
                    const active = outfit.hairStyle === style.id;
                    return (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() => handleSelectPart('hairStyle', style.id)}
                        aria-pressed={active}
                        className={`lp-sheet-card flex items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs font-medium transition-all ${
                          active
                            ? 'ring-2 ring-[var(--lp-accent-sage)] text-[var(--lp-sheet-ink)]'
                            : 'text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                        }`}
                      >
                        <span>{style.label}</span>
                        <span
                          className="h-3 w-3 rounded-full border border-black/20"
                          style={{ backgroundColor: style.hex }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'tops' && (
            <div className="grid grid-cols-2 gap-2.5">
              {WARDROBE_CATALOG.tops.map((item) => {
                const active = outfit.top === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectPart('top', item.id)}
                    aria-pressed={active}
                    className={`lp-sheet-card flex items-center gap-3 rounded-2xl px-3 py-3 text-left transition-all ${
                      active
                        ? 'ring-2 ring-[var(--lp-accent-sage)]'
                        : 'hover:brightness-97'
                    }`}
                  >
                    <span
                      className="h-8 w-8 shrink-0 rounded-xl border border-black/15"
                      style={{ backgroundColor: item.hex }}
                    />
                    <span className="min-w-0 text-xs font-medium text-[var(--lp-sheet-ink)]">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === 'bottoms' && (
            <div className="grid grid-cols-2 gap-2.5">
              {WARDROBE_CATALOG.bottoms.map((item) => {
                const active = outfit.bottom === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectPart('bottom', item.id)}
                    aria-pressed={active}
                    className={`lp-sheet-card flex items-center gap-3 rounded-2xl px-3 py-3 text-left transition-all ${
                      active
                        ? 'ring-2 ring-[var(--lp-accent-sage)]'
                        : 'hover:brightness-97'
                    }`}
                  >
                    <span
                      className="h-8 w-8 shrink-0 rounded-xl border border-black/15"
                      style={{ backgroundColor: item.hex }}
                    />
                    <span className="min-w-0 text-xs font-medium text-[var(--lp-sheet-ink)]">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === 'accessories' && (
            <div className="grid grid-cols-2 gap-2.5">
              {WARDROBE_CATALOG.accessories.map((item) => {
                const active = outfit.accessory === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectPart('accessory', item.id)}
                    aria-pressed={active}
                    className={`lp-sheet-card flex items-center gap-3 rounded-2xl px-3 py-3 text-left transition-all ${
                      active
                        ? 'ring-2 ring-[var(--lp-accent-sage)]'
                        : 'hover:brightness-97'
                    }`}
                  >
                    <span
                      className="h-8 w-8 shrink-0 rounded-xl border border-black/15"
                      style={{ backgroundColor: item.hex }}
                    />
                    <span className="min-w-0 text-xs font-medium text-[var(--lp-sheet-ink)]">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === 'sets' && (
            <div className="space-y-2.5">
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
                    className={`lp-sheet-card flex w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-3 text-left transition-all ${
                      isMatching
                        ? 'ring-2 ring-[var(--lp-accent-sage)]'
                        : 'hover:brightness-97'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--lp-sheet-ink)]">
                        {preset.label}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--lp-sheet-muted)]">
                        {preset.description}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center -space-x-1">
                      {preset.swatches.map((hex, index) => (
                        <span
                          key={`${preset.id}-${index}`}
                          className="h-5 w-5 rounded-full border border-white/70 dark:border-black/40"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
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
