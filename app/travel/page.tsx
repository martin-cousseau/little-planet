import type { Metadata } from 'next';
import { TravelPlanetScreen } from '@/features/travel';

export const metadata: Metadata = {
  title: 'Travel Planet · Little Planet',
  robots: {
    index: false,
    follow: false,
  },
};

export default function TravelPage() {
  return <TravelPlanetScreen />;
}
