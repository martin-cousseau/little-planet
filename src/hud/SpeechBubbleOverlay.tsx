'use client';

import { useEffect, useMemo, type CSSProperties } from 'react';
import {
  worldToScreen,
  type CameraState,
  type ScreenPoint,
  type WorldPoint,
} from '@/engine/isoMath';
import {
  EMOTE_META,
  LOCAL_PLAYER_LABEL,
  useWorldStore,
  type SpeechBubble,
} from '@/store/worldStore';

export interface SpeechBubbleOverlayProps {
  /** Active isometric camera used to project player world coordinates into screen pixels. */
  camera?: CameraState;
  /** Optional explicit screen anchor for the local player's head. */
  localScreenPos?: ScreenPoint;
  /** Optional explicit screen anchor for the partner's head. */
  partnerScreenPos?: ScreenPoint;
  /** Logical pixel height offset above avatar feet (multiplied by camera.zoom). Defaults to 42. */
  avatarHeadOffsetPx?: number;
}

const PRUNE_INTERVAL_MS = 250;
const DEFAULT_HEAD_OFFSET_PX = 42;

interface AnchorResolution {
  style: { left: string; top: string };
}

function resolveAnchor(
  explicitPos: ScreenPoint | undefined,
  worldPoint: WorldPoint,
  camera: CameraState | undefined,
  headOffsetPx: number,
  fallbackPercent: { left: number; top: number },
): AnchorResolution {
  if (explicitPos) {
    return {
      style: {
        left: `${Math.round(explicitPos.x)}px`,
        top: `${Math.round(explicitPos.y)}px`,
      },
    };
  }

  if (camera) {
    const projected = worldToScreen(worldPoint, camera);
    return {
      style: {
        left: `${Math.round(projected.x)}px`,
        top: `${Math.round(projected.y - headOffsetPx * camera.zoom)}px`,
      },
    };
  }

  return {
    style: {
      left: `${fallbackPercent.left}vw`,
      top: `${fallbackPercent.top}vh`,
    },
  };
}

interface PlayerBubbleStackProps {
  speakerName: string;
  anchor: AnchorResolution;
  bubbles: SpeechBubble[];
  isPartner: boolean;
  /** Set while both speak: where the other one is. */
  other: AnchorResolution | null;
}

/** Your partner speaks in cream, you in espresso, so neither bubble needs a name on it. */
const TONES = {
  partner: 'border-[#2a1d18]/12 bg-[#fdf7ec] text-[var(--lp-espresso)]',
  me: 'border-[#fff6e8]/18 bg-[#2a1f1a] text-[var(--lp-glass-ink)]',
};

/** CSS leaves the spare width of a wrapped line in the box. This closes the bubble around its words. */
function hugWords(words: HTMLElement | null) {
  if (!words?.offsetWidth) return;
  const range = document.createRange();
  range.selectNodeContents(words);
  // The bubble may still be growing into place, which scales every measurement.
  const scale = words.getBoundingClientRect().width / words.offsetWidth;
  words.style.width = `${Math.ceil(range.getBoundingClientRect().width / scale)}px`;
}

function Tail() {
  return (
    <span
      aria-hidden="true"
      className="lp-bubble-tail absolute -bottom-[5px] h-[9px] w-[9px] rounded-br-[2px] border-b border-r border-inherit bg-inherit"
    />
  );
}

function PlayerBubbleStack({
  speakerName,
  anchor,
  bubbles,
  isPartner,
  other,
}: PlayerBubbleStackProps) {
  if (bubbles.length === 0) return null;

  const chatBubbles = bubbles.filter((item) => item.kind === 'chat' && item.text);
  const emoteBubbles = bubbles.filter((item) => item.kind === 'emote' && item.emote);
  const latestEmote = emoteBubbles[emoteBubbles.length - 1];
  const bubbleClass = `lp-bubble lp-arrive relative origin-bottom border shadow-[0_3px_14px_rgba(0,0,0,0.22)] ${
    isPartner ? TONES.partner : TONES.me
  }`;

  const { left } = anchor.style;
  const isLeft = other && (parseFloat(left) - parseFloat(other.style.left) || (isPartner ? 1 : -1)) < 0;

  return (
    <div
      // Its own width, or an avatar at the right edge would squeeze its words into a column.
      className="lp-bubbles absolute flex w-max -translate-y-full flex-col items-start gap-1 pb-2"
      data-side={other ? (isLeft ? 'left' : 'right') : undefined}
      style={{ ...anchor.style, '--x': left, '--other': other?.style.left } as CSSProperties}
    >
      {/* Oldest on top, newest closest to the avatar */}
      {chatBubbles.map((bubble, idx) => {
        const distanceFromNewest = chatBubbles.length - 1 - idx;
        return (
          <div
            key={bubble.id}
            className={`${bubbleClass} rounded-[14px] px-3 py-[7px]`}
            style={{ opacity: Math.max(0.55, 1 - distanceFromNewest * 0.16) }}
          >
            <p className="text-[13px] font-medium leading-[18px]">
              <span className="sr-only">{speakerName}: </span>
              <span ref={hugWords} className="block text-balance [overflow-wrap:anywhere]">
                {bubble.text}
              </span>
            </p>
            {distanceFromNewest === 0 && !latestEmote && <Tail />}
          </div>
        );
      })}

      {latestEmote?.emote && (
        <div key={latestEmote.id} className={`${bubbleClass} rounded-full p-[7px]`}>
          <span aria-hidden="true" className="block text-[20px] leading-none">
            {EMOTE_META[latestEmote.emote].emoji}
          </span>
          <span className="sr-only">
            {speakerName}: {EMOTE_META[latestEmote.emote].label}
          </span>
          <Tail />
        </div>
      )}
    </div>
  );
}

export function SpeechBubbleOverlay({
  camera,
  localScreenPos,
  partnerScreenPos,
  avatarHeadOffsetPx = DEFAULT_HEAD_OFFSET_PX,
}: SpeechBubbleOverlayProps) {
  const bubbles = useWorldStore((state) => state.bubbles);
  const localPlayer = useWorldStore((state) => state.localPlayer);
  const partner = useWorldStore((state) => state.partner);
  const partnerNickname = useWorldStore((state) => state.partnerNickname);
  const pruneExpiredBubbles = useWorldStore((state) => state.pruneExpiredBubbles);

  const hasBubbles = bubbles.length > 0;

  // Only run periodic pruning while at least one bubble is active (zero idle timers).
  useEffect(() => {
    if (!hasBubbles) return;

    const timer = window.setInterval(() => {
      pruneExpiredBubbles(Date.now());
    }, PRUNE_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [hasBubbles, pruneExpiredBubbles]);

  const { localBubbles, partnerBubbles } = useMemo(() => {
    const local: SpeechBubble[] = [];
    const remote: SpeechBubble[] = [];
    for (const bubble of bubbles) {
      if (bubble.playerId === localPlayer.id) {
        local.push(bubble);
      } else {
        remote.push(bubble);
      }
    }
    return { localBubbles: local, partnerBubbles: remote };
  }, [bubbles, localPlayer.id]);

  if (!hasBubbles) {
    return null;
  }

  const localAnchor = resolveAnchor(
    localScreenPos,
    { x: localPlayer.x, y: localPlayer.y, z: localPlayer.z },
    camera,
    avatarHeadOffsetPx,
    { left: 48, top: 44 },
  );

  const partnerAnchor = resolveAnchor(
    partnerScreenPos,
    { x: partner.x, y: partner.y, z: partner.z },
    camera,
    avatarHeadOffsetPx,
    { left: 56, top: 40 },
  );

  const bothSpeak = localBubbles.length > 0 && partnerBubbles.length > 0;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-0 z-10 overflow-hidden"
    >
      <PlayerBubbleStack
        speakerName={LOCAL_PLAYER_LABEL}
        anchor={localAnchor}
        bubbles={localBubbles}
        isPartner={false}
        other={bothSpeak ? partnerAnchor : null}
      />

      <PlayerBubbleStack
        speakerName={partnerNickname}
        anchor={partnerAnchor}
        bubbles={partnerBubbles}
        isPartner={true}
        other={bothSpeak ? localAnchor : null}
      />
    </div>
  );
}
