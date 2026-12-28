'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import {
  getNb3PetPreviewDataUrl,
  peekNb3PetPreviewDataUrl,
} from '@/engine/nb3PetRecolor';
import { resolvePetCoat } from '@/engine/petPalettes';
import {
  PET_NB3_SHEET_COLS,
  PET_NB3_SHEET_ROWS,
  resolvePetSheetUrl,
} from '@/engine/petSprites';
import type { PetSpecies } from '@/lib/supabase/client';

export interface Nb3PetPreviewProps {
  species: PetSpecies;
  variant?: string;
  /** `idle` renders Row 0 Col 0 (SE idle); `rest` renders Row 0 Col 3 (SE curled rest/sleep). */
  pose?: 'idle' | 'rest';
  ariaLabel?: string;
  className?: string;
}

/**
 * Crisp Gemini Nano Banana 3 pet sprite preview using smooth CSS sprite cropping
 * over the 4x4 512x512 NB3 pet sheet (128x128 square cells) for base-art coats,
 * and a cached Canvas2D luminance-recolored 128x128 cell PNG data URL for
 * recolored species coats.
 */
export function Nb3PetPreview({
  species,
  variant,
  pose = 'idle',
  ariaLabel,
  className = 'h-14 w-14',
}: Nb3PetPreviewProps) {
  const coat = resolvePetCoat(species, variant);
  const sheetUrl = resolvePetSheetUrl(species, coat.id) ?? `/assets/pets/${species}_nb3_4x4.png`;
  const previewKey = `${species}|${coat.id}|${pose}`;
  const cachedUrl = coat.isBaseArt ? null : peekNb3PetPreviewDataUrl(species, coat.id, pose);

  const [resolved, setResolved] = useState<{ key: string; url: string } | null>(null);

  useEffect(() => {
    if (coat.isBaseArt || cachedUrl) return;
    let active = true;
    void getNb3PetPreviewDataUrl(species, coat.id, pose).then((url) => {
      if (active && url) {
        setResolved({ key: previewKey, url });
      }
    });
    return () => {
      active = false;
    };
  }, [cachedUrl, coat.id, coat.isBaseArt, pose, previewKey, species]);

  const activeDataUrl = coat.isBaseArt
    ? null
    : cachedUrl ?? (resolved?.key === previewKey ? resolved.url : null);

  const col = pose === 'rest' ? PET_NB3_SHEET_COLS - 1 : 0;
  const posX = PET_NB3_SHEET_COLS > 1 ? `${(col / (PET_NB3_SHEET_COLS - 1)) * 100}%` : '0%';

  const style: CSSProperties = activeDataUrl
    ? {
        backgroundImage: `url("${activeDataUrl}")`,
        backgroundSize: '100% 100%',
        backgroundPosition: '0% 0%',
        backgroundRepeat: 'no-repeat',
      }
    : {
        backgroundImage: `url("${sheetUrl}")`,
        backgroundSize: `${PET_NB3_SHEET_COLS * 100}% ${PET_NB3_SHEET_ROWS * 100}%`,
        backgroundPosition: `${posX} 0%`,
        backgroundRepeat: 'no-repeat',
      };

  return (
    <span
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      data-nb3-pet={species}
      data-nb3-variant={coat.id}
      data-nb3-pose={pose}
      className={`block select-none ${className}`}
      style={style}
    />
  );
}
