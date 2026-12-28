'use client';

import { useEffect, useMemo } from 'react';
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
      left: `${fallbackPercent.left}%`,
      top: `${fallbackPercent.top}%`,
    },
  };
}

interface PlayerBubbleStackProps {
  speakerName: string;
  anchor: AnchorResolution;
  bubbles: SpeechBubble[];
  isPartner: boolean;
}

function PlayerBubbleStack({
  speakerName,
  anchor,
  bubbles,
  isPartner,
}: PlayerBubbleStackProps) {
  if (bubbles.length === 0) return null;

  const chatBubbles = bubbles.filter((item) => item.kind === 'chat' && item.text);
  const emoteBubbles = bubbles.filter((item) => item.kind === 'emote' && item.emote);
  const latestEmote = emoteBubbles[emoteBubbles.length - 1];

  return (
    <div
      className="pointer-events-none absolute -translate-x-1/2 -translate-y-full"
      style={anchor.style}
    >
      <div className="flex flex-col items-center gap-1.5">
        {/* Stacked Habbo-style crisp ivory chat pills (oldest higher, newest closest to avatar) */}
        {chatBubbles.map((bubble, idx) => {
          const distanceFromNewest = chatBubbles.length - 1 - idx;
          const opacity = Math.max(0.55, 1 - distanceFromNewest * 0.16);
          const scale = Math.max(0.92, 1 - distanceFromNewest * 0.03);
          const isNewest = distanceFromNewest === 0;

          return (
            <div
              key={bubble.id}
              className="relative max-w-[230px] rounded-2xl border border-[#2B1D20]/20 bg-[#FAF6EF]/96 px-3 py-1.5 text-center shadow-lg transition-all duration-200"
              style={{
                opacity,
                transform: `scale(${scale})`,
                transformOrigin: 'bottom center',
              }}
            >
              <p className="break-words text-xs font-medium leading-snug text-[#231A17]">
                <span className="mr-1 font-semibold text-[#6F5849]">
                  {speakerName}:
                </span>
                <span>{bubble.text}</span>
              </p>

              {/* Speech tail on the bottom-most bubble */}
              {isNewest && !latestEmote && (
                <span
                  aria-hidden="true"
                  className="absolute -bottom-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 border-b border-r border-[#2B1D20]/20 bg-[#FAF6EF]"
                />
              )}
            </div>
          );
        })}

        {/* Compact animated floating emote badge */}
        {latestEmote?.emote && (
          <div
            key={latestEmote.id}
            className="inline-flex animate-bounce items-center gap-1 rounded-full border border-[#2B1D20]/20 bg-[#FAF6EF]/96 px-2.5 py-1 text-xs font-semibold text-[#231A17] shadow-lg"
            style={{
              animationDuration: '1.6s',
              borderColor: isPartner
                ? 'rgba(91, 158, 141, 0.55)'
                : 'rgba(216, 155, 98, 0.55)',
            }}
          >
            <span aria-hidden="true" className="text-sm leading-none">
              {EMOTE_META[latestEmote.emote].emoji}
            </span>
            <span className="text-[11px] font-medium tracking-tight">
              {EMOTE_META[latestEmote.emote].label}
            </span>
          </div>
        )}
      </div>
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
      />

      <PlayerBubbleStack
        speakerName={partnerNickname}
        anchor={partnerAnchor}
        bubbles={partnerBubbles}
        isPartner={true}
      />
    </div>
  );
}
