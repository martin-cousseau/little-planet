'use client';

import type { CSSProperties } from 'react';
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
 * over the 4x4 512x512 NB3 pet sheet (128x128 square cells).
 */
export function Nb3PetPreview({
  species,
  variant = 'classic',
  pose = 'idle',
  ariaLabel,
  className = 'h-14 w-14',
}: Nb3PetPreviewProps) {
  const sheetUrl = resolvePetSheetUrl(species, variant) ?? `/assets/pets/${species}_nb3_4x4.png`;
  const col = pose === 'rest' ? PET_NB3_SHEET_COLS - 1 : 0;
  const posX = PET_NB3_SHEET_COLS > 1 ? `${(col / (PET_NB3_SHEET_COLS - 1)) * 100}%` : '0%';

  const style: CSSProperties = {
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
      data-nb3-pose={pose}
      className={`block select-none ${className}`}
      style={style}
    />
  );
}
