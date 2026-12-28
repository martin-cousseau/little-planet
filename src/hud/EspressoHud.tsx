'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  EmoteId,
  OutfitConfig,
  PlayerActivity,
} from '@/lib/realtime/interpolation';
import { CHAT_MAX_LENGTH } from '@/lib/realtime/presence';
import {
  EMOTE_META,
  EMOTE_ORDER,
  LOCAL_PLAYER_LABEL,
  useWorldStore,
  type AvatarTarget,
} from '@/store/worldStore';
import { PartnerRenameForm, PencilIcon } from './PartnerRename';
import { WardrobeSheet } from './WardrobeSheet';

export interface EspressoHudProps {
  onSendChat?: (text: string) => void;
  onSendEmote?: (emote: EmoteId) => void;
  onOutfitChange?: (outfit: OutfitConfig, target: AvatarTarget) => void;
  /** The new nickname is already in the store. */
  onRenamePartner?: () => void;
  onSelectHub?: (hubId: string) => void;
  onFocusPartner?: () => void;
}

const ACTIVITY_LABELS: Record<PlayerActivity, string> = {
  idle: 'Here',
  building: 'Decorating',
  studying: 'Studying',
  gym: 'Gym',
  journal: 'Journaling',
};

function getInitial(name: string): string {
  const trimmed = name.trim();
  // Spread by code point, because a nickname can start with an emoji.
  return [...trimmed][0]?.toUpperCase() ?? 'P';
}

export function EspressoHud({
  onSendChat,
  onSendEmote,
  onOutfitChange,
  onRenamePartner,
  onSelectHub,
  onFocusPartner,
}: EspressoHudProps) {
  const connectionStatus = useWorldStore((state) => state.connectionStatus);
  const currentHubId = useWorldStore((state) => state.currentHubId);
  const hubs = useWorldStore((state) => state.hubs);
  // Single fields only. The avatars' positions change many times per second.
  const localPlayerId = useWorldStore((state) => state.localPlayer.id);
  const partnerOnline = useWorldStore((state) => state.partner.online);
  const partnerActivity = useWorldStore((state) => state.partner.activity);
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
  const [renaming, setRenaming] = useState(false);
  const chatInputRef = useRef<HTMLInputElement | null>(null);

  const currentHub = hubs.find((hub) => hub.id === currentHubId) ?? hubs[0];
  const isChatOpen = activeSheet === 'chat';
  const isHubSwitcherOpen = activeSheet === 'hub-switcher';
  const isWardrobeOpen = activeSheet === 'wardrobe';

  useEffect(() => {
    if (isChatOpen) {
      chatInputRef.current?.focus();
    }
  }, [isChatOpen]);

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
    setChatDraft('');
    setActiveSheet('none');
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

  const partnerCue = partnerOnline
    ? ACTIVITY_LABELS[partnerActivity]
    : connectionStatus === 'offline-demo' && !signedIn
      ? 'Local demo'
      : 'Offline';

  return (
    <div className="pointer-events-none fixed inset-0 z-20">
      {/* Top-Left Floating Espresso Pills: Hub Switcher + Partner Presence */}
      <header
        className="pointer-events-none fixed left-0 top-0 z-20 flex flex-wrap items-center gap-2"
        style={{
          paddingTop: 'calc(var(--safe-top) + 12px)',
          paddingLeft: 'calc(var(--safe-left) + 14px)',
          paddingRight: 'calc(var(--safe-right) + 14px)',
        }}
      >
        {/* Hub Switcher Pill */}
        <button
          type="button"
          onClick={() => toggleSheet('hub-switcher')}
          aria-expanded={isHubSwitcherOpen}
          aria-haspopup="dialog"
          className="lp-glass-pill pointer-events-auto inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium tracking-tight shadow-lg hover:bg-[var(--lp-glass-bg-hover)]"
        >
          <span aria-hidden="true" className="text-sm leading-none">
            {currentHub?.icon ?? '☕'}
          </span>
          <span className="max-w-[140px] truncate sm:max-w-none">
            {currentHub?.name ?? 'University Atrium'}
          </span>
          <span aria-hidden="true" className="text-[10px] opacity-65">
            ▾
          </span>
        </button>

        {/* Partner Online Status Pill, with inline rename */}
        <div className="lp-glass-pill pointer-events-auto inline-flex items-center rounded-full py-1.5 pl-2 pr-1.5 text-xs font-medium shadow-lg">
          {renaming ? (
            <PartnerRenameForm onRenamed={onRenamePartner} onClose={() => setRenaming(false)} />
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  if (partnerOnline) onFocusPartner?.();
                }}
                aria-label={
                  partnerOnline
                    ? `${partnerNickname} is online (${partnerCue}). Walk over.`
                    : `${partnerNickname}: ${partnerCue}`
                }
                className="inline-flex items-center gap-2 rounded-full"
              >
                <span className="relative flex h-5 w-5 items-center justify-center rounded-full bg-white/12 text-[11px] font-semibold text-[var(--lp-glass-ink)]">
                  {getInitial(partnerNickname)}
                  <span className="absolute -bottom-0.5 -right-0.5 flex h-2.5 w-2.5 items-center justify-center">
                    {partnerOnline && (
                      <span
                        aria-hidden="true"
                        className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--lp-accent-sage)] opacity-65"
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className="relative inline-flex h-2 w-2 rounded-full border border-[#1D1613]"
                      style={{
                        backgroundColor: partnerOnline
                          ? 'var(--lp-accent-sage)'
                          : 'rgba(250, 245, 238, 0.35)',
                      }}
                    />
                  </span>
                </span>

                <span className="max-w-[92px] truncate text-[12px] text-[var(--lp-glass-ink)]">
                  {partnerNickname}
                </span>
                <span aria-hidden="true" className="text-[10px] opacity-35">
                  ·
                </span>
                <span className="text-[11px] text-[var(--lp-glass-muted)]">{partnerCue}</span>
              </button>
              <button
                type="button"
                onClick={() => setRenaming(true)}
                aria-label={`Rename ${partnerNickname}`}
                title="Rename"
                className="ml-1 flex h-6 w-6 items-center justify-center rounded-full text-[var(--lp-glass-muted)] hover:bg-white/12 hover:text-[var(--lp-glass-ink)]"
              >
                <PencilIcon />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Compact Warm-Paper Hub Switcher Sheet */}
      {isHubSwitcherOpen && (
        <div className="pointer-events-auto fixed inset-0 z-30">
          <button
            type="button"
            aria-label="Close hub switcher"
            onClick={() => setActiveSheet('none')}
            className="fixed inset-0 bg-black/20 backdrop-blur-[1px]"
          />
          <section
            role="dialog"
            aria-label="Switch world hub"
            className="lp-sheet relative z-10 w-[calc(100vw-28px)] max-w-[320px] rounded-3xl p-4 shadow-2xl"
            style={{
              marginTop: 'calc(var(--safe-top) + 58px)',
              marginLeft: 'calc(var(--safe-left) + 14px)',
            }}
          >
            <div className="mb-3 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--lp-sheet-muted)]">
                  World Hubs
                </p>
                <h2 className="text-sm font-semibold text-[var(--lp-sheet-ink)]">
                  Fast Travel
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveSheet('none')}
                className="rounded-full px-2.5 py-1 text-xs font-medium text-[var(--lp-sheet-muted)] hover:bg-black/5 dark:hover:bg-white/10"
              >
                Close
              </button>
            </div>

            <ul className="space-y-2">
              {hubs.map((hub) => {
                const isCurrent = hub.id === currentHubId;
                const isComingSoon = hub.available === false;

                return (
                  <li key={hub.id}>
                    <button
                      type="button"
                      disabled={isComingSoon}
                      onClick={() => handleSelectHub(hub.id, hub.available)}
                      className={`lp-sheet-card flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-all ${
                        isCurrent
                          ? 'ring-2 ring-[var(--lp-accent-sage)]'
                          : isComingSoon
                            ? 'cursor-not-allowed opacity-60'
                            : 'hover:brightness-97'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--lp-sheet-bg)] text-base"
                      >
                        {hub.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-[var(--lp-sheet-ink)]">
                            {hub.name}
                          </span>
                          {isCurrent && (
                            <span className="rounded-full bg-[var(--lp-accent-sage)]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--lp-accent-sage)]">
                              Here
                            </span>
                          )}
                          {isComingSoon && (
                            <span className="rounded-full bg-black/8 px-1.5 py-0.5 text-[10px] font-medium text-[var(--lp-sheet-muted)] dark:bg-white/10">
                              Soon
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-[var(--lp-sheet-muted)]">
                          {hub.subtitle}
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}

      {/* Sleek Floating Chat Bubble Composer Pill */}
      {isChatOpen && (
        <div
          className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-3.5"
          style={{
            paddingBottom: 'calc(var(--safe-bottom) + 68px)',
            paddingLeft: 'calc(var(--safe-left) + 14px)',
            paddingRight: 'calc(var(--safe-right) + 14px)',
          }}
        >
          <form
            onSubmit={handleSubmitChat}
            className="lp-glass-pill pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-full py-1.5 pl-4 pr-1.5 shadow-2xl"
          >
            <input
              ref={chatInputRef}
              type="text"
              value={chatDraft}
              maxLength={CHAT_MAX_LENGTH}
              onChange={(event) => setChatDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setActiveSheet('none');
                }
              }}
              placeholder="Say something cozy…"
              aria-label="Chat bubble message"
              className="min-w-0 flex-1 bg-transparent text-xs text-[var(--lp-glass-ink)] placeholder:text-[var(--lp-glass-muted)] focus:outline-none"
            />
            <span className="lp-tabular shrink-0 font-mono text-[10px] text-[var(--lp-glass-muted)]">
              {chatDraft.length}/{CHAT_MAX_LENGTH}
            </span>
            <button
              type="submit"
              className="shrink-0 rounded-full bg-[var(--lp-accent-sage)] px-3 py-1.5 text-xs font-semibold text-[#FAF5EE] transition-opacity hover:opacity-95"
            >
              Send
            </button>
          </form>
        </div>
      )}

      {/* Bottom-Right Floating Action Pills: Emote Wheel, Chat Composer, Wardrobe */}
      <div
        className="pointer-events-none fixed bottom-0 right-0 z-20 flex flex-col items-end gap-2"
        style={{
          paddingBottom: 'calc(var(--safe-bottom) + 14px)',
          paddingRight: 'calc(var(--safe-right) + 14px)',
        }}
      >
        {/* Fan / Quick-Pick Emote Wheel Pill */}
        {emoteWheelOpen && (
          <div
            role="menu"
            aria-label="Quick emotes"
            className="lp-glass-pill pointer-events-auto flex items-center gap-1 rounded-full p-1.5 shadow-2xl"
          >
            {EMOTE_ORDER.map((emoteId) => {
              const meta = EMOTE_META[emoteId];
              return (
                <button
                  key={emoteId}
                  type="button"
                  role="menuitem"
                  onClick={() => handleTriggerEmote(emoteId)}
                  title={meta.label}
                  aria-label={`Emote: ${meta.label}`}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-base transition-transform hover:scale-110 hover:bg-white/12 active:scale-95"
                >
                  <span aria-hidden="true">{meta.emoji}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Primary Action Pill Row */}
        <div className="pointer-events-auto flex items-center gap-2">
          {/* Emote Wheel Trigger */}
          <button
            type="button"
            onClick={() => setEmoteWheelOpen(!emoteWheelOpen)}
            aria-expanded={emoteWheelOpen}
            aria-label="Open emote picker"
            className={`lp-glass-pill inline-flex h-10 w-10 items-center justify-center rounded-full shadow-lg hover:bg-[var(--lp-glass-bg-hover)] ${
              emoteWheelOpen ? 'ring-2 ring-[var(--lp-accent-honey)]' : ''
            }`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              className="h-4.5 w-4.5"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="10" cy="10" r="7.5" />
              <path d="M7.2 11.8c.7 1.1 1.7 1.7 2.8 1.7s2.1-.6 2.8-1.7" />
              <circle cx="7.5" cy="8.2" r="0.8" fill="currentColor" stroke="none" />
              <circle cx="12.5" cy="8.2" r="0.8" fill="currentColor" stroke="none" />
            </svg>
          </button>

          {/* Chat Composer Trigger */}
          <button
            type="button"
            onClick={() => toggleSheet('chat')}
            aria-expanded={isChatOpen}
            aria-label="Open chat bubble composer"
            className={`lp-glass-pill inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium shadow-lg hover:bg-[var(--lp-glass-bg-hover)] ${
              isChatOpen ? 'ring-2 ring-[var(--lp-accent-sage)]' : ''
            }`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              className="h-4 w-4"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5A2.5 2.5 0 0 1 13.5 13H9l-3.5 3v-3H6.5A2.5 2.5 0 0 1 4 10.5v-5Z" />
            </svg>
            <span className="hidden sm:inline">Say</span>
          </button>

          {/* Wardrobe Trigger */}
          <button
            type="button"
            onClick={() => toggleSheet('wardrobe')}
            aria-expanded={isWardrobeOpen}
            aria-label="Open wardrobe"
            className={`lp-glass-pill inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium shadow-lg hover:bg-[var(--lp-glass-bg-hover)] ${
              isWardrobeOpen ? 'ring-2 ring-[var(--lp-accent-sage)]' : ''
            }`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              className="h-4 w-4"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M7 4.2 10 6l3-1.8 3.2 2.4-1.5 3-1.7-.8V16H7V8.8l-1.7.8-1.5-3L7 4.2Z" />
            </svg>
            <span className="hidden sm:inline">Wardrobe</span>
          </button>
        </div>
      </div>

      {/* Wardrobe Sheet */}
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
