'use client';

import { useEffect, useMemo, useState, type ComponentType, type RefObject } from 'react';
import { resolveNb3Presentation } from '@/engine/paperDoll';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { AnalyticsDashboard } from '../analytics/AnalyticsDashboard';
import { AnalyticsIcon } from '../analytics/AnalyticsPrimitives';
import { useFeatureUi, type LifeTab } from '../shared/featureUi';
import { BookIcon, HeartIcon, MoonIcon, PlaneIcon, SunIcon, TargetIcon } from '../shared/icons';
import { DrawerBody, GlassDrawer, Notice, Tabs, type TabItem } from '../shared/ui';
import { CheckInPanel } from './CheckInPanel';
import { CyclePanel } from './CyclePanel';
import { GoalsPanel } from './GoalsPanel';
import { HealthPanel } from './HealthPanel';
import { JournalPanel } from './JournalPanel';
import { useLifeStore } from './lifeStore';
import { TripsPanel } from './TripsPanel';

const TABS: readonly (TabItem<LifeTab> & { title: string; Panel: ComponentType })[] = [
  { id: 'checkin', label: 'Check-in', title: 'Daily check-in', icon: SunIcon, Panel: CheckInPanel },
  { id: 'health', label: 'Health', title: 'Health', icon: HeartIcon, Panel: HealthPanel },
  { id: 'goals', label: 'Goals & Tasks', title: 'Goals & Tasks', icon: TargetIcon, Panel: GoalsPanel },
  { id: 'trips', label: 'Trips', title: 'Trips', icon: PlaneIcon, Panel: TripsPanel },
  { id: 'journal', label: 'Journal', title: 'Journal', icon: BookIcon, Panel: JournalPanel },
  { id: 'cycle', label: 'Cycle', title: 'Cycle tracker', icon: MoonIcon, Panel: CyclePanel },
];

export interface LifeModulesDrawerProps {
  onClose: () => void;
  /** Fallback focus target when the original opener is unavailable on close. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

export function LifeModulesDrawer({ onClose, fallbackFocusRef }: LifeModulesDrawerProps) {
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const tab = useFeatureUi((state) => state.lifeTab);
  const setTab = useFeatureUi((state) => state.setLifeTab);
  const localOutfit = useWorldStore((state) => state.localPlayer.outfit);
  const hideCycle = resolveNb3Presentation(localOutfit) === 'male';
  const visibleTabs = useMemo(
    () => (hideCycle ? TABS.filter((item) => item.id !== 'cycle') : TABS),
    [hideCycle],
  );
  const activeTab: LifeTab = hideCycle && tab === 'cycle' ? 'checkin' : tab;
  const lifeNotice = useLifeStore((state) => state.notice);
  const lifeLoading = useLifeStore((state) => state.status === 'loading');
  const tasksNotice = useTasksStore((state) => state.notice);
  const tasksLoading = useTasksStore((state) => state.status === 'loading');
  const isGoalsTab = activeTab === 'goals';
  const notice = isGoalsTab ? (tasksNotice ?? lifeNotice) : lifeNotice;
  const loading = isGoalsTab ? tasksLoading : lifeLoading;
  const { title, Panel } = visibleTabs.find((item) => item.id === activeTab) ?? visibleTabs[0]!;

  useEffect(() => {
    void useLifeStore.getState().refresh();
    void useTasksStore.getState().refresh();
  }, []);

  useEffect(() => {
    if (hideCycle && tab === 'cycle') {
      setTab('checkin');
    }
  }, [hideCycle, setTab, tab]);

  return (
    <GlassDrawer
      title={title}
      placement="side"
      width={isGoalsTab ? 'wide' : 'default'}
      onClose={onClose}
      fallbackFocusRef={fallbackFocusRef}
      onEscape={() => {
        if (!analyticsOpen) return false;
        setAnalyticsOpen(false);
        return true;
      }}
      actions={
        <button
          type="button"
          aria-label="Open analytics"
          aria-haspopup="dialog"
          onClick={() => setAnalyticsOpen(true)}
          className="lp-glass-pill inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-semibold"
        >
          <AnalyticsIcon />
          Analytics
        </button>
      }
    >
      <Tabs label="Life modules" idPrefix="lp-life" items={visibleTabs} value={activeTab} onChange={setTab} />
      <Notice
        text={notice}
        onDismiss={() => {
          useLifeStore.getState().setNotice(null);
          useTasksStore.getState().setNotice(null);
        }}
      />
      <DrawerBody key={activeTab} labelledBy={`lp-life-${activeTab}`}>
        {loading && activeTab !== 'health'
          ? <p role="status" className="py-6 text-center text-[13px] text-[var(--lp-glass-muted)]">Loading…</p>
          : activeTab === 'checkin'
            ? <CheckInPanel onSaved={onClose} />
            : <Panel />}
      </DrawerBody>
      {analyticsOpen && (
        <AnalyticsDashboard onClose={() => setAnalyticsOpen(false)} />
      )}
    </GlassDrawer>
  );
}
