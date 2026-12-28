import type { Metadata } from 'next';
import { GymTrackerScreen } from '@/features/gym';

export const metadata: Metadata = {
  title: 'Gym · Little Planet',
};

/** The back button in the header leads to '/'. */
export default function GymPage() {
  return <GymTrackerScreen />;
}
