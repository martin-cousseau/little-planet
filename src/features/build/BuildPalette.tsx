'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { findAssembly } from '@/engine/layout/definitions';
import { MATERIALS, edges } from '@/engine/layout/surfaces';
import { ChevronDownIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { PutAwayIcon, SearchIcon, TrashIcon } from '../shared/icons';
import { ICON_BUTTON, QUIET } from '../shared/ui';
import { isObjectKey, storedThings } from './arrange';
import { isMapItem, type BuildItem } from './buildItem';
import { isDeletable, itemOf, useBuildStore } from './buildStore';
import { CATALOG, CATALOG_CATEGORIES, type CatalogCategory } from './catalog';
import { FurnitureSprite } from './FurnitureSprite';
import { MapObjectIcon } from './MapObjectIcon';

type PaletteTab = 'catalog' | 'stored' | 'floors';
type Filter = CatalogCategory | 'all';

const TABS: { id: PaletteTab; label: string }[] = [
  { id: 'catalog', label: 'Catalog' },
  { id: 'stored', label: 'Stored' },
  { id: 'floors', label: 'Floors' },
];
const FILTERS: { id: Filter; label: string }[] = [{ id: 'all', label: 'All' }, ...CATALOG_CATEGORIES];

const LEGEND = [
  { kind: 'open', label: 'Open' },
  { kind: 'blocked', label: 'Blocked' },
  { kind: 'stairs', label: 'Stairs' },
  { kind: 'landing', label: 'Landing' },
] as const;

function PaletteItem({ label, chosen, onChoose, disabled = false, corner, children }: {
  label: string;
  chosen: boolean;
  onChoose: () => void;
  disabled?: boolean;
  /** On top of the picture. */
  corner?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="relative shrink-0">
      <button
        type="button"
        aria-pressed={chosen}
        disabled={disabled}
        onClick={() => {
          audioEngine.play('ui.inspectorTap');
          onChoose();
        }}
        className={`flex w-full flex-col items-center gap-1 rounded-2xl px-1.5 pb-2 pt-1.5 text-center text-[11px] font-medium leading-tight transition-colors ${
          chosen
            ? 'bg-[var(--lp-glass-ink)]/14 text-[var(--lp-glass-ink)]'
            : `${QUIET} enabled:hover:bg-[var(--lp-glass-wash)] enabled:hover:text-[var(--lp-glass-ink)] disabled:cursor-default disabled:opacity-60`
        }`}
      >
        <span className="block h-[54px] w-full">{children}</span>
        {label}
      </button>
      {corner}
    </li>
  );
}

function Floors() {
  const brush = useBuildStore(state => state.brush);
  const level = useBuildStore(state => state.level);
  const { setBrush } = useBuildStore.getState();
  const hasEdges = edges.some(edge => edge.levelId === level);
  const tools = [
    ['pan', 'Pan'],
    [null, 'Erase paint'],
    ['edges', 'Edges'],
    ['platform-raise', 'Raise lounge'],
    ['platform-lower', 'Lower lounge'],
  ] as const;
  const hint = brush === 'edges'
    ? (hasEdges ? 'Tap − to remove or + to restore.' : 'Choose Ground or Loft to edit edges.')
    : brush === 'platform-raise'
      ? 'Drag across floor tiles to raise the lounge platform.'
      : brush === 'platform-lower'
        ? 'Drag across lounge tiles to lower them to ground.'
        : brush === 'pan'
          ? 'Drag to pan. Choose a finish or platform tool.'
          : 'Drag to brush. Lift to save. Choose Pan to move.';
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 px-3 text-xs">
        {tools.map(([tool, label]) => (
          <button key={String(tool)} type="button" aria-pressed={brush === tool} onClick={() => setBrush(tool)}
            className="h-11 rounded-full px-3 font-semibold aria-pressed:bg-[var(--lp-glass-wash)]">
            {label}
          </button>
        ))}
      </div>
      <p className={`px-4 py-1 text-xs ${QUIET}`}>
        {hint}
      </p>
      <ul className="lp-build-items">
        {(Object.keys(MATERIALS) as (keyof typeof MATERIALS)[]).map(id => {
          const [label, asset] = MATERIALS[id];
          return (
            <PaletteItem key={id} label={label} chosen={brush === id} onChoose={() => setBrush(id)}>
              <span className="block h-full bg-contain bg-center bg-no-repeat"
                style={{ backgroundImage: `url(/assets/hubs/sunlit/${asset}.webp)` }} />
            </PaletteItem>
          );
        })}
      </ul>
    </>
  );
}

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
            <PaletteItem
              key={entry.id}
              label={entry.label}
              chosen={chosen}
              onChoose={() => useBuildStore.getState().selectCatalogItem(chosen ? null : entry.id)}
            >
              <FurnitureSprite item={entry} />
            </PaletteItem>
          );
        })}
      </ul>
    </>
  );
}

interface StoredEntry {
  key: string;
  label: string;
  /** Null for what can only wait. */
  item: BuildItem | null;
  variant: string | null;
}

/** What has been put away. It stays here until it is put down again. */
function Stored() {
  const layout = useBuildStore((state) => state.layout);
  const heldKey = useBuildStore((state) => (state.moving ? state.selectedKey : null));
  const things = useMemo(() => storedThings(layout).flatMap((key): StoredEntry[] => {
    const thing = itemOf(layout, key);
    if (thing) return [{ key, label: thing.item.label, ...thing }];
    const assembly = isObjectKey(key) && findAssembly(key.slice(2));
    if (assembly && assembly.placement === 'edge') {
      return [{ key, label: `Restore ${assembly.label}`, item: null, variant: null }];
    }
    const label = isObjectKey(key) ? findAssembly(key.slice(2))?.label : undefined;
    return label ? [{ key, label: `${label} (not placeable yet)`, item: null, variant: null }] : [];
  }), [layout]);

  if (things.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-8 py-7 text-center">
        <span className={QUIET}><PutAwayIcon size={24} /></span>
        <p className="text-[14px] font-semibold">Nothing stored yet</p>
        <p className={`text-[12.5px] leading-snug ${QUIET}`}>Things you put away will wait here.</p>
      </div>
    );
  }
  return (
    <ul aria-label="Stored things" className="lp-build-items">
      {things.map(({ key, label, item, variant }) => (
        <PaletteItem
          key={key}
          label={label}
          chosen={key === heldKey}
          disabled={!item && findAssembly(key.slice(2))?.placement !== 'edge'}
          corner={isDeletable(key) && (
            <button
              type="button"
              onClick={() => useBuildStore.getState().askToDelete(key)}
              aria-label={`Delete ${label} forever`}
              title="Delete forever…"
              className={`${ICON_BUTTON} !absolute right-0 top-0`}
            >
              <TrashIcon size={14} />
            </button>
          )}
          onChoose={() => {
            if (!item) return useBuildStore.getState().toggleEdge(key.slice(2));
            const { takeStored, stepBack } = useBuildStore.getState();
            if (key === heldKey) stepBack();
            else takeStored(key);
          }}
        >
          {!item || isMapItem(item) ? <MapObjectIcon objectId={key.slice(2)} /> : <FurnitureSprite item={item} variant={variant} />}
        </PaletteItem>
      ))}
    </ul>
  );
}

/** Furniture to choose from: below the map on a phone, next to it everywhere else. */
export function BuildPalette() {
  const [tab, setTab] = useState<PaletteTab>('catalog');
  const [open, setOpen] = useState(true);
  const holding = useBuildStore((state) => state.moving || state.selectedCatalogItemId !== null);
  const isSpaceOwner = useWorldStore((state) => state.spaceRole === 'owner');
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
                useBuildStore.getState().setBrush(id === 'floors' ? 'pan' : 'arrange');
                setTab(id);
                setOpen(true);
              }}
              className={`h-11 rounded-full px-1 text-[13px] font-semibold tracking-[-0.01em] transition-colors ${
                id === tab ? 'text-[var(--lp-glass-ink)]' : `${QUIET} opacity-70 hover:opacity-100`
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {isSpaceOwner && (
          <button
            type="button"
            onClick={() => {
              audioEngine.play('ui.inspectorTap');
              useBuildStore.getState().askToReset();
            }}
            className={`min-h-11 shrink-0 rounded-full px-3 text-[12.5px] font-semibold transition-colors ${QUIET} hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]`}
          >
            Reset room
          </button>
        )}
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
        {tab === 'floors' ? <Floors /> : tab === 'catalog' ? <Catalog /> : <Stored />}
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
