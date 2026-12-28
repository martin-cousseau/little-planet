// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OUTFIT, useWorldStore, type CoupleSession, type SpaceMemberSummary } from '@/store/worldStore';
import { button, click, mount } from '../../shared/__tests__/dom';
import { mockProxy } from '../../shared/__tests__/server';
import { useFeatureUi } from '../../shared/featureUi';
import { CyclePanel } from '../CyclePanel';
import { JournalPanel } from '../JournalPanel';
import { LifeModulesDrawer } from '../LifeModulesDrawer';
import { useLifeStore } from '../lifeStore';

function makeMember(overrides: Partial<SpaceMemberSummary> = {}): SpaceMemberSummary {
  return {
    userId: crypto.randomUUID(),
    role: 'member',
    joinedAt: '2026-01-01T00:00:00Z',
    displayName: 'Starlight',
    profileDisplayName: 'Starlight',
    outfit: { ...DEFAULT_OUTFIT },
    outfitRev: 0,
    online: false,
    ...overrides,
  };
}

function hydrateSignedIn(options: {
  viewerId?: string;
  spaceId?: string;
  partner?: SpaceMemberSummary | null;
  partnerNickname?: string | null;
  extraMembers?: SpaceMemberSummary[];
} = {}) {
  const viewerId = options.viewerId ?? crypto.randomUUID();
  const spaceId = options.spaceId ?? crypto.randomUUID();
  const worldId = crypto.randomUUID();
  const partner = options.partner === undefined ? makeMember() : options.partner;
  const members = [
    ...(partner ? [partner] : []),
    ...(options.extraMembers ?? []),
  ];

  const session: CoupleSession = {
    spaceId,
    worldId,
    userId: viewerId,
    partnerUserId: partner?.userId ?? null,
    partnerNickname: options.partnerNickname ?? null,
    spawnIndex: 0,
    worlds: [],
    localOutfit: { ...DEFAULT_OUTFIT },
    partnerOutfit: { ...DEFAULT_OUTFIT },
    wardrobes: {},
    spaceMembers: members,
    outfitRevs: {},
  };
  useWorldStore.getState().hydrateSession(session);
  return { viewerId, spaceId, worldId, partner };
}

async function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function submitForm(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('JournalPanel submenu and creation form', () => {
  it('uses "Journal" title in LifeModulesDrawer and removes obsolete privacy badge copy from Journal while keeping CyclePanel badge', async () => {
    const { viewerId, spaceId, worldId } = hydrateSignedIn({ partnerNickname: 'Sunbeam' });
    mockProxy();
    await useLifeStore.getState().hydrate({ spaceId, userId: viewerId, worldId });
    useFeatureUi.getState().open('life', 'journal');

    const drawer = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));
    try {
      expect(document.querySelector('h2')?.textContent).toBe('Journal');
      const landingText = document.body.textContent ?? '';
      expect(landingText).not.toMatch(/private\s*[:·]\s*only you can/i);
      expect(landingText).not.toContain('Private journal');

      await click(button('New entry'));
      const formText = document.body.textContent ?? '';
      expect(formText).not.toMatch(/private\s*[:·]\s*only you can/i);
    } finally {
      await drawer.unmount();
    }

    // Verify CyclePanel still renders its extracted privacy badge independently.
    const cycle = await mount(createElement(CyclePanel));
    try {
      expect(document.body.textContent).toContain('Private · Only you can read this');
    } finally {
      await cycle.unmount();
    }
  });

  it('orders "Open my journal" above "New entry" and "Read {nickname}\'s journal" below "New entry" with dynamic nicknames', async () => {
    const partner = makeMember({ displayName: 'Starlight', profileDisplayName: 'Starlight' });
    hydrateSignedIn({ partner, partnerNickname: 'Sunbeam' });

    const view = await mount(createElement(JournalPanel));
    try {
      const labels = () =>
        [...view.container.querySelectorAll('button')].map((el) => el.textContent?.trim());

      expect(labels()).toEqual([
        'Open my journal',
        'New entry',
        "Read Sunbeam's journal",
      ]);

      // Clearing custom nickname falls back to genuine profile display name.
      await act(async () => {
        useWorldStore.getState().setPartnerNickname(null);
      });
      expect(labels()).toEqual([
        'Open my journal',
        'New entry',
        "Read Starlight's journal",
      ]);

      // Updating nickname updates label immediately.
      await act(async () => {
        useWorldStore.getState().setPartnerNickname('Moonbeam');
      });
      expect(labels()[2]).toBe("Read Moonbeam's journal");
    } finally {
      await view.unmount();
    }
  });

  it('falls back to literal "partner" when profile name and custom nickname are missing, and hides partner button when solo', async () => {
    const unnamedPartner = makeMember({ displayName: 'Member 1', profileDisplayName: null });
    hydrateSignedIn({ partner: unnamedPartner, partnerNickname: null });

    const view = await mount(createElement(JournalPanel));
    try {
      const labels = [...view.container.querySelectorAll('button')].map((el) =>
        el.textContent?.trim(),
      );
      expect(labels).toEqual([
        'Open my journal',
        'New entry',
        "Read partner's journal",
      ]);
    } finally {
      await view.unmount();
    }

    // Solo space: no partner button, calm hint shown.
    hydrateSignedIn({ partner: null, partnerNickname: null });
    const soloView = await mount(createElement(JournalPanel));
    try {
      const labels = [...soloView.container.querySelectorAll('button')].map((el) =>
        el.textContent?.trim(),
      );
      expect(labels).toEqual(['Open my journal', 'New entry']);
      expect(soloView.container.textContent).toContain(
        'Your partner’s journal will appear here when they join.',
      );
    } finally {
      await soloView.unmount();
    }
  });

  it('switches partner label immediately when selecting another member in a multi-member space', async () => {
    const first = makeMember({ displayName: 'Meadow', profileDisplayName: 'Meadow' });
    const second = makeMember({ displayName: 'Cloud', profileDisplayName: 'Cloud' });
    hydrateSignedIn({ partner: first, extraMembers: [second], partnerNickname: 'Ignored Custom' });

    const view = await mount(createElement(JournalPanel));
    try {
      expect(button("Read Meadow's journal")).not.toBeNull();
      await act(async () => {
        useWorldStore.getState().selectPartner(second.userId);
      });
      expect(button("Read Cloud's journal")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('defaults the share checkbox to unchecked, toggles is_shared on create, stamps space_id, and resets fresh drafts', async () => {
    const { viewerId, spaceId, worldId } = hydrateSignedIn({ partnerNickname: 'Sunbeam' });
    const calls = mockProxy();
    await useLifeStore.getState().hydrate({ spaceId, userId: viewerId, worldId });

    const view = await mount(createElement(JournalPanel));
    try {
      // 1. Default unchecked private save.
      await click(button('New entry'));
      const checkbox = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
      const tagsInput = view.container.querySelector<HTMLInputElement>('input[placeholder="gratitude family"]')!;

      expect(checkbox.checked).toBe(false);
      expect(checkbox.disabled).toBe(false);
      expect(view.container.textContent).toContain('Share with Sunbeam');

      await setInputValue(textarea, 'A private morning thought.');
      await setInputValue(tagsInput, '#Morning morning tea');
      await submitForm(view.container.querySelector('form')!);

      const firstInsert = calls.find(
        (call) => call.table === 'journal_entries' && call.method === 'insert',
      );
      expect(firstInsert?.values).toMatchObject({
        user_id: viewerId,
        space_id: spaceId,
        body: 'A private morning thought.',
        tags: ['morning', 'tea'],
        is_shared: false,
      });

      // 2. Checked shared save.
      await click(button('New entry'));
      const sharedCheckbox = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      const sharedTextarea = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
      expect(sharedCheckbox.checked).toBe(false);
      await click(sharedCheckbox);
      expect(sharedCheckbox.checked).toBe(true);
      await setInputValue(sharedTextarea, 'Sharing a bright afternoon.');
      await submitForm(view.container.querySelector('form')!);

      const inserts = calls.filter(
        (call) => call.table === 'journal_entries' && call.method === 'insert',
      );
      expect(inserts).toHaveLength(2);
      expect(inserts[1]?.values).toMatchObject({
        user_id: viewerId,
        space_id: spaceId,
        body: 'Sharing a bright afternoon.',
        is_shared: true,
      });

      // 3. Fresh draft after shared save starts unchecked again.
      await click(button('New entry'));
      const freshCheckbox = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(freshCheckbox.checked).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('preserves draft and checked sharing state on failed save, clears draft on cancel, and blocks whitespace body', async () => {
    const { viewerId, spaceId, worldId } = hydrateSignedIn({ partnerNickname: 'Sunbeam' });
    mockProxy((call) => {
      if (call.table === 'journal_entries' && call.method === 'insert') throw 500;
    });
    await useLifeStore.getState().hydrate({ spaceId, userId: viewerId, worldId });

    const view = await mount(createElement(JournalPanel));
    try {
      await click(button('New entry'));
      const checkbox = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea')!;
      const saveButton = button('Save entry')!;

      // Whitespace-only body keeps save disabled.
      await setInputValue(textarea, '   ');
      expect(saveButton.disabled).toBe(true);

      await setInputValue(textarea, 'Keep this draft safe.');
      await click(checkbox);
      expect(checkbox.checked).toBe(true);

      // Failed save keeps form open with entered text and checked box intact.
      await submitForm(view.container.querySelector('form')!);
      expect(view.container.querySelector('textarea')?.value).toBe('Keep this draft safe.');
      expect(view.container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);

      // Cancel discards the draft and returns to submenu.
      await click(button('Cancel'));
      expect(view.container.querySelector('form')).toBeNull();
      expect(button('New entry')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('uses "Share with planet" fallback when solo and disables sharing in local preview with zero remote requests', async () => {
    const calls = mockProxy();
    // Local preview (unauthenticated).
    const preview = await mount(createElement(JournalPanel));
    try {
      await click(button('New entry'));
      const checkbox = preview.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(preview.container.textContent).toContain('Share with planet');
      expect(preview.container.textContent).toContain('Sharing is available when signed in.');
      expect(checkbox.disabled).toBe(true);
      expect(checkbox.checked).toBe(false);

      await setInputValue(preview.container.querySelector('textarea')!, 'Offline entry');
      await submitForm(preview.container.querySelector('form')!);
      expect(calls).toEqual([]);
      expect(useLifeStore.getState().journal).toHaveLength(1);
      expect(useLifeStore.getState().journal[0]?.is_shared).toBe(false);
    } finally {
      await preview.unmount();
    }
  });
});
