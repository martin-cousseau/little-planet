'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { EphemeralMoodPicker } from '@/features/mood/EphemeralMoodPicker';
import { PinHudButton } from '@/features/pins/PinHudButton';
import { usePinStore } from '@/features/pins/pinStore';
import { LOCAL_PREVIEW_USER_ID, useMoodStore } from '@/features/mood/moodStore';
import { CoinHudPill } from '@/features/rewards/CoinHudPill';
import { RewardsPopover } from '@/features/rewards/RewardsPopover';
import { useFeatureUi } from '@/features/shared/featureUi';
import { DailyTasksHudButton } from '@/features/tasks/DailyTasksHudButton';
import { QuickTasksSheet } from '@/features/tasks/QuickTasksSheet';
import { useTasksSnapshot } from '@/features/tasks/useTasksSnapshot';
import { rememberSunlitReturnPosition } from '@/features/travel/travelNavigation';
import { useTasksStore } from '@/stores/useTasksStore';
import type {
  EmoteId,
  OutfitConfig,
  PlayerActivity,
} from '@/lib/realtime/interpolation';
import { audioEngine } from '@/lib/audio';
import {
  formatLastConnected,
  formatLastConnectedCompact,
  parseLastSeenTimestamp,
} from '@/lib/lastConnected';
import { CHAT_MAX_LENGTH } from '@/lib/realtime/presence';
import {
  EMOTE_META,
  EMOTE_ORDER,
  LOCAL_PLAYER_LABEL,
  useWorldStore,
  type AvatarTarget,
} from '@/store/worldStore';
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  GearIcon,
  LockIcon,
  MessageIcon,
  SendIcon,
  ShirtIcon,
  SmileIcon,
} from './icons';
import { SettingsSheet } from './SettingsSheet';
import { useNowTick } from './useNowTick';
import { useVisualViewportInset } from './useVisualViewportInset';
import { WardrobeSheet } from './WardrobeSheet';

export interface EspressoHudProps {
  onSendChat?: (text: string) => void;
  onSendEmote?: (emote: EmoteId) => void;
  onOutfitChange?: (outfit: OutfitConfig, target: AvatarTarget) => void;
  /** The new nickname is already in the store. */
  onRenamePartner?: () => void;
  onSelectHub?: (hubId: string) => void;
  onFocusPartner?: () => void;
  onInspectPartner?: () => void;
}

const ACTIVITY_LABELS: Record<PlayerActivity, string> = {
  idle: 'Here',
  building: 'Decorating',
  studying: 'Studying',
  gym: 'Gym',
  journal: 'Journaling',
};

/** Short label for constrained mobile viewports; the full name stays in aria-label and title. */
function compactHubLabel(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= 10) return trimmed;
  const first = trimmed.split(/\s+/)[0];
  return first && first.length <= 10 ? first : trimmed.slice(0, 9);
}

/** The length counter stays away until it has something to say. */
const COUNTER_FROM = CHAT_MAX_LENGTH - 20;

/** 40px to look at, 46px to touch. */
const ICON_BUTTON =
  'lp-glass-pill relative flex h-10 w-10 items-center justify-center rounded-full after:absolute after:-inset-[3px] after:rounded-full hover:bg-[var(--lp-glass-bg-hover)] aria-expanded:bg-[var(--lp-glass-bg-hover)] aria-expanded:border-[var(--lp-glass-border-focus)]';

/** The round buttons stacked in the bottom-right corner. */
const CORNER_BUTTON =
  'lp-glass-pill pointer-events-auto relative flex h-12 w-12 items-center justify-center rounded-full transition-colors hover:bg-[var(--lp-glass-bg-hover)]';

const BAR_BUTTON =
  'relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors after:absolute after:-inset-[2px] after:rounded-full hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] aria-expanded:text-[var(--lp-glass-ink)]';

function PresenceDot({ state }: { state: 'here' | 'connecting' | 'waiting' | 'offline' }) {
  const look = {
    here: 'bg-[var(--lp-live)] shadow-[0_0_0_3px_rgba(143,208,184,0.18)]',
    connecting: 'lp-connecting bg-[var(--lp-accent-honey)]',
    waiting: 'bg-[rgba(250,245,238,0.45)]',
    offline: 'border border-[rgba(250,245,238,0.5)]',
  }[state];
  return <span aria-hidden="true" className={`h-[7px] w-[7px] shrink-0 rounded-full ${look}`} />;
}

function HubIcon({ icon }: { icon: string }) {
  if (icon.startsWith('/')) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={icon}
        alt=""
        aria-hidden="true"
        width={28}
        height={28}
        decoding="async"
        className="h-7 w-7 shrink-0 rounded-lg object-contain"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center text-[18px] leading-none"
    >
      {icon}
    </span>
  );
}

interface EmotePickerProps {
  onPick: (emote: EmoteId) => void;
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  className: string;
}

function EmotePicker({ onPick, onPointerDown, className }: EmotePickerProps) {
  return (
    <div
      role="menu"
      aria-label="Quick emotes"
      className={`lp-glass-panel lp-arrive absolute right-0 flex gap-0.5 rounded-full p-1 ${className}`}
    >
      {EMOTE_ORDER.map((emoteId) => {
        const meta = EMOTE_META[emoteId];
        return (
          <button
            key={emoteId}
            type="button"
            role="menuitem"
            onPointerDown={onPointerDown}
            onClick={() => onPick(emoteId)}
            title={meta.label}
            aria-label={`Emote: ${meta.label}`}
            className="flex h-11 w-11 items-center justify-center rounded-full text-xl leading-none transition-[background-color,scale] hover:bg-[var(--lp-glass-wash)] active:scale-90 sm:h-10 sm:w-10"
          >
            <span aria-hidden="true">{meta.emoji}</span>
          </button>
        );
      })}
    </div>
  );
}

export function EspressoHud({
  onSendChat,
  onSendEmote,
  onOutfitChange,
  onRenamePartner,
  onSelectHub,
  onFocusPartner,
  onInspectPartner,
}: EspressoHudProps) {
  const connectionStatus = useWorldStore((state) => state.connectionStatus);
  const currentHubId = useWorldStore((state) => state.currentHubId);
  const hubs = useWorldStore((state) => state.hubs);
  // Single fields only. The avatars' positions change many times per second.
  const userId = useWorldStore((state) => state.userId);
  const localPlayerId = useWorldStore((state) => state.localPlayer.id);
  const ownMoodUserId = userId ?? localPlayerId ?? LOCAL_PREVIEW_USER_ID;
  const ownMood = useMoodStore((state) => state.moodsByUser[ownMoodUserId]);
  const partnerOnline = useWorldStore((state) => state.partner.online);
  const partnerActivity = useWorldStore((state) => state.partner.activity);
  const partnerLastSeenAt = useWorldStore((state) => state.partner.lastSeenAt);
  const partnerNickname = useWorldStore((state) => state.partnerNickname);
  const signedIn = useWorldStore((state) => state.spaceId !== null);
  const activeSheet = useWorldStore((state) => state.activeSheet);
  const emoteWheelOpen = useWorldStore((state) => state.emoteWheelOpen);

  const setActiveSheet = useWorldStore((state) => state.setActiveSheet);
  const toggleSheet = useWorldStore((state) => state.toggleSheet);
  const setEmoteWheelOpen = useWorldStore((state) => state.setEmoteWheelOpen);
  const setCurrentHub = useWorldStore((state) => state.setCurrentHub);
  const pushChatBubble = useWorldStore((state) => state.pushChatBubble);
  const pushEmoteBubble = useWorldStore((state) => state.pushEmoteBubble);

  const [chatDraft, setChatDraft] = useState('');
  const [switcherLeft, setSwitcherLeft] = useState<number | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const coinTriggerRef = useRef<HTMLButtonElement | null>(null);
  const tasksTriggerRef = useRef<HTMLButtonElement | null>(null);
  const identityWrapperRef = useRef<HTMLDivElement | null>(null);
  const hubTriggerRef = useRef<HTMLButtonElement | null>(null);
  const chatBarRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const rewardsPanelId = useId();
  const quickTasksPanelId = useId();

  const isQuickTasksOpen = useTasksSnapshot((state) => state.isQuickAddOpen);
  const setQuickAddOpen = useTasksStore((state) => state.setQuickAddOpen);
  const featurePanel = useFeatureUi((state) => state.panel);

  const currentHub = hubs.find((hub) => hub.id === currentHubId) ?? hubs[0];
  const hubName = currentHub?.name ?? 'Sunlit Conservatory';
  const shortHubName = compactHubLabel(hubName);
  const isChatOpen = activeSheet === 'chat';
  const isHubSwitcherOpen = activeSheet === 'hub-switcher';
  const isRewardsOpen = activeSheet === 'rewards';
  const isWardrobeOpen = activeSheet === 'wardrobe';
  const isSettingsOpen = activeSheet === 'settings';
  const isMoodPickerOpen = activeSheet === 'mood-picker';
  const isModalOpen = isWardrobeOpen || isSettingsOpen;

  const keyboardInset = useVisualViewportInset();
  // Only the open chat bar follows the keyboard; the closed corner buttons stay put.
  const chatLift = isChatOpen ? keyboardInset : 0;

  // The bar is always there, so an open chat means a focused field. Letting go
  // of it closes the keyboard and gives the movement keys back. preventScroll
  // keeps iOS from panning the fixed layout to reveal the field.
  useEffect(() => {
    if (isChatOpen) chatInputRef.current?.focus({ preventScroll: true });
    else chatInputRef.current?.blur();
  }, [isChatOpen]);

  // iOS Safari only opens the keyboard for a focus() made inside the tap itself.
  // The field mounts with the open bar, so commit that render before focusing.
  const openChat = () => {
    flushSync(() => setActiveSheet('chat'));
    chatInputRef.current?.focus({ preventScroll: true });
  };

  // Tapping a bar button must not blur the field first: on iOS that drops the
  // keyboard, moves the bar, and can swallow the tap before click/submit fires.
  const keepChatFocus = (event: React.PointerEvent<HTMLElement>) => {
    if (document.activeElement === chatInputRef.current) event.preventDefault();
  };

  const stopWorldGestures = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  // iOS keeps the keyboard up when a tap lands on something that cannot take
  // focus, like the world. Waiting for the release lets that tap walk first.
  useEffect(() => {
    if (!isChatOpen && !emoteWheelOpen) return;
    const handleRelease = (event: PointerEvent) => {
      if (event.target instanceof Node && hudRef.current?.contains(event.target)) return;
      if (isChatOpen) setActiveSheet('none');
      if (emoteWheelOpen) setEmoteWheelOpen(false);
    };
    window.addEventListener('pointerup', handleRelease);
    return () => window.removeEventListener('pointerup', handleRelease);
  }, [emoteWheelOpen, isChatOpen, setActiveSheet, setEmoteWheelOpen]);

  useEffect(() => {
    if (!isHubSwitcherOpen && !emoteWheelOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isHubSwitcherOpen) setActiveSheet('none');
        if (emoteWheelOpen) setEmoteWheelOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [emoteWheelOpen, isHubSwitcherOpen, setActiveSheet, setEmoteWheelOpen]);

  // Anchor the hub switcher beneath the hub trigger, clamped inside the safe viewport edges.
  useLayoutEffect(() => {
    if (!isHubSwitcherOpen) {
      setSwitcherLeft(null);
      return;
    }
    const updateAnchor = () => {
      const trigger = hubTriggerRef.current;
      const header = trigger?.closest('header');
      if (!trigger || !header) return;
      const triggerRect = trigger.getBoundingClientRect();
      const headerStyle = window.getComputedStyle(header);
      if (triggerRect.width <= 0) return;
      const safeLeftEdge = Number.parseFloat(headerStyle.paddingLeft) || 14;
      const safeRightPad = Number.parseFloat(headerStyle.paddingRight) || 14;
      const safeRightEdge = window.innerWidth - safeRightPad;
      const panelWidth = Math.min(300, Math.max(0, safeRightEdge - safeLeftEdge));
      const clamped = Math.max(
        safeLeftEdge,
        Math.min(triggerRect.left, safeRightEdge - panelWidth),
      );
      setSwitcherLeft(Math.round(clamped));
    };
    updateAnchor();
    window.addEventListener('resize', updateAnchor);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        updateAnchor();
      });
      if (coinTriggerRef.current) observer.observe(coinTriggerRef.current);
      if (identityWrapperRef.current) observer.observe(identityWrapperRef.current);
    }

    return () => {
      window.removeEventListener('resize', updateAnchor);
      observer?.disconnect();
    };
  }, [isHubSwitcherOpen]);

  useEffect(() => {
    if (activeSheet !== 'none') setQuickAddOpen(false);
  }, [activeSheet, setQuickAddOpen]);

  useEffect(() => {
    if (featurePanel !== 'none') setQuickAddOpen(false);
  }, [featurePanel, setQuickAddOpen]);

  const handleBeforeOpenQuickTasks = useCallback(() => {
    if (useWorldStore.getState().activeSheet !== 'none') setActiveSheet('none');
    if (useFeatureUi.getState().panel !== 'none') useFeatureUi.getState().close();
    if (usePinStore.getState().placementMode) usePinStore.getState().exitPlacementMode();
  }, [setActiveSheet]);

  const handleToggleRewards = () => {
    const opening = useWorldStore.getState().activeSheet !== 'rewards';
    toggleSheet('rewards');
    if (opening) {
      audioEngine.play('reward.coinCling');
    }
  };

  const handleOpenDailyCheckIn = () => {
    setActiveSheet('none');
    useFeatureUi.getState().open('life', 'checkin');
  };

  const handleSubmitChat = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = chatDraft.trim();
    if (trimmed.length === 0) {
      setActiveSheet('none');
      return;
    }

    const bounded = trimmed.slice(0, CHAT_MAX_LENGTH);
    pushChatBubble({
      playerId: localPlayerId,
      displayName: LOCAL_PLAYER_LABEL,
      text: bounded,
    });
    onSendChat?.(bounded);
    audioEngine.play('ui.chatSend');
    setChatDraft('');
    setActiveSheet('none');
  };

  const handleToggleEmotes = () => {
    setEmoteWheelOpen(!emoteWheelOpen);
  };

  const handleTriggerEmote = (emote: EmoteId) => {
    pushEmoteBubble({
      playerId: localPlayerId,
      emote,
    });
    onSendEmote?.(emote);
    setEmoteWheelOpen(false);
  };

  const handleSelectHub = (hubId: string, available: boolean | undefined) => {
    if (available === false) return;
    setCurrentHub(hubId);
    onSelectHub?.(hubId);
    setActiveSheet('none');
  };

  const connecting = connectionStatus === 'connecting';
  const isLocalDemo = connectionStatus === 'offline-demo' && !signedIn;
  const partnerCue = partnerOnline
    ? ACTIVITY_LABELS[partnerActivity]
    : connecting
      ? 'Connecting'
      : isLocalDemo
        ? 'Local demo'
        : 'Offline';
  const isPartnerOffline = !partnerOnline && !connecting && !isLocalDemo;
  const hasPartnerLastSeen =
    isPartnerOffline && parseLastSeenTimestamp(partnerLastSeenAt) !== null;
  const now = useNowTick(hasPartnerLastSeen);
  const lastConnected = hasPartnerLastSeen
    ? formatLastConnected(partnerLastSeenAt, now)
    : null;
  const compactLastConnected = hasPartnerLastSeen
    ? formatLastConnectedCompact(partnerLastSeenAt, now)
    : null;
  const compactPartnerStatus = compactLastConnected
    ? `Seen ${compactLastConnected}`
    : partnerCue;
  const canInspectOffline = !partnerOnline && Boolean(onInspectPartner);
  const offlineAriaBase = lastConnected
    ? `${partnerNickname}: ${partnerCue}, last connected ${lastConnected}`
    : `${partnerNickname}: ${partnerCue}`;
  const partnerAriaLabel = partnerOnline
    ? `${partnerNickname} is online (${partnerCue}). Walk over.`
    : canInspectOffline
      ? `${offlineAriaBase}. View profile.`
      : offlineAriaBase;
  const partnerTitle = partnerOnline
    ? partnerNickname
    : lastConnected
      ? `${partnerNickname} · ${partnerCue} (last connected ${lastConnected})${canInspectOffline ? ' — View profile' : ''}`
      : canInspectOffline
        ? `${partnerNickname} · ${partnerCue} — View profile`
        : partnerNickname;
  const presence = partnerOnline
    ? 'here'
    : connecting
      ? 'connecting'
      : connectionStatus === 'connected'
        ? 'waiting'
        : 'offline';

  const emotesAt = emoteWheelOpen && isChatOpen ? 'bar' : null;
  const hasDraft = chatDraft.trim().length > 0;

  return (
    <div ref={hudRef} className="pointer-events-none fixed inset-0 z-20">
      <header
        // Behind a modal sheet nothing can take the focus. The chat field would close it.
        inert={isModalOpen}
        className="fixed inset-x-0 top-0 z-30"
        style={{
          paddingTop: 'calc(var(--safe-top) + 12px)',
          paddingLeft: 'calc(var(--safe-left) + 14px)',
          paddingRight: 'calc(var(--safe-right) + 14px)',
        }}
      >
        <div className="lp-hud-scope">
          <div className="lp-hud-row">
            <CoinHudPill
              ref={coinTriggerRef}
              expanded={isRewardsOpen}
              controlsId={rewardsPanelId}
              onToggle={handleToggleRewards}
            />

            {/* Where you are, and who is there with you */}
            <div ref={identityWrapperRef} className="lp-hud-identity">
              <div className="lp-glass-pill pointer-events-auto flex h-10 w-fit min-w-0 max-w-full items-center rounded-full pr-1 text-[13px] tracking-[-0.01em]">
                <button
                  ref={hubTriggerRef}
                  type="button"
                  onClick={() => toggleSheet('hub-switcher')}
                  aria-expanded={isHubSwitcherOpen}
                  aria-haspopup="dialog"
                  aria-label={`Switch world hub: ${hubName}`}
                  title={hubName}
                  className="lp-hud-hub relative flex h-full min-w-[40px] flex-none items-center justify-center gap-1.5 rounded-full px-2 font-semibold after:absolute after:-inset-y-[3px] after:inset-x-0"
                >
                  <span className="lp-hud-hub-full min-w-0 truncate">{hubName}</span>
                  <span aria-hidden="true" className="lp-hud-hub-short min-w-0 truncate">
                    {shortHubName}
                  </span>
                  <span aria-hidden="true" className="lp-hud-hub-icon items-center opacity-80">
                    <ChevronDownIcon size={14} />
                  </span>
                  <span aria-hidden="true" className="lp-hud-hub-chevron shrink-0 opacity-50">
                    <ChevronDownIcon size={13} />
                  </span>
                </button>

                <div className="lp-hud-partner-slot flex h-[30px] min-w-0 flex-initial items-center rounded-full bg-[#fff6e8]/6">
                  <button
                    type="button"
                    onClick={() => {
                      if (partnerOnline) onFocusPartner?.();
                      else onInspectPartner?.();
                    }}
                    title={partnerTitle}
                    aria-label={partnerAriaLabel}
                    className={`relative flex h-full min-w-0 flex-auto items-center gap-1.5 rounded-full px-2 text-left font-medium after:absolute after:-inset-y-2 after:inset-x-0 ${
                      partnerOnline || canInspectOffline ? '' : 'cursor-default'
                    }`}
                  >
                    <PresenceDot state={presence} />
                    <span className="flex min-w-0 flex-initial flex-col justify-center">
                      <span className="lp-hud-nickname min-w-0 max-w-[24rem] flex-initial truncate">
                        {partnerNickname}
                      </span>
                      <span
                        aria-hidden="true"
                        data-testid={
                          compactLastConnected
                            ? 'hud-partner-last-connected-compact'
                            : 'hud-partner-status-compact'
                        }
                        className="lp-hud-partner-subcue lp-tabular min-w-0 truncate text-[11px] font-normal leading-[1.2] text-[var(--lp-glass-muted)]"
                      >
                        {compactPartnerStatus}
                      </span>
                    </span>
                    <span className="lp-hud-partner-cue shrink-0 text-left font-normal text-[var(--lp-glass-muted)]">
                      {lastConnected ? (
                        <>
                          <span className="block text-[11px] leading-[1.1]">{partnerCue}</span>
                          <span
                            data-testid="hud-partner-last-connected"
                            className="lp-tabular block whitespace-nowrap text-[10px] leading-[1.05] text-[var(--lp-glass-muted)]/75"
                          >
                            {lastConnected}
                          </span>
                        </>
                      ) : (
                        partnerCue
                      )}
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div
              className={`pointer-events-auto relative flex shrink-0 justify-end gap-2.5 ${
                // On a wide screen the drawer lies exactly here.
                isWardrobeOpen ? 'md:invisible' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => toggleSheet('wardrobe')}
                aria-expanded={isWardrobeOpen}
                aria-label="Open wardrobe"
                title="Wardrobe"
                className={ICON_BUTTON}
              >
                <ShirtIcon />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Dedicated Daily Tasks HUD trigger below the top-left Coin pill */}
      <div inert={isModalOpen}>
        <DailyTasksHudButton
          ref={tasksTriggerRef}
          controlsId={quickTasksPanelId}
          shortcutBlocked={isModalOpen || isChatOpen || featurePanel !== 'none'}
          onBeforeOpen={handleBeforeOpenQuickTasks}
        />
      </div>

      {/* 1-Tap Quick-Add popover (desktop) / keyboard-aware bottom sheet (mobile) */}
      {isQuickTasksOpen && (
        <QuickTasksSheet
          id={quickTasksPanelId}
          triggerRef={tasksTriggerRef}
          onClose={() => setQuickAddOpen(false)}
        />
      )}

      {/* Shared Sunlit Coin rewards card, dropping from the top-left coin pill */}
      {isRewardsOpen && (
        <RewardsPopover
          id={rewardsPanelId}
          triggerRef={coinTriggerRef}
          onClose={() => setActiveSheet('none')}
          onOpenCheckIn={handleOpenDailyCheckIn}
        />
      )}

      {/* Places to go, dropping from the hub pill */}
      {isHubSwitcherOpen && (
        <div className="pointer-events-none fixed inset-0 z-20">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close hub switcher"
            onClick={() => setActiveSheet('none')}
            className="pointer-events-auto fixed inset-0 cursor-default"
          />
          <section
            role="dialog"
            aria-label="Switch world hub"
            className="lp-glass-panel lp-arrive pointer-events-auto fixed z-30 w-[calc(100vw-var(--safe-left)-var(--safe-right)-28px)] max-w-[300px] origin-top-left rounded-[22px] p-1.5"
            style={{
              top: 'var(--lp-hud-overlay-top)',
              left:
                switcherLeft !== null
                  ? `${switcherLeft}px`
                  : 'calc(var(--safe-left) + var(--lp-hud-edge))',
            }}
          >
            <ul>
              {hubs.map((hub) => {
                const isCurrent = hub.id === currentHubId;
                const isComingSoon = hub.available === false;

                if (hub.href && !isComingSoon) {
                  return (
                    <li key={hub.id}>
                      <Link
                        href={hub.href}
                        prefetch={false}
                        onNavigate={() => {
                          rememberSunlitReturnPosition();
                          setActiveSheet('none');
                          useFeatureUi.getState().close();
                          useTasksStore.getState().setQuickAddOpen(false);
                        }}
                        className="flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--lp-glass-wash)]"
                      >
                        <HubIcon icon={hub.icon} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold tracking-[-0.01em]">
                            {hub.name}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-[var(--lp-glass-muted)]">
                            {hub.subtitle}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                }

                return (
                  <li key={hub.id}>
                    <button
                      type="button"
                      disabled={isComingSoon}
                      aria-current={isCurrent ? 'location' : undefined}
                      onClick={() => handleSelectHub(hub.id, hub.available)}
                      className="flex min-h-11 w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors enabled:hover:bg-[var(--lp-glass-wash)] disabled:cursor-default disabled:opacity-55"
                    >
                      <HubIcon icon={hub.icon} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold tracking-[-0.01em]">
                          {hub.name}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-[var(--lp-glass-muted)]">
                          {hub.subtitle}
                        </span>
                      </span>
                      {isCurrent && <CheckIcon size={16} />}
                      {isComingSoon && <LockIcon size={14} />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}

      {/* Settings above the retractable chat control, anchored on the bottom-right */}
      <div
        inert={isModalOpen}
        className="fixed inset-x-0 bottom-0 flex justify-end"
        data-chat-lift={chatLift > 0 ? chatLift : undefined}
        style={{
          // Above the keyboard the home-indicator gap is gone, so hug it with 8px.
          bottom: chatLift > 0 ? chatLift : undefined,
          paddingBottom: chatLift > 0 ? '8px' : 'calc(var(--safe-bottom) + 12px)',
          paddingLeft: 'calc(var(--safe-left) + 14px)',
          paddingRight: 'calc(var(--safe-right) + 14px)',
        }}
      >
        {isChatOpen ? (
          <div
            ref={chatBarRef}
            onBlur={(event) => {
              const nextFocus = event.relatedTarget;
              // No relatedTarget means focus went to something that cannot hold it:
              // a bar button on iOS, or the OS emoji keyboard. Never close for that;
              // a tap outside the HUD still closes the bar on pointerup.
              if (!(nextFocus instanceof Node)) return;
              if (chatBarRef.current?.contains(nextFocus)) return;
              if (!chatDraft.trim() && !useWorldStore.getState().emoteWheelOpen) {
                setActiveSheet('none');
              }
            }}
            onPointerDown={stopWorldGestures}
            onTouchStart={stopWorldGestures}
            onTouchEnd={stopWorldGestures}
            className="lp-arrive pointer-events-auto relative z-30 w-full max-w-[420px] origin-bottom-right [touch-action:manipulation]"
          >
            {emotesAt === 'bar' && (
              <EmotePicker
                onPick={handleTriggerEmote}
                onPointerDown={keepChatFocus}
                className="pointer-events-auto bottom-full z-30 mb-2 origin-bottom-right"
              />
            )}
            <form
              onSubmit={handleSubmitChat}
              className="lp-glass-pill flex h-[46px] items-center gap-1 rounded-full px-1 focus-within:border-[var(--lp-glass-border-focus)] focus-within:bg-[var(--lp-glass-bg-dense)]"
            >
              <button
                type="button"
                onPointerDown={keepChatFocus}
                onClick={() => {
                  setEmoteWheelOpen(false);
                  setActiveSheet('none');
                }}
                aria-label="Close chat"
                title="Close chat"
                className={BAR_BUTTON}
              >
                <CloseIcon size={16} />
              </button>
              <input
                ref={chatInputRef}
                type="text"
                value={chatDraft}
                maxLength={CHAT_MAX_LENGTH}
                autoComplete="off"
                enterKeyHint="send"
                onChange={(event) => setChatDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setEmoteWheelOpen(false);
                    setActiveSheet('none');
                  }
                }}
                placeholder="Say something…"
                aria-label="Chat bubble message"
                // 16px keeps iOS from zooming in when the field takes focus.
                className="h-full min-w-0 flex-1 touch-manipulation bg-transparent px-1.5 text-base text-[var(--lp-glass-ink)] caret-[var(--lp-accent-honey)] outline-none placeholder:text-[var(--lp-glass-muted)]"
              />
              {chatDraft.length >= COUNTER_FROM && (
                <span className="lp-tabular shrink-0 px-1.5 text-xs text-[var(--lp-glass-muted)]">
                  {CHAT_MAX_LENGTH - chatDraft.length}
                </span>
              )}
              <button
                type="button"
                onPointerDown={keepChatFocus}
                onClick={handleToggleEmotes}
                aria-expanded={emotesAt === 'bar'}
                aria-label="Send an emote"
                title="Emotes"
                className={BAR_BUTTON}
              >
                <SmileIcon />
              </button>
              <button
                type="submit"
                onPointerDown={keepChatFocus}
                aria-label="Send"
                title="Send"
                className={
                  hasDraft
                    ? 'relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--lp-cream)] text-[var(--lp-espresso)] transition-colors after:absolute after:-inset-[2px] after:rounded-full'
                    : BAR_BUTTON
                }
              >
                <SendIcon size={17} />
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5" data-testid="corner-action-stack">
            <PinHudButton />
            <button
              type="button"
              data-testid="quick-mood-button"
              onClick={() => toggleSheet('mood-picker')}
              aria-expanded={isMoodPickerOpen}
              aria-haspopup="dialog"
              aria-label={
                ownMood?.emoji ? `Daily mood: ${ownMood.emoji}. Change mood` : 'Set daily mood'
              }
              title={ownMood?.emoji ? `Mood: ${ownMood.emoji}` : 'Set mood'}
              className={CORNER_BUTTON}
            >
              {ownMood?.emoji ? (
                <span aria-hidden="true" className="text-[22px] leading-none">
                  {ownMood.emoji}
                </span>
              ) : (
                <SmileIcon size={20} />
              )}
              {ownMood?.source === 'kiss_streak' && ownMood.kissStreak > 0 && (
                <span
                  aria-hidden="true"
                  data-testid="quick-mood-streak-dot"
                  className="lp-mood-streak-dot absolute right-2 top-2 h-2 w-2 rounded-full bg-[#ff8fa3] ring-2 ring-[#231915]"
                />
              )}
            </button>
            <button
              type="button"
              onClick={() => toggleSheet('settings')}
              aria-expanded={isSettingsOpen}
              aria-haspopup="dialog"
              aria-label="Settings"
              title="Settings"
              className={CORNER_BUTTON}
            >
              <GearIcon size={20} />
            </button>
            <button
              type="button"
              onClick={openChat}
              aria-expanded={false}
              aria-label="Open chat"
              title="Chat"
              className={CORNER_BUTTON}
            >
              <MessageIcon size={20} />
            </button>
          </div>
        )}
      </div>

      {isMoodPickerOpen && <EphemeralMoodPicker onClose={() => setActiveSheet('none')} />}

      {isSettingsOpen && <SettingsSheet onClose={() => setActiveSheet('none')} />}

      {isWardrobeOpen && (
        <WardrobeSheet
          onClose={() => setActiveSheet('none')}
          onOutfitChange={onOutfitChange}
          onRenamePartner={onRenamePartner}
        />
      )}
    </div>
  );
}
