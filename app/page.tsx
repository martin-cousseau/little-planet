import { LittlePlanetWorld } from '@/components/LittlePlanetWorld';
import { findAtriumArt } from '@/lib/pilotArt';

export default function HomePage() {
  return <LittlePlanetWorld art={findAtriumArt()} />;
}
