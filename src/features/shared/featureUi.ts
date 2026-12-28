import { create } from 'zustand';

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
