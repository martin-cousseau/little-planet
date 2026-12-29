import { describe, expect, it, vi } from 'vitest';
import { LayoutRealtimeChannel, parseLayoutRevision, type LayoutRealtimeClient } from '../layoutRealtime';

type Handler = (payload: { new: unknown }) => void;

interface FakeChannel {
  name: string;
  config: unknown;
  filters: Record<string, string>[];
  emit: Handler;
  status: (status: string) => void;
}

function fakeClient() {
  const channels: FakeChannel[] = [];
  const removeChannel = vi.fn(async () => 'ok' as const);
  const client = {
    removeChannel,
    channel(name: string, config: unknown) {
      const handlers: Handler[] = [];
      const entry: FakeChannel = {
        name, config, filters: [], emit: (payload) => handlers[0]!(payload), status: () => {},
      };
      channels.push(entry);
      const channel = {
        on(_type: string, filter: Record<string, string>, handler: Handler) {
          entry.filters.push(filter);
          handlers.push(handler);
          return channel;
        },
        subscribe(callback: (status: string) => void) {
          entry.status = callback;
          return channel;
        },
      };
      return channel;
    },
  } as unknown as LayoutRealtimeClient;
  return { client, channels, removeChannel };
}

function connect() {
  const fake = fakeClient();
  const onRevision = vi.fn();
  const onSubscribed = vi.fn();
  const channel = new LayoutRealtimeChannel({
    client: fake.client, spaceId: 'space', worldId: 'world', onRevision, onSubscribed,
  });
  channel.connect();
  return { ...fake, channel, onRevision, onSubscribed };
}

describe('the layout channel', () => {
  it('listens to the header of one world, and to nothing that is broadcast', () => {
    const { channels } = connect();
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      name: 'space:space:layout', config: { config: { postgres_changes_options: { wait: true } } },
    });
    // A delete only happens along with the whole world.
    expect(channels[0]!.filters).toEqual(['INSERT', 'UPDATE'].map((event) =>
      ({ event, schema: 'public', table: 'world_layouts', filter: 'world_id=eq.world' })));
  });

  it('passes on revisions, and looks again after every reconnect', () => {
    const { channels, onRevision, onSubscribed } = connect();
    const [live] = channels;
    live!.status('SUBSCRIBED');
    live!.emit({ new: { world_id: 'world', revision: 7 } });
    live!.emit({ new: { world_id: 'elsewhere', revision: 8 } });
    live!.status('CHANNEL_ERROR');
    live!.status('SUBSCRIBED');
    expect(onRevision.mock.calls).toEqual([[7]]);
    expect(onSubscribed).toHaveBeenCalledTimes(2);
  });

  it('is silent once it has been left', () => {
    const { channel, channels, removeChannel, onRevision, onSubscribed } = connect();
    channel.disconnect();
    channel.disconnect();
    expect(removeChannel).toHaveBeenCalledTimes(1);
    channels[0]!.emit({ new: { world_id: 'world', revision: 7 } });
    channels[0]!.status('SUBSCRIBED');
    expect(onRevision).not.toHaveBeenCalled();
    expect(onSubscribed).not.toHaveBeenCalled();
  });

  it('reads a revision as a number or as text, and nothing else', () => {
    const revision = (value: unknown) => parseLayoutRevision({ world_id: 'w', revision: value }, 'w');
    expect([3, '12', 0].map(revision)).toEqual([3, 12, 0]);
    expect([null, undefined, -1, 1.5, '1e3', '', 'x', {}, '99999999999999999999'].map(revision)).toEqual(Array(9).fill(null));
    expect(parseLayoutRevision(null, 'w')).toBeNull();
  });
});
