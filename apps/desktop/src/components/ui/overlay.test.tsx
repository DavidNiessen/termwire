// SPDX-License-Identifier: GPL-3.0-or-later
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { ContextMenu, DropdownMenu, type MenuItemDef } from './overlay';

const tasks = () => act(() => new Promise((r) => setTimeout(r, 20)));

/** A tab whose name is edited in a field that, as a tab's, ends the editing when it blurs. */
function Tab({ menu }: { menu: 'context' | 'dropdown' }) {
  const [editing, setEditing] = useState(false);
  const items: MenuItemDef[] = [
    { label: 'Rename', onSelect: () => setEditing(true), takesFocus: true },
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
  return menu === 'context' ? (
    <ContextMenu items={items}>{tab}</ContextMenu>
  ) : (
    <>
      {tab}
      <DropdownMenu trigger={<button type="button">Tab menu</button>} items={items} />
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
