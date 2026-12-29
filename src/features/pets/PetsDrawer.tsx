'use client';

import { useEffect, useState } from 'react';
import { defaultPetCoat, resolvePetCoat } from '@/engine/petPalettes';
import { CheckIcon, PencilIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import type { Pet, PetSpecies } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { HeartIcon } from '../shared/icons';
import {
  DrawerBody, Empty, Field, GlassDrawer, Group, ICON_BUTTON, Notice, PRIMARY_BUTTON,
  QUIET, QUIET_BUTTON, Tabs, TextInput,
} from '../shared/ui';
import { Nb3PetPreview } from './Nb3PetPreview';
import { computePetLifePct } from './petLife';
import { PET_NAME_MAX, usePetStore } from './petStore';
import { findCoat, MOOD_LABELS, PET_SPECIES, speciesInfo } from './species';

function Coats({
  species, value, onChange,
}: { species: PetSpecies; value: string; onChange: (coat: string) => void }) {
  const activeId = resolvePetCoat(species, value).id;
  return (
    <div className="-ml-1.5 flex flex-wrap">
      {speciesInfo(species).coats.map((coat) => (
        <button
          key={coat.id}
          type="button"
          data-coat-id={coat.id}
          onClick={() => onChange(coat.id)}
          aria-pressed={coat.id === activeId}
          aria-label={coat.label}
          title={coat.label}
          className="flex h-11 w-11 items-center justify-center sm:h-10 sm:w-10"
        >
          <span
            aria-hidden="true"
            className={`h-6 w-6 rounded-full ${
              coat.id === activeId
                ? 'shadow-[0_0_0_2px_var(--lp-espresso),0_0_0_3.5px_var(--lp-cream)]'
                : 'shadow-[inset_0_0_0_1px_rgba(255,246,232,0.3)]'
            }`}
            style={{
              background: `linear-gradient(135deg, ${coat.swatchHex} 55%, ${coat.swatchSecondaryHex} 55%)`,
            }}
          />
        </button>
      ))}
    </div>
  );
}

const KILL_BUTTON =
  'flex min-h-11 shrink-0 items-center justify-center rounded-full border border-red-500/55 bg-red-950/55 px-4 text-[13px] font-semibold text-red-200 transition-colors hover:border-red-400/80 hover:bg-red-900/75 active:scale-[0.98] sm:min-h-10';

const CONFIRM_KILL_BUTTON =
  'flex min-h-11 flex-1 items-center justify-center rounded-full border border-red-400/65 bg-red-700 px-4 text-[13px] font-semibold text-red-50 shadow-[0_0_16px_rgba(220,38,38,0.35)] transition-colors hover:bg-red-600 active:scale-[0.98] sm:min-h-10';

function PetCard({
  pet,
  dying,
  nowMs,
  onClose,
}: {
  pet: Pet;
  dying: boolean;
  nowMs: number;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmingKill, setConfirmingKill] = useState(false);
  const [name, setName] = useState(pet.name);
  const { petInteraction, callPet, customizePet, renamePet, killPet } = usePetStore.getState();
  const lifePct = computePetLifePct(pet, nowMs);
  const isEditing = editing && !dying;
  const isConfirmingKill = confirmingKill && !dying;

  function finish() {
    if (dying) return;
    renamePet(pet.id, name);
    setConfirmingKill(false);
    setEditing(false);
  }

  return (
    <li className={`lp-card p-3 ${dying ? 'opacity-65' : ''}`}>
      <div className="flex items-center gap-3">
        <Nb3PetPreview
          species={pet.species}
          variant={pet.variant}
          pose={pet.mood === 'sleepy' ? 'rest' : 'idle'}
          className="h-14 w-14 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-semibold">{pet.name}</p>
            {dying && (
              <span className="shrink-0 rounded-full border border-red-400/40 bg-red-950/60 px-2 py-0.5 text-[10px] font-semibold text-red-200">
                Departing…
              </span>
            )}
          </div>
          <p className={`truncate text-xs ${QUIET}`}>
            {findCoat(pet.species, pet.variant).label} {speciesInfo(pet.species).label.toLowerCase()} · {MOOD_LABELS[pet.mood]}
          </p>
          <div
            role="meter" aria-label={`Life of ${pet.name}`}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={lifePct}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#3b1215]/75 ring-1 ring-[#1a0d0a]/60"
          >
            <div
              className="h-full rounded-full transition-[width] duration-500"
              style={{
                width: `${lifePct}%`,
                background: 'linear-gradient(90deg, #dc2626 0%, #ef4444 65%, #f87171 100%)',
              }}
            />
          </div>
        </div>
        <button
          type="button"
          disabled={dying}
          onClick={() => {
            if (dying) return;
            setName(pet.name);
            setConfirmingKill(false);
            setEditing(!editing);
          }}
          aria-expanded={isEditing}
          aria-label={`Edit ${pet.name}`}
          className={`${ICON_BUTTON} disabled:pointer-events-none disabled:opacity-40`}
        >
          <PencilIcon size={16} />
        </button>
      </div>

      {isEditing ? (
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            finish();
          }}
        >
          <Field label="Name">
            <TextInput value={name} maxLength={PET_NAME_MAX} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Group label={`Coat · ${resolvePetCoat(pet.species, pet.variant).label}`}>
            <Coats species={pet.species} value={pet.variant} onChange={(coat) => customizePet(pet.id, coat)} />
          </Group>
          {isConfirmingKill ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={dying}
                onClick={() => {
                  if (dying) return;
                  setConfirmingKill(false);
                  void killPet(pet.id);
                  onClose();
                }}
                aria-label={`Confirm kill ${pet.name}`}
                className={`${CONFIRM_KILL_BUTTON} disabled:pointer-events-none disabled:opacity-40`}
              >
                Confirm Kill
              </button>
              <button
                type="button"
                disabled={dying}
                onClick={() => setConfirmingKill(false)}
                className={`${QUIET_BUTTON} shrink-0`}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button type="submit" disabled={dying || !name.trim()} className={`${QUIET_BUTTON} flex-1`}>
                <CheckIcon size={15} />
                Save
              </button>
              <button
                type="button"
                disabled={dying}
                onClick={() => setConfirmingKill(true)}
                aria-label={`Kill ${pet.name}`}
                className={`${KILL_BUTTON} disabled:pointer-events-none disabled:opacity-40`}
              >
                Kill
              </button>
            </div>
          )}
        </form>
      ) : (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={dying}
            onClick={() => petInteraction(pet.id)}
            className={`${QUIET_BUTTON} flex-1 disabled:pointer-events-none disabled:opacity-40`}
          >
            <HeartIcon size={15} />
            Pet
          </button>
          <button
            type="button"
            disabled={dying}
            onClick={() => {
              if (dying) return;
              const { x, y } = useWorldStore.getState().localPlayer;
              callPet(pet.id, { x, y });
            }}
            className={`${QUIET_BUTTON} flex-1 disabled:pointer-events-none disabled:opacity-40`}
          >
            Call over
          </button>
        </div>
      )}
    </li>
  );
}

function AdoptForm({ onAdopted }: { onAdopted: () => void }) {
  const [species, setSpecies] = useState<PetSpecies>('cat');
  const [coat, setCoat] = useState<string>(() => defaultPetCoat('cat').id);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const info = speciesInfo(species);

  async function adopt() {
    setBusy(true);
    // It walks in next to the player, where it can be seen.
    const { x, y } = useWorldStore.getState().localPlayer;
    const pet = await usePetStore.getState().adoptPet({ species, variant: coat, name, x: x + 1, y: y + 1 });
    setBusy(false);
    if (pet) {
      audioEngine.play('pet.adopt', { species: pet.species });
      onAdopted();
    }
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void adopt();
      }}
    >
      <div role="group" aria-label="Species" className="grid grid-cols-3 gap-1.5">
        {PET_SPECIES.map((option) => {
          const chosen = option.id === species;
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={chosen}
              onClick={() => {
                setSpecies(option.id);
                setCoat(defaultPetCoat(option.id).id);
              }}
              className={`flex flex-col items-center gap-1 rounded-2xl px-2 pb-2.5 pt-3 text-xs font-semibold transition-colors ${
                chosen ? 'bg-[var(--lp-glass-ink)]/14' : `${QUIET} hover:bg-[var(--lp-glass-wash)]`
              }`}
            >
              <Nb3PetPreview
                species={option.id}
                variant={chosen ? coat : option.coats[0].id}
                pose="idle"
                className="h-14 w-14"
              />
              {option.label}
            </button>
          );
        })}
      </div>
      <Group label={`Coat · ${findCoat(species, coat).label}`}>
        <Coats species={species} value={coat} onChange={setCoat} />
      </Group>
      <Field label="Name">
        <TextInput
          value={name} maxLength={PET_NAME_MAX} placeholder={info.names[0]}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <button type="submit" disabled={busy} className={`${PRIMARY_BUTTON} w-full`}>
        Adopt {name.trim() || info.names[0]}
      </button>
    </form>
  );
}

type PetsTab = 'home' | 'adopt';

export function PetsDrawer({ onClose }: { onClose: () => void }) {
  const pets = usePetStore((state) => state.pets);
  const activeDeaths = usePetStore((state) => state.activeDeaths);
  const notice = usePetStore((state) => state.notice);
  const [tab, setTab] = useState<PetsTab>(pets.length > 0 ? 'home' : 'adopt');
  const [nowMs, setNowMs] = useState<number>(() => usePetStore.getState().getServerNowMs());

  useEffect(() => {
    void usePetStore.getState().refresh();
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(usePetStore.getState().getServerNowMs()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <GlassDrawer title="Pets" placement="side" onClose={onClose}>
      <Tabs
        label="Pets" idPrefix="lp-pets" value={tab} onChange={setTab}
        items={[
          { id: 'home', label: pets.length > 0 ? `At home (${pets.length})` : 'At home' },
          { id: 'adopt', label: 'Adopt' },
        ]}
      />
      <Notice text={notice} onDismiss={() => usePetStore.getState().setNotice(null)} />
      <DrawerBody labelledBy={`lp-pets-${tab}`}>
        {tab === 'adopt' ? (
          <AdoptForm onAdopted={() => setTab('home')} />
        ) : pets.length === 0 ? (
          <Empty>Nobody lives here yet. Adopt a pet and it will roam the conservatory.</Empty>
        ) : (
          <ul className="space-y-2.5">
            {pets.map((pet) => (
              <PetCard
                key={pet.id}
                pet={pet}
                dying={Boolean(pet.dying_at || activeDeaths[pet.id])}
                nowMs={nowMs}
                onClose={onClose}
              />
            ))}
          </ul>
        )}
      </DrawerBody>
    </GlassDrawer>
  );
}
