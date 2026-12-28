/**
 * Space-scoped Supabase Realtime bridge for Goals & Daily Tasks v2 (`space:${spaceId}:tasks`).
 *
 * Reuses the single authenticated `SupabaseClient` owned by `CoupleRealtimeManager`:
 * - `postgres_changes` (`event: '*'`, `public.daily_tasks`, `filter: 'space_id=eq.${spaceId}'`)
 * - `postgres_changes` (`event: '*'`, `public.project_goals`, `filter: 'space_id=eq.${spaceId}'`)
 *
 * `REPLICA IDENTITY FULL` on both tables ensures filtered DELETE payloads carry `old.id`
 * and `old.space_id`.
 */

import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
import {
  normalizeDailyTaskRow,
  normalizeProjectGoalRow,
  type DailyTask,
  type ProjectGoal,
} from '@/lib/supabase/client';

export function buildTasksChannelName(spaceId: string): string {
  return `space:${spaceId}:tasks`;
}

export type TasksRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;
export type TasksRealtimeEventType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface TasksRealtimeOptions {
  client: TasksRealtimeClient;
  spaceId: string;
  userId: string;
  onTaskEvent?: (
    eventType: TasksRealtimeEventType,
    row: DailyTask | Pick<DailyTask, 'id'>,
  ) => void;
  onGoalEvent?: (
    eventType: TasksRealtimeEventType,
    row: ProjectGoal | Pick<ProjectGoal, 'id'>,
  ) => void;
  onSubscribed?: () => void;
  onStatusChange?: (status: string) => void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class TasksRealtimeChannel {
  private readonly client: TasksRealtimeClient;
  private readonly spaceId: string;
  private readonly options: TasksRealtimeOptions;
  private channel: RealtimeChannel | null = null;
  private subscribed = false;

  constructor(options: TasksRealtimeOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.options = options;
  }

  getChannelName(): string {
    return buildTasksChannelName(this.spaceId);
  }

  isSubscribed(): boolean {
    return this.subscribed;
  }

  connect(): void {
    this.disconnect();

    const channel = this.client.channel(this.getChannelName(), {
      config: {
        broadcast: { self: false },
      },
    });

    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'daily_tasks',
        filter: `space_id=eq.${this.spaceId}`,
      },
      (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        this.handleTaskChange(payload);
      },
    );

    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'project_goals',
        filter: `space_id=eq.${this.spaceId}`,
      },
      (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        this.handleGoalChange(payload);
      },
    );

    this.channel = channel;

    channel.subscribe((status) => {
      const isNowSubscribed = status === 'SUBSCRIBED';
      this.subscribed = isNowSubscribed;
      this.options.onStatusChange?.(status);
      if (isNowSubscribed) {
        this.options.onSubscribed?.();
      }
    });
  }

  private handleTaskChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ): void {
    if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
      if (!isObject(payload.new) || typeof payload.new.id !== 'string') return;
      if (typeof payload.new.space_id === 'string' && payload.new.space_id !== this.spaceId) return;
      this.options.onTaskEvent?.(payload.eventType, normalizeDailyTaskRow(payload.new));
      return;
    }

    if (payload.eventType === 'DELETE') {
      if (!isObject(payload.old) || typeof payload.old.id !== 'string') return;
      if (typeof payload.old.space_id === 'string' && payload.old.space_id !== this.spaceId) return;
      this.options.onTaskEvent?.('DELETE', { id: payload.old.id });
    }
  }

  private handleGoalChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ): void {
    if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
      if (!isObject(payload.new) || typeof payload.new.id !== 'string') return;
      if (typeof payload.new.space_id === 'string' && payload.new.space_id !== this.spaceId) return;
      this.options.onGoalEvent?.(payload.eventType, normalizeProjectGoalRow(payload.new));
      return;
    }

    if (payload.eventType === 'DELETE') {
      if (!isObject(payload.old) || typeof payload.old.id !== 'string') return;
      if (typeof payload.old.space_id === 'string' && payload.old.space_id !== this.spaceId) return;
      this.options.onGoalEvent?.('DELETE', { id: payload.old.id });
    }
  }

  disconnect(): void {
    this.subscribed = false;
    if (this.channel) {
      void this.client.removeChannel(this.channel);
      this.channel = null;
    }
  }
}
