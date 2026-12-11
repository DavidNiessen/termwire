// SPDX-License-Identifier: GPL-3.0-or-later
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { fakeMatchMedia } from '@/test/media';

import {
  ContextMenu,
  DenseMenusProvider,
  Dialog,
  DropdownMenu,
  PanelTitle,
  Sheet,
  type MenuItemDef,
} from './overlay';

const tasks = () => act(() => new Promise((r) => setTimeout(r, 20)));

/**
 * A tab whose name is edited in a field that, as a tab's, ends the editing when it blurs, or in
 * a dialog.
 */
function Tab({ menu }: { menu: 'context' | 'dropdown' }) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const items: MenuItemDef[] = [
    { label: 'Rename', onSelect: () => setEditing(true) },
    { label: 'Rename…', onSelect: () => setAsking(true) },
    { label: 'Close', onSelect: () => undefined },
  ];
  const tab = (
    <div role="tab" tabIndex={0}>
      {editing ? (
        <input aria-label="Name" autoFocus onBlur={() => setEditing(false)} />
      ) : (
        'build box'
      )}
    </div>
  );
  return (
    <>
      {menu === 'context' ? (
        <ContextMenu items={items}>{tab}</ContextMenu>
      ) : (
        <>
          {tab}
          <DropdownMenu trigger={<button type="button">Tab menu</button>} items={items} />
        </>
      )}
      <Dialog open={asking} onOpenChange={setAsking} title="Rename tab">
        <input aria-label="New name" autoFocus />
      </Dialog>
    </>
  );
}

describe('a menu entry that takes the keyboard', () => {
  it('runs once the context menu has closed, and the keyboard stays where it put it', async () => {
    render(<Tab menu="context" />);
    const tab = screen.getByRole('tab');
    tab.focus();
    fireEvent.contextMenu(tab);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await tasks();
    expect(screen.queryByRole('menu')).toBeNull();
    // Not given back to the tab after the field took it (which would end the editing).
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it('runs once the dropdown menu has closed, and the keyboard stays where it put it', async () => {
    render(<Tab menu="dropdown" />);
    const trigger = screen.getByRole('button', { name: 'Tab menu' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await tasks();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
  });

  it('keeps it in the field of the dialog it opens, not the dialog’s close button', async () => {
    render(<Tab menu="context" />);
    const tab = screen.getByRole('tab');
    tab.focus();
    fireEvent.contextMenu(tab);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename…' }));
    await tasks();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'New name' })).toHaveFocus();
  });

  it('runs in the same task as the choice, before a key pressed right after it', async () => {
    const order: string[] = [];
    const items: MenuItemDef[] = [{ label: 'Open tab', onSelect: () => order.push('action') }];
    render(<DropdownMenu trigger={<button type="button">Open</button>} items={items} />);
    await openMenu();
    const item = screen.getByRole('menuitem', { name: 'Open tab' });
    fireEvent.pointerDown(item, { pointerType: 'mouse' });
    fireEvent.pointerUp(item, { pointerType: 'mouse' });
    fireEvent.click(item);
    // (The next key, as a browser hands input on before timers: no task in between.)
    order.push('key');
    expect(order).toEqual(['action', 'key']);
    expect(screen.queryByRole('menu')).toBeNull();
    await tasks();
    expect(order).toEqual(['action', 'key']);
  });

  it('runs a submenu entry’s action once, as the whole menu goes', async () => {
    let runs = 0;
    render(
      <DropdownMenu
        trigger={<button type="button">Open</button>}
        items={[{ label: 'More', items: [{ label: 'Inner', onSelect: () => (runs += 1) }] }]}
      />,
    );
    await openMenu();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'More' }), { key: 'ArrowRight' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Inner' }));
    expect(runs).toBe(1);
    await tasks();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(runs).toBe(1);
  });

  it('other entries give the keyboard back to where the menu was opened from', async () => {
    render(<Tab menu="context" />);
    const tab = screen.getByRole('tab');
    tab.focus();
    fireEvent.contextMenu(tab);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Close' }));
    await tasks();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(tab).toHaveFocus();
  });
});

/** Opens the dropdown menu of the button named Open. */
async function openMenu() {
  const trigger = screen.getByRole('button', { name: 'Open' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  await screen.findByRole('menu');
}

describe('menu layout', () => {
  const items: MenuItemDef[] = [
    { label: 'With icon', icon: <svg data-testid="icon" /> },
    { label: 'Without icon' },
  ];

  it('uses the small rows of the area it opens in, unless it says otherwise', async () => {
    const { unmount } = render(
      <DenseMenusProvider>
        <DropdownMenu trigger={<button type="button">Open</button>} items={items} />
      </DenseMenusProvider>,
    );
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'With icon' }).className).toContain('h-7');
    unmount();
    render(
      <DenseMenusProvider>
        <DropdownMenu trigger={<button type="button">Open</button>} items={items} dense={false} />
      </DenseMenusProvider>,
    );
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'With icon' }).className).not.toContain('h-7');
  });

  it('keeps an icon’s place in entries without one, so labels line up', async () => {
    render(<DropdownMenu trigger={<button type="button">Open</button>} items={items} />);
    await openMenu();
    const plain = screen.getByRole('menuitem', { name: 'Without icon' });
    const spacer = plain.firstElementChild;
    expect(spacer?.tagName).toBe('SPAN');
    expect(spacer?.getAttribute('aria-hidden')).toBe('true');
    expect(spacer?.textContent).toBe('');
  });

  it('adds no space where no entry has an icon', async () => {
    render(
      <DropdownMenu
        trigger={<button type="button">Open</button>}
        items={[{ label: 'One' }, { label: 'Two' }]}
      />,
    );
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'One' }).firstElementChild?.textContent).toBe(
      'One',
    );
  });

  it('disables a submenu with nothing to choose in it', async () => {
    render(
      <DropdownMenu
        trigger={<button type="button">Open</button>}
        items={[
          { label: 'Pull', items: [{ label: 'Pull (Rebase)', disabled: true }] },
          { label: 'Stash', items: [{ label: 'Stash Changes…' }] },
        ]}
      />,
    );
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'Pull' })).toHaveAttribute('data-disabled');
    expect(screen.getByRole('menuitem', { name: 'Stash' })).not.toHaveAttribute('data-disabled');
  });

  it('shows submenus inline on a phone, under their name', async () => {
    const media = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation(fakeMatchMedia((query) => query === '(max-width: 639.98px)'));
    try {
      render(
        <DropdownMenu
          trigger={<button type="button">Open</button>}
          items={[
            { label: 'Commit…' },
            { label: 'Stash', items: [{ label: 'Stash Changes…' }, { label: 'Pop' }] },
          ]}
        />,
      );
      await openMenu();
      // No submenu to open: its entries are in the menu, in a group named after it.
      expect(screen.queryByRole('menuitem', { name: 'Stash' })).toBeNull();
      const group = screen.getByRole('group', { name: 'Stash' });
      expect(group).toHaveTextContent('Stash');
      expect(screen.getByRole('menuitem', { name: 'Stash Changes…' })).toBeVisible();
      expect(screen.getByRole('menuitem', { name: 'Pop' })).toBeVisible();
    } finally {
      media.mockRestore();
    }
  });
});

describe('a dialog', () => {
  it('is described by its description, and by nothing without one (not its title again)', () => {
    const { unmount } = render(
      <Dialog open onOpenChange={() => undefined} title="Bookmark this log">
        <input aria-label="Comment" />
      </Dialog>,
    );
    const plain = screen.getByRole('dialog', { name: 'Bookmark this log' });
    expect(plain).not.toHaveAttribute('aria-describedby');
    expect(screen.getAllByText('Bookmark this log')).toHaveLength(1);
    unmount();
    render(
      <Dialog
        open
        onOpenChange={() => undefined}
        title="Delete 3 files"
        description="They cannot be restored."
      >
        <input aria-label="Comment" />
      </Dialog>,
    );
    expect(screen.getByRole('dialog', { name: 'Delete 3 files' })).toHaveAccessibleDescription(
      'They cannot be restored.',
    );
  });
});

describe('a sheet', () => {
  it('is named by its content’s panel title when it has no title of its own', () => {
    render(
      <Sheet open onOpenChange={() => undefined}>
        <PanelTitle>api-prod-eu-1</PanelTitle>
        <h3>Connection</h3>
      </Sheet>,
    );
    const sheet = screen.getByRole('dialog', { name: 'api-prod-eu-1' });
    expect(sheet).not.toHaveAttribute('aria-describedby');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1);
    expect(screen.getAllByText('api-prod-eu-1')).toHaveLength(1);
  });

  it('keeps its own title, and a panel title outside sheets is a plain heading', () => {
    const { unmount } = render(
      <Sheet open onOpenChange={() => undefined} title="Side panel" hideTitle>
        <p>Snippets</p>
      </Sheet>,
    );
    expect(screen.getByRole('dialog', { name: 'Side panel' })).toBeInTheDocument();
    unmount();
    render(<PanelTitle>web-1</PanelTitle>);
    expect(screen.getByRole('heading', { level: 2, name: 'web-1' })).toBeInTheDocument();
  });
});
