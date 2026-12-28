'use client';

import { useEffect, useMemo, type ComponentType } from 'react';
import { resolveNb3Presentation } from '@/engine/paperDoll';
import { useWorldStore } from '@/store/worldStore';
import { usePlanetRewardsStore } from '../rewards/checkinRewards';
import { PlanetBalanceBadge } from '../rewards/PlanetBalanceBadge';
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
  const localOutfit = useWorldStore((state) => state.localPlayer.outfit);
  const hideCycle = resolveNb3Presentation(localOutfit) === 'male';
  const visibleTabs = useMemo(
    () => (hideCycle ? TABS.filter((item) => item.id !== 'cycle') : TABS),
    [hideCycle],
  );
  const activeTab: LifeTab = hideCycle && tab === 'cycle' ? 'checkin' : tab;
  const notice = useLifeStore((state) => state.notice);
  const loading = useLifeStore((state) => state.status === 'loading');
  const planetBalance = usePlanetRewardsStore((state) => state.balance);
  const { title, Panel } = visibleTabs.find((item) => item.id === activeTab) ?? visibleTabs[0]!;

  useEffect(() => {
    void useLifeStore.getState().refresh();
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
      onClose={onClose}
      actions={<PlanetBalanceBadge balance={planetBalance} compact />}
    >
      <Tabs label="Life modules" idPrefix="lp-life" items={visibleTabs} value={activeTab} onChange={setTab} />
      <Notice text={notice} onDismiss={() => useLifeStore.getState().setNotice(null)} />
      <DrawerBody key={activeTab} labelledBy={`lp-life-${activeTab}`}>
        {loading
          ? <p role="status" className="py-6 text-center text-[13px] text-[var(--lp-glass-muted)]">Loading…</p>
          : <Panel />}
      </DrawerBody>
    </GlassDrawer>
  );
}
