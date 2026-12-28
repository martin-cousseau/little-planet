import { memo } from 'react';
import type { PetSpecies } from '@/lib/supabase/client';
import { PET_CANVAS, petSprite, type PetPose } from './species';

interface PetSpriteProps {
  species: PetSpecies;
  variant: string;
  /** 'walk' draws both strides, and the style sheet alternates between them. */
  pose?: Exclude<PetPose, 'walk-a' | 'walk-b'> | 'walk';
  facing?: 'left' | 'right';
  className?: string;
}

function Pixels({ species, variant, pose }: { species: PetSpecies; variant: string; pose: PetPose }) {
  return petSprite(species, variant, pose).map(({ fill, d }) => <path key={fill} fill={fill} d={d} />);
}

export const PetSprite = memo(function PetSprite({
  species, variant, pose = 'idle', facing = 'right', className,
}: PetSpriteProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${PET_CANVAS.width} ${PET_CANVAS.height}`}
      shapeRendering="crispEdges"
      className={className}
      style={facing === 'left' ? { transform: 'scaleX(-1)' } : undefined}
    >
      {pose === 'walk' ? (
        <>
          <g className="lp-pet-step-a"><Pixels species={species} variant={variant} pose="walk-a" /></g>
          <g className="lp-pet-step-b"><Pixels species={species} variant={variant} pose="walk-b" /></g>
        </>
      ) : (
        <Pixels species={species} variant={variant} pose={pose} />
      )}
    </svg>
  );
});
