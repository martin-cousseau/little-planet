// @vitest-environment happy-dom
import { act, createElement, Fragment, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screenToWorld } from '@/engine/isoMath';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { objectKey } from '@/engine/layout/ops';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import type { WorldView } from '@/features/shared/worldView';
import { isArrangeable, storedThings } from '../arrange';
import { BuildModeDrawer } from '../BuildModeDrawer';
import { BuildModeOverlay } from '../BuildModeOverlay';
import { useBuildStore } from '../buildStore';
import { consequencesOf } from '../DeleteForeverDialog';
import { planLayoutOps } from '../layoutCommit';
import { FakeDatabase, LIVE_SCOPE, placed, testId, WORLD } from './fakeDatabase';

const DESK = objectKey('study_desk');
const SOFA = objectKey('sofa');
const store = useBuildStore.getState;
const camera = { originX: 200, originY: -500, zoom: 1 };
const view: { current: WorldView } = {
  current: {
    screenToWorld: (screen, z = 0) => screenToWorld(screen, camera, z),
    pickTile: () => ({ x: 20, y: 24, z: 0 }), pickPet: () => null, setZoom: vi.fn(),
  },
};

let database: FakeDatabase;
/** Holds back the answer to a deletion. */
let gate: Promise<void> | null;
let page: Awaited<ReturnType<typeof mount>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;

/** The route has its own tests. Here the answers of the database arrive the way that the route passes them on. */
function stubServer() {
  const toSnapshot = (row: Record<string, unknown>) => ({
    worldId: row.world_id, layoutId: row.layout_id, baseVersion: row.base_version, revision: row.revision,
    furniture: row.furniture, objects: row.objects, deletedObjectIds: row.deleted_object_ids, committedRevision: row.committed_revision,
  });
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.action === 'snapshot') return Response.json(toSnapshot(database.snapshot(null)));
    if (body.action === 'commit') {
      const plan = planLayoutOps(database, body.ops);
      if (!plan.ok) throw new Error(plan.reason);
      return Response.json(toSnapshot(database.call('apply_world_layout_ops', {
        p_expected_revision: database.revision, p_mutation_id: body.mutationId, p_ops: plan.ops,
      })));
    }
    if (gate) await gate;
    try {
      return Response.json(toSnapshot(database.call('delete_layout_object_permanently', {
        p_world_id: body.worldId, p_object_id: body.objectId, p_expected_object_revision: body.expectedObjectRevision,
        p_expected_child_keys: body.expectedChildKeys, p_mutation_id: body.mutationId,
      })));
    } catch (error) {
      const code = (error as Error).message;
      return Response.json(
        { error: { code, message: code, details: { snapshot: toSnapshot(database.snapshot(null)), keys: [] } } }, { status: 409 });
    }
  });
}

beforeEach(async () => {
  database = new FakeDatabase();
  gate = null;
  stubServer();
  store().reset();
  await store().hydrate(LIVE_SCOPE);
  store().enter();
  onClose = vi.fn<() => void>();
  page = await mount(createElement(StrictMode, null, createElement(Fragment, null,
    createElement(BuildModeOverlay, { view }), createElement(BuildModeDrawer, { view, onClose }))));
});
afterEach(async () => {
  await page.unmount();
  store().reset();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const dialog = () => document.querySelector<HTMLDialogElement>('dialog[data-delete-dialog]');
const settle = () => act(async () => { await store().refresh(); });
const select = (key: string) => act(async () => { store().select(key); });
async function key(name: string, target: EventTarget = document.activeElement ?? document.body) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });
}
/** As a player does it, from the card of the selected object. */
async function open(target: string) {
  await select(target);
  await click(button('More'));
  // A real press moves the focus as well.
  button('Delete forever…')!.focus();
  await click(button('Delete forever…'));
  await settle();
}
const hear = () => act(async () => {
  store().catchUp(WORLD, database.revision);
  await store().refresh();
});

describe('where it is offered', () => {
  it('is behind More for an object of the map, away from Store', async () => {
    await select(SOFA);
    const toolbar = document.querySelector('[data-build-card] [role="toolbar"]')!;
    expect(button('Delete forever…')).toBeNull();
    expect(button('More')!.getAttribute('aria-expanded')).toBe('false');
    await click(button('More'));
    expect(button('More')!.getAttribute('aria-expanded')).toBe('true');
    expect(toolbar.contains(button('Delete forever…'))).toBe(false);
    expect(button('Delete forever…')!.classList.contains('h-11')).toBe(true);
    // The next thing starts closed.
    await select(DESK);
    expect(button('Delete forever…')).toBeNull();
    expect(dialog()).toBeNull();
  });

  it('is not there for furniture, for anything in hand, or for what belongs to the building', async () => {
    await act(async () => { store().selectCatalogItem('lp2_linen_sofa'); store().placeAt(20, 24, 'ground'); });
    await select(`u:${store().layout.furniture[0]!.id}`);
    expect(button('Store')).not.toBeNull();
    expect(button('More')).toBeNull();
    await select(SOFA);
    await click(button('Move'));
    expect(button('More')).toBeNull();
    const fixed = SUNLIT_LAYOUT.assemblies.filter((assembly) => !isArrangeable(assembly));
    expect(fixed.length).toBeGreaterThan(5);
    for (const { id } of fixed) {
      expect(document.querySelector(`[data-build-key="a:${id}"]`)).toBeNull();
      expect(store().askToDelete(objectKey(id))).toBe(false);
    }
  });

  it('is next to an object in the Stored tab, but not next to furniture', async () => {
    database.objects = [{ object_id: 'sofa', revision: 1, state: 'stored' }];
    database.furniture = [placed({ id: testId(1), stored: true })];
    database.revision = 1;
    await settle();
    await click(button('Stored'));
    const entries = [...byLabel('Stored things')!.querySelectorAll('li')];
    expect(entries.map((entry) => entry.querySelectorAll('button').length)).toEqual([1, 2]);
    await click(byLabel('Delete Cream sofa forever'));
    await settle();
    expect(dialog()!.open).toBe(true);
    expect(store().moving).toBe(false);
    // It is put away already.
    expect(button('Store instead')).toBeNull();
    expect(dialog()!.textContent).toContain('The Journal & feelings shortcut on the map will never come back');
    await click(button('Delete forever'));
    expect(database.deletedObjectIds).toEqual(['sofa']);
    expect(byLabel('Delete Cream sofa forever')).toBeNull();
  });

  it('shows what cannot be hung again yet, instead of losing it', async () => {
    await open(objectKey('fireplace'));
    expect(dialog()!.textContent).toContain('Framed botanical art, Mantel candles and Mantel clock will move to Stored.');
    await click(button('Delete forever'));
    await click(button('Stored'));
    const art = button('Framed botanical art (can’t be hung yet)')!;
    expect(art.disabled).toBe(true);
    expect(art.closest('li')!.querySelectorAll('button')).toHaveLength(1);
  });
});

describe('the dialog', () => {
  it('says what is deleted, for whom, for how long, and what else happens', async () => {
    await open(DESK);
    const box = dialog()!;
    expect(box.open).toBe(true);
    expect([box.getAttribute('role'), box.getAttribute('aria-modal')]).toEqual(['alertdialog', 'true']);
    const by = (attribute: string) => document.getElementById(box.getAttribute(attribute)!)!.textContent;
    expect(by('aria-labelledby')).toBe('Delete Study desk forever?');
    expect(by('aria-describedby')).toMatch(/permanent for everyone on this planet.*can’t be undone.*even after a reset/);
    expect(by('aria-describedby')).toContain('Desk lamp and Desk papers will move to Stored.');
    expect(by('aria-describedby')).toContain('The Goals & Tasks shortcut on the map will disappear; Goals & Tasks stays in Life Hub.');
    expect([...box.querySelectorAll('button')].map((one) => one.textContent)).toEqual(['Cancel', 'Store instead', 'Delete forever']);
    expect(document.activeElement).toBe(button('Cancel'));
    expect(database.deletions).toEqual([]);
  });

  it('names furniture, counts doubles, and knows shortcuts that are not in Life Hub', () => {
    const lamp = (n: number) => placed({ id: testId(n), catalog_item_id: 'lp2_table_lamp' });
    const layout = { furniture: [lamp(1), lamp(2)], objects: [], deletedObjectIds: [] };
    const told = { revision: 0, childKeys: ['a:desk_papers', `u:${testId(1)}`, `u:${testId(2)}`] };
    expect(consequencesOf(layout, { objectId: 'atrium_planter', told })).toEqual([
      expect.stringMatching(/^Desk papers and 2 × .*lamp.* will move to Stored\.$/i),
      'The Pets shortcut on the map will disappear; Pets stays in the dock.',
    ]);
    expect(consequencesOf(layout, { objectId: 'side_table', told: { revision: 0, childKeys: [] } })).toEqual([]);
  });

  it.each(['Cancel', 'Escape', 'back'])('changes nothing when it is left with %s', async (way) => {
    await open(DESK);
    const { layout, undoStack } = store();
    if (way === 'Cancel') await click(button('Cancel'));
    else if (way === 'Escape') await key('Escape');
    else await act(async () => { dialog()!.dispatchEvent(new Event('cancel', { cancelable: true })); });
    expect(dialog()).toBeNull();
    expect(store()).toMatchObject({ layout, undoStack, selectedKey: DESK, buildModeActive: true });
    expect(onClose).not.toHaveBeenCalled();
    expect([database.deletions, database.revision]).toEqual([[], 0]);
    // The keyboard is back where it was.
    expect(document.activeElement).toBe(button('Delete forever…'));
  });

  it('keeps the keys of build mode away from the room', async () => {
    await act(async () => { store().select(SOFA); store().moveSelectedTo(20, 24, 'ground'); });
    const before = store().undoStack;
    await act(async () => { store().askToDelete(SOFA); });
    for (const name of ['Delete', 'r', 'ArrowRight']) {
      await key(name);
      await key(name, document.body);
    }
    expect(store()).toMatchObject({ undoStack: before, moving: false });
    expect(dialog()).not.toBeNull();
  });

  it('shows that it is under way, and cannot be pressed twice or left then', async () => {
    let answer = () => {};
    gate = new Promise((resolve) => { answer = resolve; });
    await open(DESK);
    const confirm = button('Delete forever')!;
    await act(async () => { confirm.click(); confirm.click(); });
    expect(dialog()!.getAttribute('aria-busy')).toBe('true');
    for (const name of ['Cancel', 'Store instead', 'Deleting…']) expect(button(name)!.disabled).toBe(true);
    await key('Escape');
    expect(dialog()!.open).toBe(true);
    // Not before it is certain.
    expect(store().layout.deletedObjectIds).toEqual([]);
    answer();
    await settle();
    expect(dialog()).toBeNull();
    expect(database.deletions).toHaveLength(1);
    expect(document.querySelector('.lp-build-notice')!.textContent).toContain('“Study desk” is gone for good.');
    expect(document.querySelector(`[data-build-key="${DESK}"]`)).toBeNull();
    expect(storedThings(store().layout)).toEqual(['a:desk_lamp', 'a:desk_papers']);
  });

  it('asks again with fresh words when the partner was faster, and needs a new answer', async () => {
    await open(DESK);
    database.change((rows, layout_revision) => [...rows,
      placed({ id: testId(1), catalog_item_id: 'lp2_table_lamp', host_key: DESK, host_x: 0, host_y: 0, layout_revision })]);
    button('Delete forever')!.focus();
    await click(button('Delete forever'));
    await settle();
    expect(dialog()!.open).toBe(true);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain('Nothing was deleted');
    expect(dialog()!.textContent).toMatch(/Desk lamp, Desk papers and .*lamp.* will move to Stored/i);
    // Enter would cancel now.
    expect(document.activeElement).toBe(button('Cancel'));
    expect(database.deletedObjectIds).toEqual([]);
    await click(button('Delete forever'));
    await settle();
    expect(dialog()).toBeNull();
    expect(database.furniture).toMatchObject([{ id: testId(1), stored: true }]);
  });

  it('closes with a word about it when the partner has deleted it', async () => {
    await open(DESK);
    database.deleteObject('study_desk');
    await hear();
    expect(dialog()).toBeNull();
    expect(document.querySelector('.lp-build-notice')!.textContent).toContain('“Study desk” was just deleted forever.');
  });

  it('stores instead', async () => {
    await open(DESK);
    vi.stubGlobal('fetch', async () => { throw new TypeError('not of interest'); });
    await click(button('Store instead'));
    expect(dialog()).toBeNull();
    expect(storedThings(store().layout)).toEqual([DESK]);
    expect(store().undoStack).toHaveLength(1);
    expect(database.deletions).toEqual([]);
  });

  it('explains itself while there is no connection, and is ready again after that', async () => {
    await open(DESK);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event('offline')); });
    const confirm = button('Delete forever')!;
    expect(confirm.disabled).toBe(true);
    expect(document.getElementById(confirm.getAttribute('aria-describedby')!)!.textContent).toMatch(/offline.*needs a connection.*nothing is kept/i);
    await click(confirm);
    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await settle();
    expect(button('Delete forever')!.disabled).toBe(false);
    expect(database.deletions).toEqual([]);
    online.mockRestore();
  });

  it('is no more than an explanation in the local preview', async () => {
    await act(async () => {
      store().reset();
      await store().hydrate({ spaceId: null, userId: null, worldId: null });
      store().enter();
    });
    await open(DESK);
    expect(button('Delete forever')!.disabled).toBe(true);
    expect(dialog()!.textContent).toContain('This is a preview on this device only');
    expect(button('Store instead')!.disabled).toBe(false);
    await click(button('Cancel'));
    expect(dialog()).toBeNull();
  });
});
