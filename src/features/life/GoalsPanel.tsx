'use client';

import { splitGoals } from '@/features/tasks/dashboardHelpers';
import { GoalsTasksDashboard } from '@/features/tasks/GoalsTasksDashboard';

export { splitGoals };

export function GoalsPanel() {
  return <GoalsTasksDashboard />;
}
