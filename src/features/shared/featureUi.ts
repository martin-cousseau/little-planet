import { create } from 'zustand';
import { useWorldStore } from '@/store/worldStore';

export type FeaturePanel = 'none' | 'build' | 'pets' | 'life';
export type LifeTab = 'checkin' | 'health' | 'goals' | 'trips' | 'journal' | 'cycle';

interface FeatureUiState {
  /** One drawer at a time. */
  panel: FeaturePanel;
  lifeTab: LifeTab;
  open: (panel: Exclude<FeaturePanel, 'none'>, lifeTab?: LifeTab) => void;
  close: () => void;
  setLifeTab: (tab: LifeTab) => void;
}

export const useFeatureUi = create<FeatureUiState>()((set) => ({
  panel: 'none',
  lifeTab: 'checkin',
  open: (panel, lifeTab) => set((state) => ({ panel, lifeTab: lifeTab ?? state.lifeTab })),
  close: () => set({ panel: 'none' }),
  setLifeTab: (lifeTab) => set({ lifeTab }),
}));

/** Opens the existing Life Hub drawer directly on the Daily check-in tab, preserving unsaved drafts. */
export function openDailyCheckIn(): void {
  useWorldStore.getState().setActiveSheet('none');
  useFeatureUi.getState().open('life', 'checkin');
}
