'use client';

import { useMemo, useState } from 'react';
import { ChevronDownIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { audioEngine } from '@/lib/audio';
import { PutAwayIcon, SearchIcon } from '../shared/icons';
import { ICON_BUTTON, QUIET } from '../shared/ui';
import { useBuildStore } from './buildStore';
import { CATALOG, CATALOG_CATEGORIES, type CatalogCategory } from './catalog';
import { FurnitureSprite } from './FurnitureSprite';

type PaletteTab = 'catalog' | 'stored';
type Filter = CatalogCategory | 'all';

const TABS: { id: PaletteTab; label: string }[] = [
  { id: 'catalog', label: 'Catalog' },
  { id: 'stored', label: 'Stored' },
];
const FILTERS: { id: Filter; label: string }[] = [{ id: 'all', label: 'All' }, ...CATALOG_CATEGORIES];

const LEGEND = [
  { kind: 'open', label: 'Open' },
  { kind: 'blocked', label: 'Blocked' },
  { kind: 'stairs', label: 'Stairs' },
  { kind: 'landing', label: 'Landing' },
] as const;

function Catalog() {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const chosenId = useBuildStore((state) => state.selectedCatalogItemId);

  const items = useMemo(() => {
    const words = query.trim().toLowerCase();
    // A search goes through everything, whichever filter was on before.
    if (words) return CATALOG.filter((item) => `${item.label} ${item.category}`.toLowerCase().includes(words));
    return filter === 'all' ? CATALOG : CATALOG.filter((item) => item.category === filter);
  }, [filter, query]);

  return (
    <>
      <label className="lp-build-search relative mx-3 mb-2 shrink-0 items-center">
        <span className={`pointer-events-none absolute left-3 ${QUIET}`}><SearchIcon size={15} /></span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search furniture"
          aria-label="Search furniture"
          autoComplete="off"
          className="lp-field !pl-9"
        />
      </label>
      <div role="group" aria-label="Category" className="lp-build-filters flex shrink-0 gap-1 overflow-x-auto overscroll-x-contain px-3 [scrollbar-width:none]">
        {FILTERS.map(({ id, label }) => {
          const on = id === filter && !query.trim();
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setFilter(id);
                setQuery('');
              }}
              className={`h-11 shrink-0 rounded-full px-3.5 text-[13px] font-semibold transition-colors md:h-9 md:px-3 ${
                on
                  ? 'bg-[var(--lp-glass-ink)]/16 text-[var(--lp-glass-ink)]'
                  : `${QUIET} hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]`
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>
      {items.length === 0 && (
        <p className={`px-5 py-6 text-center text-[13px] ${QUIET}`}>Nothing by that name.</p>
      )}
      <ul aria-label="Furniture" className="lp-build-items">
        {items.map((entry) => {
          const chosen = entry.id === chosenId;
          return (
            <li key={entry.id} className="shrink-0">
              <button
                type="button"
                aria-pressed={chosen}
                onClick={() => {
                  audioEngine.play('ui.inspectorTap');
                  useBuildStore.getState().selectCatalogItem(chosen ? null : entry.id);
                }}
                className={`flex w-full flex-col items-center gap-1 rounded-2xl px-1.5 pb-2 pt-1.5 text-center text-[11px] font-medium leading-tight transition-colors ${
                  chosen
                    ? 'bg-[var(--lp-glass-ink)]/14 text-[var(--lp-glass-ink)]'
                    : `${QUIET} hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]`
                }`}
              >
                <span className="block h-[54px] w-full"><FurnitureSprite item={entry} icon /></span>
                {entry.label}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** Furniture to choose from: below the map on a phone, next to it everywhere else. */
export function BuildPalette() {
  const [tab, setTab] = useState<PaletteTab>('catalog');
  const [open, setOpen] = useState(true);
  const holding = useBuildStore((state) => state.moving || state.selectedCatalogItemId !== null);
  const keyboardInset = useVisualViewportInset();

  return (
    <section
      aria-label="Furniture palette"
      data-build-palette=""
      // On a phone the item in hand needs the room more.
      data-holding={holding || undefined}
      data-open={open}
      data-keyboard-inset={keyboardInset > 0 ? keyboardInset : undefined}
      className="lp-build-palette lp-glass-panel lp-arrive"
    >
      <div className="flex shrink-0 items-center gap-1 px-3 pb-1 pt-2">
        <div role="tablist" aria-label="Palette" className="flex flex-1 gap-1">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              id={`build-tab-${id}`}
              type="button"
              role="tab"
              aria-selected={id === tab}
              aria-controls="build-palette-panel"
              onClick={() => {
                setTab(id);
                setOpen(true);
              }}
              className={`h-11 rounded-full px-3.5 text-[15px] font-semibold tracking-[-0.01em] transition-colors ${
                id === tab ? 'text-[var(--lp-glass-ink)]' : `${QUIET} opacity-70 hover:opacity-100`
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? 'Fold the palette' : 'Unfold the palette'}
          className={`lp-build-fold ${ICON_BUTTON} transition-transform ${open ? '' : 'rotate-180'}`}
        >
          <ChevronDownIcon size={18} />
        </button>
      </div>
      <div id="build-palette-panel" role="tabpanel" aria-labelledby={`build-tab-${tab}`} className="lp-build-panel">
        {tab === 'catalog' ? <Catalog /> : (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-8 py-7 text-center">
            <span className={QUIET}><PutAwayIcon size={24} /></span>
            <p className="text-[14px] font-semibold">Nothing stored yet</p>
            <p className={`text-[12.5px] leading-snug ${QUIET}`}>Things you put away will wait here.</p>
          </div>
        )}
      </div>
      <ul aria-label="Tiles" className={`lp-build-legend ${QUIET}`}>
        {LEGEND.map(({ kind, label }) => (
          <li key={kind} className="flex items-center gap-1.5">
            <svg aria-hidden="true" width="18" height="10" viewBox="-1 -1 34 18">
              <path d="M16 0 32 8 16 16 0 8Z" className="lp-tile" data-tile={kind} />
            </svg>
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}
