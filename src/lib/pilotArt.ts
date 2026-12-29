import 'server-only';

import { existsSync } from 'node:fs';
import path from 'node:path';
import { MODULAR_SUNLIT_HUB_DEFAULT, type AtriumArt } from '@/engine/atriumWorld';

/**
 * Paths of the painted atrium, for files that exist in public/. The page is
 * prerendered, so this runs at build time and the browser never requests a
 * missing image. Without a clean plate the procedural atrium is drawn.
 */
export function findAtriumArt(): AtriumArt {
  const shells = path.join(process.cwd(), 'public', 'assets', 'shells');
  if (!existsSync(path.join(shells, 'atrium_clean_plate.png'))) return { modular: MODULAR_SUNLIT_HUB_DEFAULT };
  return {
    modular: MODULAR_SUNLIT_HUB_DEFAULT,
    cleanPlateUrl: '/assets/shells/atrium_clean_plate.png',
    topOverlayUrl: existsSync(path.join(shells, 'atrium_top_overlay.png'))
      ? '/assets/shells/atrium_top_overlay.png'
      : undefined,
  };
}
