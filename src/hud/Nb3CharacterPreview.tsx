'use client';

import type { CSSProperties } from 'react';
import {
  NB3_FEMALE_SHEET_URL,
  NB3_MALE_SHEET_URL,
  NB3_SHEET_COLS,
  NB3_SHEET_ROWS,
} from '@/engine/paperDoll';

export type Nb3Presentation = 'male' | 'female';

export interface Nb3CharacterPreviewProps {
  presentation: Nb3Presentation;
  /**
   * - `full`: entire front-facing idle cell (Row 0, Col 0; 96x144 aspect ratio 2:3)
   * - `avatar`: head-and-shoulders square portrait crop of Row 0, Col 0 for circular thumbnails
   */
  variant?: 'full' | 'avatar';
  /** Accessible label. When provided, renders `role="img"`; otherwise decorative (`aria-hidden`). */
  ariaLabel?: string;
  className?: string;
}

export function nb3CharacterSheetUrl(presentation: Nb3Presentation): string {
  return presentation === 'female' ? NB3_FEMALE_SHEET_URL : NB3_MALE_SHEET_URL;
}

/**
 * Crisp Gemini Nano Banana 3 character sprite preview (Row 0, Col 0 front idle frame)
 * rendered via smooth-scaled CSS sprite crop matching the in-world NB3 avatars.
 */
export function Nb3CharacterPreview({
  presentation,
  variant = 'full',
  ariaLabel,
  className = '',
}: Nb3CharacterPreviewProps) {
  const sheetUrl = nb3CharacterSheetUrl(presentation);

  // Full 288x576 sheet = 3 cols x 4 rows of 96x144 cells.
  // - full: show entire cell (0, 0) -> background-size 300% 400%, position 0% 0%.
  // - avatar: 60x60 square head+shoulders crop at x=[14..74], y=[6..66] inside cell (0, 0):
  //     bgW = 288/60 = 480%, bgH = 576/60 = 960%
  //     posX = (14/60) / (4.8 - 1) = 6.1404%, posY = (6/60) / (9.6 - 1) = 1.1628%.
  const style: CSSProperties =
    variant === 'avatar'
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
      className={`block select-none ${className}`}
      style={style}
    />
  );
}
