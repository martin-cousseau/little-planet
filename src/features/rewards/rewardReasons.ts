export type RewardReason =
  | 'daily_checkin'
  | 'goal_created'
  | 'map_pin_created'
  | 'task_completed'
  | 'daily_tasks_clear'
  | 'goal_completed';

export interface RewardReasonMeta {
  readonly reason: RewardReason;
  readonly label: string;
  readonly defaultDelta: number;
  /** True for milestone rewards shown in `RewardToast`; false for micro-float task ticks. */
  readonly showBannerToast: boolean;
}

export const REWARD_REASONS: Readonly<Record<RewardReason, RewardReasonMeta>> = {
  daily_checkin: {
    reason: 'daily_checkin',
    label: 'Daily check-in',
    defaultDelta: 25,
    showBannerToast: true,
  },
  goal_created: {
    reason: 'goal_created',
    label: 'Goal created',
    defaultDelta: 5,
    showBannerToast: true,
  },
  map_pin_created: {
    reason: 'map_pin_created',
    label: 'Note pinned',
    defaultDelta: 1,
    showBannerToast: true,
  },
  task_completed: {
    reason: 'task_completed',
    label: 'Task completed',
    defaultDelta: 3,
    showBannerToast: false,
  },
  daily_tasks_clear: {
    reason: 'daily_tasks_clear',
    label: "Today's tasks all clear!",
    defaultDelta: 10,
    showBannerToast: true,
  },
  goal_completed: {
    reason: 'goal_completed',
    label: 'Goal achieved!',
    defaultDelta: 20,
    showBannerToast: true,
  },
};

export function getRewardReasonLabel(reason: string): string {
  if (reason in REWARD_REASONS) {
    return REWARD_REASONS[reason as RewardReason].label;
  }
  return 'Sunlit Coins earned';
}

export interface TaskToggleRewardToastInfo {
  amount: number;
  message: string;
}

/**
 * Formats a `RewardToast` payload for task/goal/all-clear coin payouts.
 * Per Section 3.1, standalone `task_completed` (+3) uses inline micro-floats instead of
 * a full banner toast, while `daily_tasks_clear` (+10) and `goal_completed` (+20) trigger
 * celebratory banner toasts (unless `includeTaskOnly` is explicitly requested).
 */
export function buildTaskToggleRewardToast(
  rewards: {
    taskCoins: number;
    goalCoins: number;
    allClearCoins: number;
  },
  options: { includeTaskOnly?: boolean } = {},
): TaskToggleRewardToastInfo | null {
  const { taskCoins, goalCoins, allClearCoins } = rewards;

  if (goalCoins > 0 && allClearCoins > 0) {
    const amount = goalCoins + allClearCoins;
    return {
      amount,
      message: `+${amount} Sunlit Coins — ${REWARD_REASONS.goal_completed.label} & ${REWARD_REASONS.daily_tasks_clear.label}`,
    };
  }

  if (goalCoins > 0) {
    return {
      amount: goalCoins,
      message: `+${goalCoins} Sunlit Coins — ${REWARD_REASONS.goal_completed.label}`,
    };
  }

  if (allClearCoins > 0) {
    return {
      amount: allClearCoins,
      message: `+${allClearCoins} Sunlit Coins — ${REWARD_REASONS.daily_tasks_clear.label}`,
    };
  }

  if (options.includeTaskOnly && taskCoins > 0) {
    return {
      amount: taskCoins,
      message: `+${taskCoins} Sunlit Coins — ${REWARD_REASONS.task_completed.label}`,
    };
  }

  return null;
}
