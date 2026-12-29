'use client';

import { useEffect, useRef, useState } from 'react';
import { defaultPetCoat, resolvePetCoat } from '@/engine/petPalettes';
import { CheckIcon, PencilIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
import type { Pet, PetSpecies } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import {
  selectDisplayedPlanetBalance,
  usePlanetRewardsStore,
} from '../rewards/checkinRewards';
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
  species,
  value,
  onChange,
  disabled = false,
}: {
  species: PetSpecies;
  value: string;
  onChange: (coat: string) => void;
  disabled?: boolean;
}) {
  const activeId = resolvePetCoat(species, value).id;
  return (
    <div className="-ml-1.5 flex flex-wrap">
      {speciesInfo(species).coats.map((coat) => (
        <button
          key={coat.id}
          type="button"
          disabled={disabled}
          data-coat-id={coat.id}
          onClick={() => onChange(coat.id)}
          aria-pressed={coat.id === activeId}
          aria-label={coat.label}
          title={coat.label}
          className="flex h-11 w-11 items-center justify-center disabled:pointer-events-none disabled:opacity-45 sm:h-10 sm:w-10"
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
  const [nameDirty, setNameDirty] = useState(false);
  const { petInteraction, callPet, customizePet, renamePet, killPet } = usePetStore.getState();
  const lifePct = computePetLifePct(pet, nowMs);
  const isEditing = editing && !dying;
  const isConfirmingKill = confirmingKill && !dying;
  const displayedName = nameDirty ? name : pet.name;

  function finish() {
    if (dying) return;
    // Only send a rename if the player actually edited the name field,
    // so a coat-only edit cannot overwrite a concurrent partner rename.
    if (nameDirty) {
      renamePet(pet.id, name);
    }
    setConfirmingKill(false);
    setNameDirty(false);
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
            setNameDirty(false);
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
            <TextInput
              value={displayedName}
              maxLength={PET_NAME_MAX}
              onChange={(event) => {
                setName(event.target.value);
                setNameDirty(true);
              }}
            />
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
              <button type="submit" disabled={dying || !displayedName.trim()} className={`${QUIET_BUTTON} flex-1`}>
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
  const submittingRef = useRef(false);

  const adopting = usePetStore((state) => state.adopting);
  const pendingAdoption = usePetStore((state) => state.pendingAdoption);
  const adoptionError = usePetStore((state) => state.adoptionError);

  const balance = usePlanetRewardsStore((state) => state.balance);
  const localGymBalance = usePlanetRewardsStore((state) => state.localGymBalance);
  const rewardsMode = usePlanetRewardsStore((state) => state.mode);
  const hasBalance = usePlanetRewardsStore((state) => state.hasBalance);
  const balanceError = usePlanetRewardsStore((state) => state.balanceError);
  const balanceStale = usePlanetRewardsStore((state) => state.balanceStale);
  const rewardsSpaceId = usePlanetRewardsStore((state) => state.spaceId);
  const rewardsUserId = usePlanetRewardsStore((state) => state.userId);
  const worldSpaceId = useWorldStore((state) => state.spaceId);
  const worldUserId = useWorldStore((state) => state.userId);

  useEffect(() => {
    const rewards = usePlanetRewardsStore.getState();
    if (rewards.mode === 'remote') {
      void rewards.refresh();
    } else {
      rewards.syncLocalGymBalance();
    }
  }, []);

  const hasUncertainPending = pendingAdoption?.status === 'uncertain';
  const activeSpecies = pendingAdoption ? pendingAdoption.species : species;
  const activeCoat = pendingAdoption ? pendingAdoption.variant : coat;
  const activeName = pendingAdoption ? pendingAdoption.name : name;
  const info = speciesInfo(activeSpecies);
  const displayName = activeName.trim() || info.names[0];

  const displayedBalance = selectDisplayedPlanetBalance({
    balance,
    localGymBalance,
    mode: rewardsMode,
    spaceId: rewardsSpaceId,
    userId: rewardsUserId,
  });

  const isScopeMismatch =
    (worldSpaceId !== null && worldUserId !== null && (rewardsSpaceId !== worldSpaceId || rewardsUserId !== worldUserId)) ||
    (rewardsMode === 'remote' && (!rewardsSpaceId || !rewardsUserId));
  const isBalanceLoading = rewardsMode === 'remote' && !hasBalance && !balanceError;
  const isBalanceUnavailable = rewardsMode === 'remote' && !hasBalance && balanceError;
  const isBalanceStale = rewardsMode === 'remote' && hasBalance && (balanceStale || balanceError);
  const isBalanceReady = !isScopeMismatch && !isBalanceLoading && !isBalanceUnavailable && !isBalanceStale;
  const hasEnoughCoins = isBalanceReady && displayedBalance >= PET_ADOPTION_COST;

  const isBusy = busy || adopting;
  const fieldsLocked = isBusy || Boolean(pendingAdoption);
  const canSubmitFresh = !isBusy && !hasUncertainPending && hasEnoughCoins;
  const canSubmit = hasUncertainPending ? !isBusy : canSubmitFresh;

  let statusReason: string | null = null;
  if (hasUncertainPending) {
    statusReason = `Waiting to confirm ${pendingAdoption.name}. Retrying uses the same request so you will not be charged twice.`;
  } else if (isScopeMismatch || isBalanceLoading) {
    statusReason = 'Checking your planet’s Sunlit Coin balance…';
  } else if (isBalanceUnavailable || isBalanceStale) {
    statusReason = 'Couldn’t verify your planet’s Sunlit Coin balance. Retry before adopting.';
  } else if (!hasEnoughCoins) {
    statusReason = `You need ${PET_ADOPTION_COST} Sunlit Coins. Your planet has ${displayedBalance.toLocaleString('en-US')}.`;
  }

  async function submitAdoption() {
    if (submittingRef.current || !canSubmit) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      let pet: Pet | null;
      if (hasUncertainPending) {
        pet = await usePetStore.getState().retryPendingAdoption();
      } else {
        // It walks in next to the player, where it can be seen.
        const { x, y } = useWorldStore.getState().localPlayer;
        pet = await usePetStore.getState().adoptPet({
          species,
          variant: coat,
          name,
          x: x + 1,
          y: y + 1,
        });
      }
      if (pet) {
        audioEngine.play('pet.adopt', { species: pet.species });
        onAdopted();
      }
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  const formattedBalance = isBalanceLoading || isBalanceUnavailable || isScopeMismatch
    ? '—'
    : displayedBalance.toLocaleString('en-US');

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submitAdoption();
      }}
    >
      <div className="lp-card flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
        <div>
          <p className={`font-semibold ${QUIET}`}>Planet balance</p>
          <p className="lp-tabular mt-0.5 font-mono text-sm font-semibold text-[var(--lp-coin-light)]">
            {formattedBalance} Sunlit Coins
          </p>
        </div>
        <div className="text-right">
          <p className={`font-semibold ${QUIET}`}>Adoption cost</p>
          <p className="lp-tabular mt-0.5 font-mono text-sm font-semibold">
            {PET_ADOPTION_COST} Sunlit Coins
          </p>
        </div>
      </div>

      <div role="group" aria-label="Species" className="grid grid-cols-3 gap-1.5">
        {PET_SPECIES.map((option) => {
          const chosen = option.id === activeSpecies;
          return (
            <button
              key={option.id}
              type="button"
              disabled={fieldsLocked}
              aria-pressed={chosen}
              onClick={() => {
                if (fieldsLocked) return;
                setSpecies(option.id);
                setCoat(defaultPetCoat(option.id).id);
                usePetStore.getState().clearAdoptionError();
              }}
              className={`flex flex-col items-center gap-1 rounded-2xl px-2 pb-2.5 pt-3 text-xs font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                chosen ? 'bg-[var(--lp-glass-ink)]/14' : `${QUIET} hover:bg-[var(--lp-glass-wash)]`
              }`}
            >
              <Nb3PetPreview
                species={option.id}
                variant={chosen ? activeCoat : option.coats[0].id}
                pose="idle"
                className="h-14 w-14"
              />
              {option.label}
            </button>
          );
        })}
      </div>

      <Group label={`Coat · ${findCoat(activeSpecies, activeCoat).label}`}>
        <Coats
          species={activeSpecies}
          value={activeCoat}
          disabled={fieldsLocked}
          onChange={(nextCoat) => {
            if (fieldsLocked) return;
            setCoat(nextCoat);
            usePetStore.getState().clearAdoptionError();
          }}
        />
      </Group>

      <Field label="Name">
        <TextInput
          value={activeName}
          disabled={fieldsLocked}
          maxLength={PET_NAME_MAX}
          placeholder={info.names[0]}
          onChange={(event) => {
            if (fieldsLocked) return;
            setName(event.target.value);
            usePetStore.getState().clearAdoptionError();
          }}
        />
      </Field>

      {adoptionError && (
        <div role="alert" className="lp-card border border-amber-400/35 px-3 py-2.5 text-xs leading-relaxed">
          {adoptionError.message}
        </div>
      )}

      {statusReason && (
        <div className="flex items-center justify-between gap-2">
          <p role="status" className={`text-xs leading-relaxed ${QUIET}`}>
            {statusReason}
          </p>
          {(isBalanceUnavailable || isBalanceStale) && !hasUncertainPending && (
            <button
              type="button"
              onClick={() => void usePlanetRewardsStore.getState().refresh()}
              className={`${QUIET_BUTTON} min-h-10 shrink-0 px-3 text-xs`}
            >
              Retry balance
            </button>
          )}
        </div>
      )}

      <div className="space-y-2">
        <button
          type="submit"
          disabled={!canSubmit}
          className={`${PRIMARY_BUTTON} w-full disabled:pointer-events-none disabled:opacity-45`}
        >
          {isBusy
            ? 'Adopting…'
            : hasUncertainPending
              ? 'Retry this adoption'
              : `Adopt ${displayName} · ${PET_ADOPTION_COST} Sunlit Coins`}
        </button>

        {hasUncertainPending && (
          <button
            type="button"
            disabled={isBusy}
            onClick={() => usePetStore.getState().clearPendingAdoption()}
            className={`${QUIET_BUTTON} w-full`}
          >
            Start over
          </button>
        )}
      </div>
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
