'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import {
  getNb3PreviewDataUrl,
  nb3OutfitCacheKey,
  peekNb3FallbackPreviewDataUrl,
  peekNb3PreviewDataUrl,
  resolveNb3BaseSheetUrl,
} from '@/engine/nb3OutfitRecolor';
import {
  NB3_SHEET_COLS,
  NB3_SHEET_ROWS,
} from '@/engine/paperDoll';
import type { OutfitConfig } from '@/lib/realtime/interpolation';

export type Nb3Presentation = 'male' | 'female';

export interface Nb3CharacterPreviewProps {
  presentation: Nb3Presentation;
  /** Optional outfit to luminance-recolor the crisp NB3 sprite and overlay accessories. */
  outfit?: OutfitConfig;
  /**
   * - `full`: entire front-facing idle cell (Row 0, Col 0; 96x144 aspect ratio 2:3)
   * - `avatar`: head-and-shoulders square portrait crop of Row 0, Col 0 for circular thumbnails
   */
  variant?: 'full' | 'avatar';
  /** Accessible label. When provided, renders `role="img"`; otherwise decorative (`aria-hidden`). */
  ariaLabel?: string;
  className?: string;
}

export function nb3CharacterSheetUrl(
  presentation: Nb3Presentation,
  hairStyle?: string | null,
): string {
  return resolveNb3BaseSheetUrl(presentation, hairStyle);
}

/**
 * Crisp Gemini Nano Banana 3 character sprite preview (Row 0, Col 0 front idle frame)
 * rendered via smooth-scaled CSS sprite crop matching the in-world NB3 avatars.
 */
export function Nb3CharacterPreview({
  presentation,
  outfit,
  variant = 'full',
  ariaLabel,
  className = '',
}: Nb3CharacterPreviewProps) {
  const sheetUrl = nb3CharacterSheetUrl(presentation, outfit?.hairStyle);
  const outfitKey = outfit ? nb3OutfitCacheKey(outfit, presentation) : undefined;
  const cachedUrl = outfit ? peekNb3PreviewDataUrl(outfit, presentation) : null;

  const [resolved, setResolved] = useState<{ key: string; url: string } | null>(null);

  useEffect(() => {
    if (!outfit || !outfitKey || cachedUrl) return;
    let active = true;
    void getNb3PreviewDataUrl(outfit, presentation, undefined, {
      onPartial: (partialUrl) => {
        if (active) {
          setResolved((prev) =>
            prev?.key === outfitKey ? prev : { key: outfitKey, url: partialUrl },
          );
        }
      },
    }).then((url) => {
      if (active && url) {
        setResolved({ key: outfitKey, url });
      }
    });
    return () => {
      active = false;
    };
  }, [cachedUrl, outfit, outfitKey, presentation]);

  const fallbackDataUrl =
    outfit && outfitKey && !cachedUrl && resolved?.key !== outfitKey
      ? peekNb3FallbackPreviewDataUrl(outfit, presentation)
      : null;

  const activeDataUrl =
    outfitKey && cachedUrl
      ? cachedUrl
      : outfitKey && resolved?.key === outfitKey
        ? resolved.url
        : fallbackDataUrl;

  // When a recolored 96x144 cell (0, 0) data URL is available:
  // - full: 100% 100% at 0% 0%
  // - avatar: exact 60x60 head+shoulders crop x=[14..74], y=[6..66] inside 96x144:
  //     bgW = 96/60 = 160%, bgH = 144/60 = 240%
  //     posX = 14 / (96 - 60) = 38.89%, posY = 6 / (144 - 60) = 7.14%.
  // Otherwise (SSR / before first decode / no outfit prop), use the raw 288x576 sheet crop:
  // - full: 300% 400% at 0% 0%
  // - avatar: 480% 960% at 6.14% 1.16%.
  const style: CSSProperties = activeDataUrl
    ? variant === 'avatar'
      ? {
          backgroundImage: `url("${activeDataUrl}")`,
          backgroundSize: '160% 240%',
          backgroundPosition: '38.89% 7.14%',
          backgroundRepeat: 'no-repeat',
        }
      : {
          backgroundImage: `url("${activeDataUrl}")`,
          backgroundSize: '100% 100%',
          backgroundPosition: '0% 0%',
          backgroundRepeat: 'no-repeat',
        }
    : variant === 'avatar'
      ? {
          backgroundImage: `url("${sheetUrl}")`,
          backgroundSize: '480% 960%',
          backgroundPosition: '6.14% 1.16%',
          backgroundRepeat: 'no-repeat',
        }
      : {
          backgroundImage: `url("${sheetUrl}")`,
          backgroundSize: `${NB3_SHEET_COLS * 100}% ${NB3_SHEET_ROWS * 100}%`,
          backgroundPosition: '0% 0%',
          backgroundRepeat: 'no-repeat',
        };

  return (
    <span
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      data-nb3-character={presentation}
      data-nb3-variant={variant}
      data-outfit-key={outfitKey}
      className={`block select-none ${className}`}
      style={style}
    />
  );
}
