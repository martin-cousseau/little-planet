'use client';

import { useEffect, type ComponentType } from 'react';
import { useFeatureUi, type LifeTab } from '../shared/featureUi';
import { BookIcon, DumbbellIcon, MoonIcon, PlaneIcon, SunIcon, TargetIcon } from '../shared/icons';
import { DrawerBody, GlassDrawer, Notice, Tabs, type TabItem } from '../shared/ui';
import { CheckInPanel } from './CheckInPanel';
import { CyclePanel } from './CyclePanel';
import { GoalsPanel } from './GoalsPanel';
import { GymPanel } from './GymPanel';
import { JournalPanel } from './JournalPanel';
import { useLifeStore } from './lifeStore';
import { TripsPanel } from './TripsPanel';

const TABS: readonly (TabItem<LifeTab> & { title: string; Panel: ComponentType })[] = [
  { id: 'checkin', label: 'Check-in', title: 'Daily check-in', icon: SunIcon, Panel: CheckInPanel },
  { id: 'gym', label: 'Gym', title: 'Gym sessions', icon: DumbbellIcon, Panel: GymPanel },
  { id: 'goals', label: 'Goals', title: 'Project goals', icon: TargetIcon, Panel: GoalsPanel },
  { id: 'trips', label: 'Trips', title: 'Trips', icon: PlaneIcon, Panel: TripsPanel },
  { id: 'journal', label: 'Journal', title: 'Private journal', icon: BookIcon, Panel: JournalPanel },
  { id: 'cycle', label: 'Cycle', title: 'Cycle tracker', icon: MoonIcon, Panel: CyclePanel },
];

export function LifeModulesDrawer({ onClose }: { onClose: () => void }) {
  const tab = useFeatureUi((state) => state.lifeTab);
  const setTab = useFeatureUi((state) => state.setLifeTab);
  const notice = useLifeStore((state) => state.notice);
  const loading = useLifeStore((state) => state.status === 'loading');
  const { title, Panel } = TABS.find((item) => item.id === tab)!;

  useEffect(() => {
    void useLifeStore.getState().refresh();
  }, []);

  return (
    <GlassDrawer title={title} placement="side" onClose={onClose}>
      <Tabs label="Life modules" idPrefix="lp-life" items={TABS} value={tab} onChange={setTab} />
      <Notice text={notice} onDismiss={() => useLifeStore.getState().setNotice(null)} />
      <DrawerBody key={tab} labelledBy={`lp-life-${tab}`}>
        {loading
          ? <p role="status" className="py-6 text-center text-[13px] text-[var(--lp-glass-muted)]">Loading…</p>
          : <Panel />}
      </DrawerBody>
    </GlassDrawer>
  );
}
